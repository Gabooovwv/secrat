import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createSecrat } from "secrat";

const config = { endpoint: "https://collector.test/", apiKey: "secret-write-key" };
const ai = { headers: { "user-agent": "secret GPTBot/1.0", cookie: "secret" } };
const unknown = { headers: {} };
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

function replaceGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  });
}

function capture(t, respond = () => new Response(null, { status: 204 })) {
  const calls = [];
  replaceGlobal(t, "fetch", (url, init) => {
    calls.push({ url, ...init });
    return respond(calls.length);
  });
  return calls;
}

test("local-only requires no credentials, web crypto, timers or network", async t => {
  const calls = capture(t);
  replaceGlobal(t, "crypto", undefined);
  replaceGlobal(t, "setTimeout", () => { throw new Error("unexpected timer"); });
  const monitor = createSecrat();
  monitor.page(ai);
  monitor.recordLogin(unknown, "success");
  assert.equal(monitor.checkRegistration(ai), false);
  assert.equal(await monitor.flush(), undefined);
  assert.deepEqual(monitor.deliveryReport(), {
    enabled: false, queued: 0, sent: 0, dropped: 0, errors: 0, retries: 0,
  });
  assert.deepEqual(calls, []);
});

test("forwarding requires both settings, a server and a bare secure or loopback origin", t => {
  for (const endpoint of [
    undefined, null, "", "not an origin", "file:///tmp", "http://collector.test", "http://localhost.test",
    "http://127.example.org", "https://@collector.test", "https://secret:secret@collector.test",
    "https://collector.test/v1/events", "https://collector.test/..", "https://collector.test\\.",
    "https://collector.test?", "https://collector.test#secret", "https://collector.test:secret",
  ]) {
    assert.throws(() => createSecrat({ ...config, endpoint }),
      error => error instanceof TypeError && !error.message.includes("secret"));
  }
  for (const apiKey of [undefined, null, "", " ", "secret\nkey", 42]) {
    assert.throws(() => createSecrat({ ...config, apiKey }),
      error => error instanceof TypeError && !error.message.includes("secret"));
  }
  for (const endpoint of ["http://localhost:8080", "http://127.0.0.1", "http://[::1]:3000/"]) {
    assert.equal(createSecrat({ ...config, endpoint }).deliveryReport().enabled, true);
  }
  replaceGlobal(t, "window", {});
  assert.throws(() => createSecrat(config), /server-only/);
  assert.doesNotThrow(() => createSecrat());
});

test("only allowlisted fields leave the server; IDs and credentials stay out of local events", async t => {
  const calls = capture(t);
  const logged = [];
  const monitor = createSecrat({
    ...config, now: () => 0, onEvent: event => logged.push(event),
    routeLabels: ["/secret"], errorCodes: ["SECRET"],
  });
  monitor.page(ai, "/secret");
  monitor.recordLogin(unknown, "failure", "secret-account");
  assert.equal(monitor.checkRegistration(ai), false);
  monitor.recordError("SECRET");
  monitor.collect(new Request("https://secret.test/collect", {
    method: "POST", headers: { "x-secrat-view": "webdriver", "x-secrat-route": "/secret" },
  }));
  const local = monitor.report();
  await Promise.all([monitor.flush(), monitor.flush()]);
  assert.deepEqual(monitor.report(), local);
  assert.deepEqual(monitor.events(), logged);
  assert.equal(logged[1].accountId, "secret-account");
  assert.ok(logged.every(event => !("id" in event)));
  assert.equal(calls.length, 1);
  const [request] = calls;
  assert.equal(request.url, "https://collector.test/v1/events");
  assert.equal(request.method, "POST");
  assert.equal(request.redirect, "manual");
  assert.equal(request.credentials, "omit");
  const headers = new Headers(request.headers);
  assert.equal(headers.get("authorization"), `Bearer ${config.apiKey}`);
  assert.equal(headers.get("content-type"), "application/json");
  const body = JSON.parse(request.body);
  assert.deepEqual(Object.keys(body), ["events"]);
  const ids = body.events.map(event => event.id);
  assert.equal(new Set(ids).size, 4);
  for (const id of ids) assert.match(id, uuid);
  const timestamp = new Date(0).toISOString();
  const bot = { timestamp, visitor: "ai", signal: "user-agent", agent: "GPTBot" };
  assert.deepEqual(body.events, [
    { ...bot, id: ids[0], type: "pageview", source: "server" },
    { timestamp, id: ids[1], visitor: "unknown", signal: "none", type: "login", result: "failure" },
    { ...bot, id: ids[2], type: "registration", result: "blocked" },
    { timestamp, id: ids[3], visitor: "bot", signal: "webdriver", type: "pageview", source: "browser" },
  ]);
  assert.deepEqual(monitor.deliveryReport(), {
    enabled: true, queued: 0, sent: 4, dropped: 0, errors: 0, retries: 0,
  });
});

test("small batches send automatically, including in CommonJS without global Web Crypto", async t => {
  replaceGlobal(t, "crypto", undefined);
  const calls = capture(t);
  const monitor = createRequire(import.meta.url)("secrat").createSecrat(config);
  for (let i = 0; i < 20; i++) monitor.page(unknown);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(calls.length, 1);
  const ids = JSON.parse(calls[0].body).events.map(event => event.id);
  assert.equal(new Set(ids).size, 20);
  for (const id of ids) assert.match(id, uuid);
  assert.equal(monitor.deliveryReport().sent, 20);
});

