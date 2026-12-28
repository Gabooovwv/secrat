import test from "node:test";
import assert from "node:assert/strict";
import { createSecrat } from "secrat";

const destination = { endpoint: "https://monitor.test", apiKey: "private-token" };
const request = { headers: { "user-agent": "GPTBot private-header", cookie: "private-cookie" } };
const loginFailures = { windowMs: 60_000, minSamples: 1, failureRate: 0.75 };
const audit = { actorId: "private_staff", action: "role", outcome: "success" };

function capture(t, status = () => 200) {
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, ...init });
    return new Response(null, { status: status(path) });
  };
  t.after(() => { globalThis.fetch = previous; });
  return path => calls.filter(c => c.path === path);
}

test("security queue retries keep stable IDs and never include request, account, limit or actor secrets", async t => {
  let retry = true;
  const calls = capture(t, path => {
    if (path === "/v1/security" && retry) {
      retry = false;
      return 503;
    }
    return 200;
  });
  const monitor = createSecrat({ ...destination, historyLimit: 0, security: {
    loginFailures, auditLimit: 1, alerts: { onAlert: () => {} },
    rateLimits: { login: { limit: 1, windowMs: 60_000, key: () => "private-key" } },
  } });
  monitor.recordLogin(request, "failure", "private-account");
  monitor.checkAccess(request, "login", "private-label");
  monitor.checkAccess(request, "login");
  monitor.recordAudit(audit);
  monitor.recordLogin(request, "success");
  await Promise.all([monitor.flush(), monitor.flush()]);
  const security = calls("/v1/security");
  assert.equal(security.length, 2);
  assert.equal(security[0].body, security[1].body);
  assert.equal(security[0].headers.Authorization, "Bearer private-token");
  assert.equal(security[0].redirect, "manual");
  assert.doesNotMatch(security[0].body, /private|actorId|cookie|user-agent/);
  const { events } = JSON.parse(security[0].body);
  assert.equal(new Set(events.map(e => e.id)).size, 7);
  const transitions = events.filter(e => e.type === "alert");
  assert.deepEqual(transitions.map(e => e.state), ["open", "recovered"]);
  assert.ok(transitions[0].incidentId && transitions[0].incidentId === transitions[1].incidentId);
  assert.ok(events.filter(e => e.type === "delivery").every(e => e.incidentId === transitions[0].incidentId));
  assert.deepEqual(events.filter(e => e.type === "decision").map(e => e.wouldAllow), [true, false]);
  assert.deepEqual(monitor.securityReport().decisions, []);
  assert.deepEqual(monitor.securityReport().forwarding,
    { enabled: true, queued: 0, sent: 7, dropped: 0, errors: 1, retries: 1 });
  assert.equal(calls("/v1/events").length, 1);
  assert.equal(monitor.deliveryReport().sent, 2);
  assert.equal(monitor.deliveryReport().errors, 0);
});

test("security forwarding is independently configurable and actor IDs require explicit opt-in", async t => {
  const calls = capture(t);
  for (const options of [{}, { ...destination, security: { forward: false, forwardActorIds: true } }]) {
    const m = createSecrat({ ...options, security: { loginFailures, auditLimit: 1, ...options.security } });
    m.recordAudit(audit);
    m.recordLogin(request, "failure");
    m.checkAccess(request, "login");
    await m.flush();
    assert.equal(m.securityReport().forwarding, null);
    assert.equal(m.securityReport().alerts.open.length, 1);
  }
  assert.equal(calls("/v1/events").length, 1);
  assert.equal(calls("/v1/security").length, 0);
  const enabled = createSecrat({ ...destination, security: { auditLimit: 1, forwardActorIds: true } });
  enabled.recordAudit(audit);
  await enabled.flush();
  assert.equal(JSON.parse(calls("/v1/security")[0].body).events[0].actorId, audit.actorId);
  assert.throws(() => createSecrat({ security: { forwardActorIds: "false" } }), TypeError);
  assert.throws(() => createSecrat({ security: { forward: 1 } }), TypeError);
});

test("an older service rejecting security batches cannot block access or exhaust the traffic queue", async t => {
  const calls = capture(t, path => path === "/v1/security" ? 404 : 200);
  const monitor = createSecrat({ ...destination, security: {} });
  for (let i = 0; i < 501; i++) assert.ok(monitor.checkAccess(request, "api").allowed);
  monitor.recordLogin(request, "success");
  await monitor.flush();
  assert.equal(calls("/v1/security").length, 10);
  assert.ok(calls("/v1/security").every(c => JSON.parse(c.body).events.length === 50));
  assert.equal(monitor.securityReport().forwarding.dropped, 501);
  assert.equal(monitor.deliveryReport().sent, 1);
});
