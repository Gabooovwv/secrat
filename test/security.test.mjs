import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { once } from "node:events";
import { createSecrat } from "secrat";

const human = { headers: { "user-agent": "Firefox/111" } };
const ai = { headers: { "user-agent": "GPTBot" } };
const request = (ua = "Firefox/111", headers = {}) => new Request("https://example.test/private?token=secret", {
  method: "POST", headers: { "user-agent": ua, ...headers },
});
const loginFailures = { windowMs: 1000, minSamples: 3, failureRate: 0.75 };
const last = monitor => monitor.securityReport().decisions.at(-1);

test("security is optional and available in ESM and CommonJS with unchanged event and report shapes", () => {
  const local = createSecrat();
  const enabled = createRequire(import.meta.url)("secrat").createSecrat({ security: {} });
  assert.equal(local.securityReport(), null);
  assert.equal(local.recordAudit({ actorId: "internal", action: "policy", outcome: "success" }), false);
  for (const monitor of [local, enabled]) {
    assert.equal(monitor.checkRegistration(ai), false);
    assert.equal(monitor.checkRegistration(human), true);
    monitor.setAllowAIRegistration(true);
    assert.equal(monitor.checkRegistration(ai), true);
  }
  assert.deepEqual(Object.keys(local.report()), Object.keys(enabled.report()));
  const strip = ({ timestamp, ...event }) => event;
  assert.deepEqual(local.events().map(strip), enabled.events().map(strip));
  assert.equal(enabled.securityReport().mode, "monitor");
});

test("login detection excludes unknowns, requires enough samples, opens once, recovers and expires", () => {
  let at = 100;
  const m = createSecrat({ now: () => at, security: { loginFailures, alerts: { cooldownMs: 0 } } });
  for (const outcome of ["failure", "failure", "unknown", "unknown"]) m.recordLogin(ai, outcome);
  const first = m.securityReport();
  assert.equal(first.loginFailures.samples, 2);
  assert.equal(first.loginFailures.unknown, 2);
  assert.equal(first.alerts.open.length, 0);
  m.recordLogin(ai, "success");
  assert.equal(m.securityReport().alerts.open.length, 0);
  m.recordLogin(ai, "failure");
  const decision = m.checkAccess(human, "login");
  assert.equal(decision.allowed, true);
  assert.deepEqual(decision.reasons, ["loginFailures"]);
  assert.equal(decision.score, 35);
  m.recordLogin(ai, "failure");
  m.recordLogin(ai, "success");
  assert.deepEqual(m.securityReport().alerts.history.map(a => a.state), ["open", "recovered"]);
  assert.equal(m.securityReport().alerts.history[0].observed, 0.75);
  for (let i = 0; i < 2; i++) m.recordLogin(ai, "failure");
  at = 1099;
  assert.equal(m.securityReport().alerts.open.length, 1);
  at++;
  const report = m.securityReport();
  assert.equal(report.loginFailures.failureRate, null);
  assert.equal(report.alerts.history.at(-1).state, "recovered");
  assert.equal(report.alerts.open.length, 0);
});

test("traffic, AI and API errors use independent complete windows and ignore insufficient or zero baselines", async () => {
  let at = 5000;
  const m = createSecrat({
    now: () => at, historyLimit: 0, apiLabels: ["items"],
    security: { anomalies: { windowMs: 100, baselineWindows: 2, multiplier: 2 } },
  });
  const api = m.measure("items", () => new Response(null, { status: 500 }));
  async function add(count) {
    for (let i = 0; i < count; i++) {
      m.page(ai);
      await api(request());
    }
    at += 100;
    return m.securityReport();
  }
  assert.equal((await add(1)).anomalies.completed[0].baseline, null);
  assert.equal((await add(3)).alerts.active.length, 0);
  const spike = await add(4);
  assert.deepEqual(spike.alerts.active, ["traffic", "ai", "apiErrors"]);
  for (const row of spike.anomalies.completed) {
    assert.deepEqual([row.observed, row.baseline, row.threshold], [4, 2, 4]);
  }
  assert.equal(spike.alerts.history.length, 0);
  assert.equal(m.events().length, 0);
  assert.equal(m.checkAccess(human, "api").allowed, true);
  for (let i = 0; i < 8; i++) m.page(human);
  at += 100;
  assert.deepEqual(m.securityReport().alerts.active, ["traffic"]);
  at += 100_000_000;
  assert.equal(m.securityReport().alerts.open.length, 0);
  const cold = await add(15);
  assert.equal(cold.anomalies.completed[0].baseline, 0);
  assert.equal(cold.alerts.active.length, 0);
});