test("transient failures retry the same batch while auth and local sinks proceed", async t => {
  const calls = capture(t, attempt => {
    if (attempt === 1) throw new Error(config.apiKey);
    return new Response(null, { status: attempt === 2 ? 429 : 202 });
  });
  const monitor = createSecrat({ ...config, onEvent() { throw new Error("local sink"); } });
  assert.equal(monitor.checkRegistration(ai), false);
  assert.equal(monitor.checkRegistration(unknown), true);
  monitor.recordLogin(ai, "success");
  const pending = monitor.flush();
  assert.equal(calls.length, 0);
  assert.equal(monitor.report().deliveryErrors, 3);
  assert.equal(monitor.report().logins.success, 1);
  const before = monitor.report();
  await pending;
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.body === calls[0].body));
  assert.deepEqual(monitor.report(), before);
  assert.deepEqual(monitor.deliveryReport(), {
    enabled: true, queued: 0, sent: 3, dropped: 0, errors: 2, retries: 2,
  });
});

test("redirects and permanent errors drop without retries, exposing no failure details", async t => {
  const statuses = [307, 400, 401, 403, 413, 422, 501];
  const calls = capture(t, n => new Response(config.apiKey, {
    status: statuses[n - 1], headers: { location: "https://other.test" },
  }));
  const monitor = createSecrat(config);
  for (let i = 0; i < statuses.length; i++) {
    monitor.page(ai);
    await monitor.flush();
    assert.equal(calls.length, i + 1);
  }
  assert.equal(monitor.report().deliveryErrors, 0);
  assert.deepEqual(monitor.deliveryReport(), {
    enabled: true, queued: 0, sent: 0, dropped: statuses.length, errors: statuses.length, retries: 0,
  });
});

test("a runtime that cannot schedule delivery still records auth events and calls onEvent", async t => {
  const calls = capture(t);
  replaceGlobal(t, "setTimeout", () => { throw new Error(config.apiKey); });
  const logged = [];
  const monitor = createSecrat({ ...config, onEvent: event => logged.push(event) });
  assert.equal(monitor.checkRegistration(ai), false);
  monitor.recordLogin(unknown, "success");
  await monitor.flush();
  assert.equal(monitor.report().logins.success, 1);
  assert.equal(monitor.report().deliveryErrors, 0);
  assert.equal(logged.length, 2);
  assert.deepEqual(monitor.events(), logged);
  assert.deepEqual(calls, []);
  assert.deepEqual(monitor.deliveryReport(), {
    enabled: true, queued: 0, sent: 0, dropped: 2, errors: 2, retries: 0,
  });
});

test("timeouts settle even if fetch ignores abort; exhausted batches do not block later events", async t => {
  const schedule = globalThis.setTimeout;
  const delays = [];
  replaceGlobal(t, "setTimeout", (callback, ms) => {
    delays.push(ms);
    return schedule(callback, 0);
  });
  const calls = capture(t, n => n <= 3 ? new Promise(() => {}) : new Response(null, { status: n === 4 ? 503 : 204 }));
  const monitor = createSecrat(config);
  monitor.recordLogin(unknown, "failure");
  const first = monitor.flush();
  monitor.page(ai);
  await first;
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.signal.aborted));
  assert.deepEqual(delays.slice(0, 6), [250, 2000, 100, 2000, 200, 2000]);
  assert.deepEqual(monitor.deliveryReport(), {
    enabled: true, queued: 1, sent: 0, dropped: 1, errors: 3, retries: 2,
  });
  await monitor.flush();
  assert.equal(calls.length, 5);
  assert.equal(calls[3].body, calls[4].body);
  assert.equal(monitor.deliveryReport().sent, 1);
  assert.equal(monitor.report().logins.failure, 1);
});

test("bounded FIFO includes the in-flight batch, drops newest and shares concurrent flushes", async t => {
  let release;
  const first = new Promise(resolve => { release = resolve; });
  const calls = capture(t, n => n === 1 ? first : new Response());
  const monitor = createSecrat({ ...config, historyLimit: 0 });
  for (let i = 0; i < 50; i++) monitor.page(ai);
  assert.equal(calls.length, 0);
  await Promise.resolve();
  assert.equal(calls.length, 1);
  for (let i = 0; i < 450; i++) monitor.page(unknown);
  assert.equal(monitor.checkRegistration(ai), false);
  monitor.recordLogin(unknown, "unknown");
  assert.equal(monitor.report().traffic.total, 500);
  assert.deepEqual(monitor.events(), []);
  assert.deepEqual(monitor.deliveryReport(), {
    enabled: true, queued: 500, sent: 0, dropped: 2, errors: 0, retries: 0,
  });
  const pending = Promise.all([monitor.flush(), monitor.flush()]);
  assert.equal(calls.length, 1);
  release(new Response());
  await pending;
  assert.equal(calls.length, 10);
  const batches = calls.map(call => JSON.parse(call.body).events);
  assert.ok(batches.every(batch => batch.length === 50));
  assert.ok(batches.flat().every(event => event.type === "pageview"));
  assert.equal(new Set(batches.flat().map(event => event.id)).size, 500);
  assert.deepEqual(monitor.deliveryReport(), {
    enabled: true, queued: 0, sent: 500, dropped: 2, errors: 0, retries: 0,
  });
});
