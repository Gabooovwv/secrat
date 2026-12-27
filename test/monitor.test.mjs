import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { classify, createSecrat } from "secrat";

const browser = "Mozilla/5.0 (Macintosh) Chrome/133.0.0.0 Safari/537.36";
const req = ua => ({ headers: { "user-agent": ua } });

test("AI tokens take priority over browser markers and generic bot rules", () => {
  for (const token of ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-Agent",
    "Perplexity-User", "Google-Agent", "Google-CloudVertexBot"]) {
    const ua = browser + " (compatible; " + token.toUpperCase() + "/1.0)";
    assert.deepEqual(classify(req(ua)), { visitor: "ai", agent: token, signal: "user-agent" });
  }
  assert.equal(classify(req("notGPTBot")).visitor, "bot");
  assert.equal(classify(req(browser + " Googlebot/2.1")).visitor, "bot");
  assert.equal(classify(req("HeadlessChrome/124 Safari/537.36")).visitor, "bot");
  assert.equal(classify(req(browser)).visitor, "human");
  assert.equal(classify(req("curl/8.1")).visitor, "unknown");
  assert.equal(classify({ headers: {} }).visitor, "unknown");
});

test("supports both Node and Fetch headers, treating agent hints as unverified", () => {
  const headers = { "User-Agent": browser, "Signature-Agent": '"https://chatgpt.com"' };
  const expected = { visitor: "ai", agent: "ChatGPT-Agent", signal: "signature-agent" };
  assert.deepEqual(classify({ headers }), expected);
  assert.deepEqual(classify({ headers: new Headers(headers) }), expected);
  assert.equal(classify({ headers: { ...headers, "Signature-Agent": '"https://chatgpt.com.example"' } }).visitor, "human");
});

test("counts pageviews separately from auth attempts and protects stored events", () => {
  const monitor = createSecrat({ historyLimit: 3 });
  for (const ua of [browser, "GPTBot", "ClaudeBot", "Googlebot", "curl"]) monitor.page(req(ua));
  const first = monitor.report();
  assert.deepEqual(first.traffic, { total: 5, human: 1, ai: 2, bot: 1, unknown: 1 });
  first.traffic.total = 0;
  assert.equal(monitor.report().traffic.total, 5);
  const recent = monitor.events();
  assert.deepEqual(recent.map(event => event.visitor), ["ai", "bot", "unknown"]);
  assert.throws(() => { recent[0].visitor = "human"; });
  recent.pop();
  assert.equal(monitor.events().length, 3);
  assert.ok(Number.isFinite(Date.parse(recent[0].timestamp)));
  monitor.recordLogin(req(browser), "success", "account-324");
  monitor.checkRegistration(req("GPTBot"));
  assert.deepEqual(monitor.events().map(event => event.type), ["pageview", "login", "registration"]);
  assert.equal(monitor.events()[1].accountId, "account-324");
  assert.equal(monitor.report().traffic.total, 5);
});

test("AI toggle is per instance, validates booleans, and accepts an extra server signal", () => {
  const trusted = req(browser);
  const monitor = createSecrat({ isAI: request => request === trusted });
  assert.equal(monitor.checkRegistration(trusted), false);
  assert.equal(monitor.events()[0].signal, "custom");
  for (const ua of [browser, "Googlebot", undefined]) assert.ok(monitor.checkRegistration(req(ua)));
  assert.throws(() => monitor.setAllowAIRegistration("false"), TypeError);
  assert.throws(() => createSecrat({ allowAIRegistration: "true" }), TypeError);
  monitor.setAllowAIRegistration(true);
  assert.ok(monitor.checkRegistration(trusted));
  assert.ok(monitor.checkRegistration(req("GPTBot")));
  assert.equal(createSecrat().checkRegistration(req("GPTBot")), false);
  monitor.setAllowAIRegistration(false);
  assert.equal(monitor.checkRegistration(req("GPTBot")), false);
  assert.deepEqual(monitor.report().registrations, { total: 7, allowed: 5, blocked: 2 });
});

test("event schema excludes credentials, raw URLs, raw headers and arbitrary account data", () => {
  const logged = [];
  const monitor = createSecrat({ onEvent: event => logged.push(event) });
  const request = new Request("https://example.test/secret?token=secret", {
    method: "POST",
    headers: { "user-agent": "secret Claude-Agent/1.0", authorization: "Bearer secret", cookie: "secret" },
    body: '{"password":"secret"}',
  });
  monitor.page(request);
  monitor.checkRegistration(request);
  monitor.recordLogin(request, "failure", "secret@example.org");
  monitor.recordLogin(request, "success", { password: "secret" });
  assert.throws(() => monitor.recordLogin(request, "secret"));
  assert.equal(request.bodyUsed, false);
  assert.equal(JSON.stringify(logged).includes("secret"), false);
  assert.equal(logged.length, 4);
  assert.deepEqual(logged, monitor.events());
});

test("collector counts pageviews only and rejects foreign sites and malformed beacons", () => {
  const monitor = createSecrat();
  function send(view, site = "same-origin", ua = browser, method = "POST") {
    return monitor.collect(new Request("https://example.test/api/secrat", {
      method,
      headers: { "user-agent": ua, "x-secrat-view": view, "sec-fetch-site": site },
      ...(method === "POST" ? { body: '{"type":"login","visitor":"ai","result":"success"}' } : {}),
    }));
  }
  assert.equal(send("page", "same-origin", browser, "GET").status, 405);
  assert.equal(send("login").status, 400);
  assert.equal(send("page", "cross-site").status, 403);
  assert.equal(send("page").status, 204);
  assert.equal(send("webdriver").status, 204);
  assert.equal(send("webdriver", "same-origin", "ClaudeBot").status, 204);
  assert.deepEqual(monitor.report().traffic, { total: 3, ai: 1, human: 1, bot: 1, unknown: 0 });
  assert.equal(monitor.report().logins.total, 0);
  assert.equal(monitor.events()[1].signal, "webdriver");
});

test("history can be disabled, sink failures cannot affect registration", async () => {
  assert.throws(() => createSecrat({ historyLimit: -1 }));
  const monitor = createSecrat({ historyLimit: 0, onEvent(event) {
    if (event.result === "blocked") throw new Error();
    return Promise.reject(new Error());
  } });
  assert.equal(monitor.checkRegistration(req("GPTBot")), false);
  assert.equal(monitor.checkRegistration(req(browser)), true);
  await Promise.resolve();
  assert.deepEqual(monitor.events(), []);
  assert.equal(monitor.report().deliveryErrors, 2);
  assert.equal(monitor.report().registrations.total, 2);
});

test("CommonJS consumers can load both exports", () => {
  const require = createRequire(import.meta.url);
  assert.equal(require("secrat").createSecrat().report().traffic.total, 0);
  assert.equal(typeof require("secrat/browser").startTracking, "function");
});

test("Angular and Vue entry points export framework helpers", async () => {
  const angular = await import("secrat/angular");
  const vue = await import("secrat/vue");
  assert.equal(typeof angular.provideSecratTracking, "function");
  assert.equal(typeof vue.useSecratTracking, "function");
  assert.equal(typeof vue.secratPlugin, "function");
  assert.equal(typeof vue.secratPlugin().install, "function");
});