test("assertions cannot grant verified access, explicit verified identity overrides hints, and rules are scoped", async () => {
  const trusted = request("ClaudeBot");
  const custom = request("custom");
  const rules = [
    { agent: "*", action: "api", access: "deny" },
    { agent: "GPTBot", action: "api", access: "allow", verifiedOnly: true },
    { agent: "GPTBot", action: "registration", access: "allow" },
    { agent: "unknown", action: "login", access: "deny" },
    { agent: "GPTBot", action: "page", access: "deny" },
  ];
  const options = {
    agentRules: rules,
    verifyAgent(req) {
      if (req === trusted) return "GPTBot";
      if (req === custom) return "not-an-agent";
      throw new Error("do not disclose");
    },
  };
  const m = createSecrat({ isAI: req => req === custom, apiLabels: ["items"], security: { ...options, mode: "enforce" } });
  assert.equal(m.checkAccess(ai, "api").identity, "asserted");
  assert.equal(m.checkAccess(ai, "api").allowed, false);
  assert.equal(m.checkAccess(request("custom", { "signature-agent": '"https://chatgpt.com"' }), "login").identity, "asserted");
  assert.equal(m.checkAccess(custom, "login").identity, "asserted");
  assert.equal(m.checkAccess(custom, "login").allowed, false);
  assert.equal(m.checkAccess(human, "login").identity, "none");
  assert.equal(m.checkAccess(human, "api").allowed, true);
  assert.equal(m.checkRegistration(ai), false);
  assert.equal(m.checkRegistration(trusted), true);
  assert.equal(last(m).identity, "verified");
  assert.equal(m.events().at(-1).agent, "GPTBot");
  assert.ok(!("identity" in m.events().at(-1)));
  const api = m.measure("items", () => new Response("OK"));
  assert.equal((await api(trusted)).status, 200);
  assert.equal((await api(request("GPTBot"))).status, 403);
  const page = m.wrap("page", () => assert.fail("denied page reached handler"));
  assert.equal((await page(request("GPTBot", { rsc: "1" }))).status, 403);
  const monitor = createSecrat({ security: options });
  const preview = monitor.checkAccess(ai, "page");
  assert.equal(preview.allowed, true);
  assert.equal(preview.wouldAllow, false);
  assert.deepEqual(preview.reasons, ["agentDenied"]);
  assert.equal(monitor.checkRegistration(trusted), false);
  assert.equal(last(monitor).wouldAllow, true);
});

