import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { EventEmitter, once } from "node:events";
import { createSecrat } from "secrat";

const request = (ua, headers, method = "POST") => new Request("https://example.test/", {
  method, headers: { "user-agent": ua, ...headers },
  body: method === "POST" ? "original" : null,
});

test("configuration typos cannot silently disable registration checks", () => {
  const monitor = createSecrat();
  assert.throws(() => monitor.wrap("register", () => new Response()), TypeError);
  assert.throws(() => monitor.middleware("register"), TypeError);
});

test("registration policy stops Fetch handlers before they can create accounts", async () => {
  const monitor = createSecrat();
  const created = [];
  const register = monitor.wrap("registration", async (req, context) => {
    created.push([context, await req.text()]);
    return new Response("ok", { status: 201 });
  });
  const ai = request("Claude-Agent");
  assert.equal((await register(ai, 1)).status, 403);
  assert.equal(ai.bodyUsed, false);
  assert.deepEqual(created, []);
  assert.equal((await register(request("Safari/12.3"), 2)).status, 201);
  monitor.setAllowAIRegistration(true);
  assert.equal((await register(ai, 3)).status, 201);
  assert.deepEqual(created, [[2, "original"], [3, "original"]]);
  assert.deepEqual(monitor.report().registrations, { total: 3, blocked: 1, allowed: 2 });
});

test("Fetch logins preserve responses, redirect ambiguity and thrown errors", async () => {
  const monitor = createSecrat();
  const login = monitor.wrap("login", (req, response) => response);
  for (const status of [200, 204, 301, 401, 403, 500]) {
    const response = new Response(null, { status });
    assert.equal(await login(request("GPTBot"), response), response);
  }
  const fail = monitor.wrap("login", async () => { throw new Error("test"); });
  await assert.rejects(fail(request("Firefox/42")), /test/);
  assert.deepEqual(monitor.report().logins, { total: 7, success: 2, failure: 2, unknown: 3 });
  assert.equal(monitor.events().at(-1).visitor, "human");
});

test("HTML adapter excludes prefetch, RSC and HEAD requests", async () => {
  const monitor = createSecrat();
  const view = monitor.wrap("page", () => new Response("html"));
  await view(request("Google-Agent", {}, "GET"));
  await view(request("GPTBot", {}, "HEAD"));
  await view(request("Safari/17", { "sec-purpose": "prefetch" }, "GET"));
  await view(request("Safari/17", { rsc: "1" }, "GET"));
  assert.equal(monitor.report().traffic.total, 1);
  assert.equal(monitor.report().traffic.ai, 1);
});

test("page adapters ignore background route fetches when a proxy strips RSC headers", async () => {
  const monitor = createSecrat();
  const view = monitor.wrap("page", () => new Response("html"));
  const middleware = monitor.middleware("page");
  for (const headers of [
    { "sec-fetch-dest": "empty" }, { accept: "text/x-component" },
    { "sec-fetch-dest": "document" }, { "sec-fetch-dest": "iframe" }, {},
  ]) {
    await view(request("Safari/17", headers, "GET"));
    middleware({ method: "GET", headers }, {}, () => {});
  }
  assert.equal(monitor.report().traffic.total, 6);
});

test("Node middleware logs aborted responses only once", () => {
  const monitor = createSecrat();
  const response = new EventEmitter();
  monitor.middleware("login")(request("Firefox/45"), response, () => {
    response.emit("close");
    response.emit("finish");
  });
  assert.equal(monitor.events().length, 1);
  assert.equal(monitor.events()[0].result, "unknown");
});

test("Node middleware performs end-to-end decisions and logging over HTTP", async t => {
  const monitor = createSecrat();
  let created = 0;
  const server = createServer((req, res) => {
    const route = req.url.slice(1);
    monitor.middleware(route)(req, res, () => {
      if (route === "registration") created++;
      res.statusCode = route === "login" ? 401 : 200;
      res.end("handler");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const send = (path, ua, extra) => fetch(base + path, {
    method: path === "/page" ? "GET" : "POST", headers: { "user-agent": ua, ...extra },
  });

  assert.equal((await send("/registration", "GPTBot")).status, 403);
  assert.equal(created, 0);
  monitor.setAllowAIRegistration(true);
  assert.equal((await send("/registration", "GPTBot")).status, 200);
  assert.equal(created, 1);
  assert.equal((await send("/login", "Chrome/134")).status, 401);
  assert.equal((await send("/page", "ChatGPT-User")).status, 200);
  assert.equal((await send("/collect", "Chrome/134", { "x-secrat-view": "page" })).status, 204);
  assert.equal((await send("/collect", "Chrome/134")).status, 400);
  assert.equal(monitor.report().traffic.human, 1);
  assert.equal(monitor.report().traffic.ai, 1);
  assert.equal(monitor.report().logins.failure, 1);
  assert.deepEqual(monitor.events().map(event => event.type),
    ["registration", "registration", "login", "pageview", "pageview"]);
});
