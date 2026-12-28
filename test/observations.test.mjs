import test from "node:test";
import assert from "node:assert/strict";
import { createSecrat } from "secrat";
import { startTracking } from "secrat/browser";

const endpoint = "https://app.test/api/secrat";
const beacon = (kind, headers = {}) => new Request(endpoint, {
  method: "POST", headers: { "x-secrat-view": kind, ...headers },
});

test("only configured route templates survive, with a bounded overflow group", async () => {
  const labels = Array.from({ length: 100 }, (_, i) => `section-${i}`);
  const label = "/products/:id";
  const monitor = createSecrat({ routeLabels: [label, ...labels] });
  const request = new Request("https://app.test/products/secret?q=private#detail");
  await monitor.wrap("page", () => new Response(), label)(request);
  monitor.middleware("page", label)(request, {}, () => {});
  monitor.page(request, "/products/secret");
  monitor.page(request, labels.at(-1));
  monitor.collect(beacon("page", { "x-secrat-route": "/products/secret?q=private" }));
  const { routes } = monitor.observations();
  assert.equal(Object.keys(routes).length, 101);
  assert.equal(routes[label], 2);
  assert.equal(routes.other, 3);
  assert.doesNotMatch(JSON.stringify([monitor.events(), routes]), /secret|private|detail/);
  for (const invalid of ["other", "/a?b", "/a#c"]) {
    assert.throws(() => createSecrat({ routeLabels: [invalid] }));
  }
});

test("unknown codes, invalid metrics and cross-site measurements are discarded", () => {
  const error = beacon("error", { "x-secrat-code": "CHECKOUT" });
  const vital = value => beacon("vital", { "x-secrat-metric": "CLS", "x-secrat-value": value });
  assert.equal(createSecrat().collect(error).status, 400);
  assert.equal(createSecrat().collect(vital("0")).status, 400);
  const monitor = createSecrat({ webVitals: true, errorCodes: ["CHECKOUT"] });
  assert.equal(monitor.recordError(new Error("secret")), false);
  assert.equal(monitor.recordError("CHECKOUT"), true);
  assert.equal(monitor.collect(beacon("error", { "x-secrat-code": "secret" })).status, 400);
  assert.equal(monitor.collect(error).status, 204);
  assert.equal(monitor.collect(beacon("error", {
    "x-secrat-code": "CHECKOUT", "sec-fetch-site": "cross-site",
  })).status, 403);
  for (const invalid of ["", "NaN", "Infinity", "-1", "1e300"]) {
    assert.equal(monitor.collect(vital(invalid)).status, 400);
  }
  assert.equal(monitor.collect(vital("0")).status, 204);
  assert.equal(monitor.collect(vital("0.5")).status, 204);
  const snapshot = monitor.observations();
  assert.deepEqual(snapshot.webVitals.CLS, { count: 2, mean: 0.25 });
  assert.deepEqual(snapshot.errors, { CHECKOUT: { server: 1, browser: 1 } });
  snapshot.errors.CHECKOUT.server = 100;
  assert.equal(monitor.observations().errors.CHECKOUT.server, 1);
  assert.deepEqual(monitor.events(), []);
  assert.equal(monitor.report().traffic.total, 0);
});

test("browser diagnostics: SSR, remount, data minimization and teardown", async t => {
  const observers = {};
  const register = name => callback => {
    assert.equal(observers[name], undefined);
    observers[name] = callback;
  };
  const options = {
    webVitals: { onLCP: register("LCP"), onCLS: register("CLS"), onINP: register("INP") },
    browserErrors: { error: "SCRIPT", unhandledrejection: "PROMISE" },
    routeLabel: () => "/products/:id",
  };
  startTracking(options)();
  assert.deepEqual(observers, {});
  const monitor = createSecrat({
    routeLabels: ["/products/:id"], errorCodes: ["SCRIPT", "PROMISE"], webVitals: true,
  });
  const sent = [];
  globalThis.window = Object.assign(new EventTarget(), {
    history: { pushState() {}, replaceState() {} },
    location: new URL("https://app.test/products/secret?q=secret"),
    navigator: {},
    fetch(url, init) {
      sent.push({ url, init });
      return monitor.collect(new Request(url, init));
    },
  });
  t.after(() => { delete globalThis.window; });
  startTracking(options)();
  const stop = startTracking(options);
  await Promise.resolve();
  const error = Object.assign(new Event("error"), { message: "secret", error: new Error("secret") });
  window.dispatchEvent(error);
  window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "secret" }));
  for (const listener of Object.values(observers)) listener({ value: 1, entries: ["secret"] });
  stop();
  window.dispatchEvent(error);
  observers.LCP({ value: 99 });
  assert.equal(sent.length, 6);
  assert.doesNotMatch(JSON.stringify(sent), /secret/);
  const { webVitals, errors, routes } = monitor.observations();
  assert.equal(routes["/products/:id"], 1);
  assert.equal(errors.SCRIPT.browser, 1);
  assert.equal(errors.PROMISE.browser, 1);
  for (const name of ["LCP", "CLS", "INP"]) assert.deepEqual(webVitals[name], { count: 1, mean: 1 });
  const again = startTracking({ ...options, trackInitial: false });
  await Promise.resolve();
  observers.INP({ value: 3 });
  again();
  assert.deepEqual(monitor.observations().webVitals.INP, { count: 2, mean: 2 });
});