test("Fetch limits are isolated by action, fail closed at capacity, and expire with Retry-After", async () => {
  let at = 200;
  const r = request("Firefox/111", { "x-secrat-view": "page" });
  const budget = { limit: 1, maxKeys: 1, windowMs: 1500, key: req => req === r ? "private-key" : "another" };
  const m = createSecrat({
    now: () => at, apiLabels: ["items"], security: {
      mode: "enforce", rateLimits: { login: budget, registration: budget, api: budget, collect: budget, page: budget },
    },
  });
  let calls = 0;
  const handler = () => { calls++; return new Response(); };
  for (const fn of [m.wrap("login", handler), m.wrap("registration", handler), m.wrap("page", handler),
    m.measure("items", handler), m.collect]) {
    assert.ok((await fn(r)).ok);
    const limited = await fn(r);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "2");
  }
  assert.equal(calls, 4);
  assert.equal(m.report().logins.total, 1);
  assert.deepEqual(m.report().registrations, { total: 2, allowed: 1, blocked: 1 });
  assert.equal(m.report().traffic.total, 1);
  assert.equal(m.performanceReport()[0].requests, 1);
  assert.deepEqual(m.checkAccess(human, "api").reasons, ["keyCapacity"]);
  assert.equal(m.securityReport().rateLimits.every(x => x.keys === 1), true);
  at = 1699;
  assert.equal(m.checkAccess(r, "api").retryAfter, 1);
  at++;
  assert.equal(m.securityReport().rateLimits.every(x => x.keys === 0), true);
  assert.equal(m.checkAccess(human, "api").allowed, true);
  assert.doesNotMatch(JSON.stringify(m.securityReport()), /private-key|another|secret/);
});

test("monitor mode logs what would be blocked and saturates at 100 without affecting login", async () => {
  const m = createSecrat({ historyLimit: 2, security: {
    agentRules: [{ agent: "*", action: "login", access: "deny" }],
    rateLimits: { login: { key: () => "id", limit: 1, windowMs: 10000 } },
  } });
  const login = m.wrap("login", () => new Response());
  for (let i = 0; i < 3; i++) assert.equal((await login(request("GPTBot"))).status, 200);
  const report = m.securityReport();
  assert.deepEqual([report.checked, report.denied, report.wouldDeny, report.decisions.length], [3, 0, 3, 2]);
  assert.equal(last(m).score, 100);
  assert.deepEqual(last(m).reasons, ["agentDenied", "rateExceeded"]);
  assert.throws(() => last(m).reasons.pop());
  const invalid = createSecrat({ security: { mode: "enforce",
    rateLimits: { api: { key: () => { throw new Error("private"); }, limit: 1, windowMs: 2000 } },
  } });
  assert.deepEqual(invalid.checkAccess(human, "api").reasons, ["invalidKey"]);
});

test("audit is server-only and bounded, with allowlisted fields and outcomes, no fake browser events", () => {
  let verified = 0;
  const m = createSecrat({ now: () => 10, security: {
    auditLimit: 3, verifyAgent() { verified++; return "GPTBot"; },
  } });
  const change = { actorId: "operator_1", outcome: "success", action: "settings", apiKey: "secret" };
  assert.equal(m.recordAudit({ ...change, action: "invalid" }), false);
  assert.equal(m.recordAudit({ ...change, actorId: "secret@example.test" }), false);
  assert.equal(m.recordAudit({ ...change, outcome: "invalid" }), false);
  m.recordAudit(change);
  m.recordAudit({ ...change, action: "role", outcome: "denied" });
  m.setAllowAIRegistration(true, "operator_2");
  for (const view of ["audit", "page"]) {
    const response = m.collect(new Request("https://app.test", {
      method: "POST", headers: { "x-secrat-view": view, "x-secrat-agent": "GPTBot" }, body: JSON.stringify(change),
    }));
    assert.equal(response.status, view === "page" ? 204 : 400);
  }
  assert.equal(verified, 0);
  assert.equal(last(m).identity, "none");
  const audit = m.securityReport().audit;
  assert.deepEqual(audit.map(x => x.action), ["settings", "role", "policy"]);
  assert.equal(audit[2].actorId, "operator_2");
  assert.equal(audit[0].timestamp, new Date(10).toISOString());
  assert.doesNotMatch(JSON.stringify(audit), /secret|apiKey/);
  assert.throws(() => { audit[1].outcome = "success"; });
  m.recordAudit(change);
  assert.equal(m.securityReport().audit[0].action, "role");
});

