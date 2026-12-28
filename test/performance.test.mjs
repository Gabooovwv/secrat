import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import { createSecrat } from "secrat";

const label = "/products/:id";

test("only configured static API labels can be measured", () => {
  const disabled = createSecrat();
  assert.deepEqual(disabled.performanceReport(), []);
  assert.throws(() => disabled.measure(label, () => new Response()), TypeError);
  assert.throws(() => disabled.measureMiddleware(label), TypeError);
  for (const invalid of ["", " ", "/products?secret", "/products#secret", "https://example.test", "x".repeat(101)]) {
    assert.throws(() => createSecrat({ apiLabels: [invalid] }), TypeError);
  }
  assert.throws(() => createSecrat({ apiLabels: Array.from({ length: 101 }, (_, i) => `api-${i}`) }), RangeError);

  const apiLabels = [label];
  const monitor = createSecrat({ apiLabels });
  apiLabels.push("/products/secret");
  assert.throws(() => monitor.measureMiddleware(apiLabels[1]), TypeError);
  const [empty] = monitor.performanceReport();
  assert.equal(empty.requests, 0);
  assert.equal(empty.errorRate, null);
  assert.equal(empty.p95Ms, null);
  assert.equal(empty.p99Ms, null);
});

test("Fetch records status classes and throws without copying bodies or retaining request data", async () => {
  const monitor = createSecrat({ apiLabels: [label, "search"] });
  const request = new Request("https://example.test/products/secret?key=secret#secret", {
    method: "POST", body: "secret", headers: { "user-agent": "GPTBot secret", authorization: "secret" },
  });
  const send = monitor.measure(label, (req, response) => {
    assert.equal(req, request);
    return response;
  });
  for (const response of [new Response("secret"), new Response(null, { status: 301 }),
    new Response(null, { status: 404 }), new Response(null, { status: 503 }), Response.error()]) {
    assert.equal(await send(request, response), response);
    assert.equal(response.bodyUsed, false);
  }
  const failure = new Error("secret");
  await assert.rejects(monitor.measure(label, () => { throw failure; })(request), error => error === failure);
  await assert.rejects(monitor.measure(label, async () => { throw failure; })(request), error => error === failure);
  assert.equal(request.bodyUsed, false);
  assert.equal(getEventListeners(request.signal, "abort").length, 0);
  const report = monitor.performanceReport();
  const [stats, unused] = report;
  assert.equal(stats.label, label);
  assert.equal(stats.requests, 7);
  assert.deepEqual(stats.statusClasses, {
    "1xx": 0, "2xx": 1, "3xx": 1, "4xx": 1, "5xx": 1, unknown: 1, thrown: 2, aborted: 0,
  });
  assert.equal(stats.errors, 5);
  assert.equal(stats.errorRate, 5 / 7);
  assert.deepEqual(stats.ai, { requests: 7, processingMs: stats.processingMs });
  assert.equal(unused.requests, 0);
  assert.doesNotMatch(JSON.stringify(report), /secret|GPTBot/);
  assert.deepEqual(monitor.events(), []);
  stats.ai.requests = stats.statusClasses.thrown = 0;
  assert.equal(monitor.performanceReport()[0].ai.requests, 7);
  assert.equal(monitor.performanceReport()[0].statusClasses.thrown, 2);
});

test("Fetch counts aborts immediately and only once, regardless of handler settlement", async () => {
  const monitor = createSecrat({ apiLabels: [label] });
  const controller = new AbortController();
  const request = new Request("https://example.test", { signal: controller.signal });
  const response = new Response();
  let resolve;
  const pending = monitor.measure(label, () => new Promise(done => { resolve = done; }))(request);
  controller.abort();
  assert.equal(monitor.performanceReport()[0].statusClasses.aborted, 1);
  resolve(response);
  assert.equal(await pending, response);
  await assert.rejects(monitor.measure(label, req => req.signal.throwIfAborted())(request), { name: "AbortError" });
  const [stats] = monitor.performanceReport();
  assert.equal(stats.requests, 2);
  assert.equal(stats.statusClasses.aborted, 2);
  assert.equal(stats.errors, 2);
});

test("Node records only the first of finish, close and synchronous throw", () => {
  const monitor = createSecrat({ apiLabels: [label] });
  const middleware = monitor.measureMiddleware(label);
  const request = { headers: {}, url: "/products/secret" };
  for (const statusCode of [201, 500]) {
    const response = new EventEmitter();
    middleware(request, response, () => { response.statusCode = statusCode; });
    response.emit("finish");
    response.emit("close");
  }
  const aborted = new EventEmitter();
  middleware(request, aborted, () => {
    aborted.emit("close");
    aborted.emit("finish");
  });
  const failed = new EventEmitter();
  const failure = new Error("secret");
  assert.throws(() => middleware(request, failed, () => { throw failure; }), error => error === failure);
  failed.emit("close");
  const [stats] = monitor.performanceReport();
  assert.equal(stats.requests, 4);
  assert.deepEqual(stats.statusClasses, {
    "1xx": 0, "2xx": 1, "3xx": 0, "4xx": 0, "5xx": 1, unknown: 0, thrown: 1, aborted: 1,
  });
  assert.equal(stats.errorRate, 0.75);
  assert.doesNotMatch(JSON.stringify(stats), /secret/);
});

test("nearest-rank latency uses the last 1000 completions; AI and overall totals are cumulative", t => {
  const clock = globalThis.performance;
  let now = 0;
  globalThis.performance = { now: () => now };
  t.after(() => { globalThis.performance = clock; });
  const trusted = { headers: {} };
  const monitor = createSecrat({ historyLimit: 0, apiLabels: [label], isAI: req => req === trusted });
  const middleware = monitor.measureMiddleware(label);
  for (let i = 0; i <= 1000; i++) {
    const response = new EventEmitter();
    response.statusCode = 200;
    middleware(i > 0 && i % 2 === 0 ? trusted : { headers: {} }, response, () => {
      now += i || 5000;
      response.emit("finish");
    });
  }
  const [stats] = monitor.performanceReport();
  assert.equal(stats.requests, 1001);
  assert.equal(stats.processingMs, 505500);
  assert.deepEqual(stats.ai, { requests: 500, processingMs: 250500 });
  assert.equal(stats.samples, 1000);
  assert.equal(stats.p95Ms, 950);
  assert.equal(stats.p99Ms, 990);
  assert.equal(stats.errorRate, 0);
});
