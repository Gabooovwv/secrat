import test from "node:test";
import assert from "node:assert/strict";
import { startTracking } from "secrat/browser";
import { createSecrat } from "secrat";

function fakeWindow(t) {
  const calls = [];
  const monitor = createSecrat();
  const location = new URL("https://example.test/secret?token=secret#secret");
  const history = {
    pushState(_state, _title, url) {
      assert.equal(this, history);
      if (url) location.href = new URL(url, location).href;
    },
    replaceState(...args) { original.apply(this, args); },
  };
  const original = history.pushState;
  globalThis.window = Object.assign(new EventTarget(), {
    history, location, navigator: { webdriver: false },
    async fetch(url, init) {
      calls.push({ url, init });
      const request = new Request(url, { ...init, headers: { ...init.headers, "user-agent": "Firefox/129" } });
      return monitor.collect(request);
    },
  });
  t.after(() => { delete globalThis.window; });
  return { calls, history, location, monitor };
}

test("import and lifecycle are safe in SSR", () => {
  assert.doesNotThrow(() => startTracking()());
});

test("React remount, SPA navigation, deduplication and teardown", async t => {
  const { calls, history, location, monitor } = fakeWindow(t);
  const original = history.pushState;
  const stop = startTracking();
  stop();
  const cleanup = startTracking();
  await Promise.resolve();
  assert.equal(calls.length, 1);
  history.pushState({}, "", "/two");
  history.replaceState(null, "", "/two?q=secret");
  history.replaceState(null, "", "/three");
  location.pathname = "/two";
  window.dispatchEvent(new Event("popstate"));
  window.dispatchEvent(new Event("popstate"));
  assert.equal(monitor.report().traffic.human, 4);
  assert.equal(calls.length, 4);
  for (const { url, init } of calls) {
    assert.equal(url, "https://example.test/api/secrat");
    assert.equal(init.credentials, "omit");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.body, undefined);
    assert.ok(!JSON.stringify(init).includes("secret"));
  }
  cleanup();
  cleanup();
  assert.equal(history.pushState, original);
  history.pushState(null, "", "/four");
  window.dispatchEvent(new Event("popstate"));
  assert.equal(calls.length, 4);
});

test("server initial view, hash routing, WebDriver and router wrapper ownership", async t => {
  const { location, history, calls, monitor } = fakeWindow(t);
  window.navigator.webdriver = true;
  const stop = startTracking({ trackInitial: false, hashRouting: true, endpoint: "/events" });
  await Promise.resolve();
  assert.equal(calls.length, 0);
  location.hash = "#next";
  window.dispatchEvent(new Event("hashchange"));
  assert.equal(monitor.report().traffic.bot, 1);
  assert.equal(calls[0].url, "https://example.test/events");
  const router = history.pushState.bind(history);
  history.pushState = router;
  stop();
  assert.equal(history.pushState, router);
  history.pushState(null, "", "/four");
  assert.equal(calls.length, 1);
});

test("rejects foreign collection targets and reports dropped events", async t => {
  fakeWindow(t);
  for (const endpoint of ["//evil.test", "https://user:pw@example.test", "data:text/plain,abc"]) {
    assert.throws(() => startTracking({ endpoint }), TypeError);
  }
  let failures = 0;
  window.fetch = async () => { throw new Error("offline"); };
  const stop = startTracking({ onError: () => { failures++; } });
  await new Promise(resolve => setImmediate(resolve));
  stop();
  assert.equal(failures, 1);
});