test("Node middleware enforces budgets before handlers and checks only configured response headers", async t => {
  const limit = { key: () => "demo", limit: 1, windowMs: 60_000 };
  const m = createSecrat({ apiLabels: ["items"], security: {
    mode: "enforce", rateLimits: { login: limit, api: limit, collect: limit, registration: limit },
    headers: { items: { "X-Content-Type-Options": "nosniff", "X-Frame-Options": true } },
  } });
  const server = createServer((req, res) => {
    const route = req.url.slice(1);
    const guard = route === "api" ? m.measureMiddleware("items") : m.middleware(route);
    guard(req, res, () => {
      res.setHeader("X-Content-Type-Options", "secret");
      res.end();
    });
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  for (const path of ["login", "registration", "collect", "api"]) {
    const call = () => fetch("http://127.0.0.1:" + server.address().port + "/" + path, {
      method: "POST", headers: { "x-secrat-view": "page" },
    });
    assert.ok((await call()).ok);
    const denied = await call();
    assert.equal(denied.status, 429);
    assert.ok(Number(denied.headers.get("Retry-After")) > 0);
  }
  const ok = () => new Response("OK", { headers: { "X-Content-Type-Options": "nosniff", "X-Frame-Options": "secret" } });
  await m.wrap("page", ok, "items")(request());
  await m.wrap("page", ok, "not-registered")(request());
  assert.deepEqual(m.securityReport().headers, [
    { label: "items", name: "x-content-type-options", checked: 2, missing: 0, unexpected: 1 },
    { label: "items", name: "x-frame-options", checked: 2, missing: 1, unexpected: 0 },
  ]);
  assert.doesNotMatch(JSON.stringify(m.securityReport()), /secret|not-registered/);
});

test("invalid security configuration is rejected before use", () => {
  for (const security of [
    { mode: "enforced" }, { auditLimit: 1001 }, { agentRules: [{ agent: "fake", action: "page", access: "allow" }] },
    { rateLimits: { login: { limit: 0, windowMs: 1 } } }, { rateLimits: { typo: {} } },
    { loginFailures: { ...loginFailures, failureRate: 0 } }, { anomalies: { windowMs: 0 } },
    { anomalies: { windowMs: 100, baselineWindows: 25 } }, { headers: { items: { authorization: true } } },
  ]) assert.throws(() => createSecrat({ security }));
});

test("monitor-only verification keeps legacy decisions and records the alternative", () => {
  const security = { verifyAgent: () => "GPTBot" };
  const m = createSecrat({ security });
  const result = m.checkAccess(human, "registration");
  assert.equal(result.identity, "verified");
  assert.equal(result.allowed, true);
  assert.equal(result.wouldAllow, false);
  assert.equal(m.report().registrations.allowed, 1);
  const enforce = createSecrat({ security: { ...security, mode: "enforce" } });
  assert.equal(enforce.checkRegistration(human), false);
  const audit = createSecrat({ security: { auditLimit: 5 } });
  assert.throws(() => audit.setAllowAIRegistration(true, "a@b.test"), TypeError);
  assert.equal(audit.report().allowAIRegistration, false);
});

test("response monitoring keeps agent, budget and header signals out of the v1 stream", async () => {
  const seen = [];
  const monitor = createSecrat({
    apiLabels: ["search", "other"],
    onEvent(event) { seen.push(event); },
    security: {
      mode: "enforce",
      headers: { search: { "content-security-policy": true } },
      rateLimits: { api: { limit: 1, windowMs: 2000, key: (_request, label) => "private:" + label } },
    },
  });
  const handle = monitor.measure("search", () => new Response(null, {
    headers: { "content-security-policy": "private-csp" },
  }));
  assert.equal((await handle(request())).status, 200);
  assert.equal((await handle(request())).status, 429);
  assert.equal((await monitor.measure("other", () => new Response())(request())).status, 200);
  assert.equal(monitor.securityReport().headers[0].checked, 1);
  assert.doesNotMatch(JSON.stringify(monitor.securityReport()), /private/);
  assert.deepEqual(seen, []);
});
