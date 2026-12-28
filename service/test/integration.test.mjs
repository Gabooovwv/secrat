import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { createSecrat } from "../../dist/index.js";
import { createApp } from "../app.mjs";
import { initialize } from "../accounts.mjs";

test("SDK → PostgreSQL → dashboard, including project and account boundaries", async t => {
  const schema = "test_" + randomUUID().replaceAll("-", "");
  const db = new pg.Pool({ options: `-c search_path=${schema}` });
  await db.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    await db.query(`DROP SCHEMA ${schema} CASCADE`);
    await db.end();
  });
  const admin = { email: "admin@example.test", password: randomUUID() };
  const other = { email: "other@example.test", password: randomUUID() };
  await initialize(db, admin);
  await initialize(db, other);
  assert.equal((await db.query("SELECT * FROM accounts")).rowCount, 1);

  // Use the same origin validation as the production service, on an ephemeral port.
  const host = "127.0.0.1";
  let app, origin;
  async function start(registration) {
    const reserve = createServer().listen(0, host);
    await once(reserve, "listening");
    const { port } = reserve.address();
    origin = `http://${host}:${port}`;
    reserve.close();
    await once(reserve, "close");
    app = createApp(db, { origin, registration }).listen(port, host);
    await once(app, "listening");
  }
  async function stop() {
    app.close();
    await once(app, "close");
  }
  await start(false);
  t.after(stop);

  async function call(path, status, body, cookie = "", headers = {}) {
    const response = await fetch(origin + path, {
      method: body ? "POST" : "GET",
      headers: { origin, cookie, "x-secrat-admin": "1", "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    const result = response.status === 204 ? null : await response.json();
    assert.equal(response.status, status, `${path}: ${result?.error ?? "unexpected status"}`);
    return { result, cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }

  await call("/api/register", 403, other);
  await call("/api/login", 401, other);
  await call("/api/projects", 401);
  const { cookie } = await call("/api/login", 200, admin);
  const project = { name: "Example", domain: "Example.com", environment: "production" };
  await call("/api/projects", 403, project, cookie, { origin: "https://foreign.test" });
  await call("/api/projects", 400, { ...project, domain: "https://example.com/path" }, cookie);
  const add = async domain => (await call("/api/projects", 201, { ...project, domain }, cookie)).result.project;
  const first = await add(project.domain);
  const second = await add("second.example.com");
  assert.equal(first.domain, "example.com");
  await call("/api/projects", 409, project, cookie);
  const path = id => `/api/projects/${id}`;
  const issue = async id => (await call(`${path(id)}/key`, 201, {}, cookie)).result.apiKey;
  const report = async id => (await call(`${path(id)}/report`, 200, undefined, cookie)).result;
  const key = await issue(first.id);
  const secondKey = await issue(second.id);
  const auth = key => ({ authorization: `Bearer ${key}` });
  await call(`${path(first.id)}/report`, 401, undefined, "", auth(key));
  const list = (await call("/api/projects", 200, undefined, cookie)).result.projects;
  assert.equal(list.length, 2);
  assert.equal(JSON.stringify(list).includes(key), false);
  assert.equal((await report(first.id)).lastEventAt, null);

  const monitor = createSecrat({ endpoint: origin, apiKey: key, historyLimit: 0 });
  const ai = { headers: { "user-agent": "GPTBot" } };
  monitor.page(ai);
  monitor.recordLogin(ai, "success", "private-account");
  assert.equal(monitor.checkRegistration(ai), false);
  await monitor.flush();
  assert.equal(monitor.deliveryReport().sent, 3);
  const snapshot = await report(first.id);
  assert.equal(snapshot.traffic.ai, 1);
  assert.equal(snapshot.logins.success, 1);
  assert.equal(snapshot.registrations.blocked, 1);
  assert.equal(snapshot.buckets.length, 24);
  assert.equal(snapshot.buckets.at(-1).ai, 1);
  assert.deepEqual(snapshot.agents, [{ agent: "GPTBot", views: 1, logins: 1, registrations: 1 }]);
  assert.equal(snapshot.events.length, 3);
  assert.ok(!JSON.stringify(snapshot).includes("private-account"));
  assert.equal((await report(second.id)).events.length, 0);

  const event = {
    id: randomUUID(), timestamp: new Date().toISOString(), type: "pageview",
    signal: "none", visitor: "unknown", source: "server",
  };
  const submit = async (key, events, status = 200) =>
    (await call("/v1/events", status, { events }, "", auth(key))).result;
  await call("/v2/events", 404, { events: [event] }, "", auth(key));
  await submit(key, [event, { ...event, accountId: "never" }], 400);
  await submit(key, [{ ...event, projectId: second.id }], 400);
  await submit(key, Array(51).fill(event), 400);
  await submit(key, [{ ...event, extra: "x".repeat(33000) }], 413);
  assert.equal((await submit(key, [event])).accepted, 1);
  assert.equal((await submit(key, [event])).accepted, 0);
  assert.equal((await submit(secondKey, [event])).accepted, 1);

  // Simulate an existing 1.3.0 database before the next service startup.
  await db.query("DROP TABLE security_events");
  await initialize(db, admin);
  assert.equal((await report(first.id)).events.length, 4);
  const security = async id => (await report(id)).security;
  const sendSecurity = async (token, events, status = 200) =>
    (await call("/v1/security", status, { events }, "", auth(token))).result;
  assert.equal(snapshot.security.lastEventAt, null);
  assert.equal(snapshot.security.openCount, 0);
  assert.deepEqual(snapshot.security.decisions, []);
  const options = {
    endpoint: origin, apiKey: key, historyLimit: 0, apiLabels: ["products"],
    security: {
      auditLimit: 2, headers: { products: { "X-Content-Type-Options": "nosniff", "Referrer-Policy": true } },
      verifyAgent: () => "GPTBot", agentRules: [{ agent: "GPTBot", action: "login", access: "deny" }],
      loginFailures: { windowMs: 60_000, minSamples: 1, failureRate: 0.75 },
      alerts: { onAlert: () => {} },
    },
  };
  const m = createSecrat(options);
  m.recordLogin(ai, "failure", "private-account");
  assert.ok(m.checkAccess(ai, "login").allowed);
  m.recordAudit({ actorId: "private_staff", action: "settings", outcome: "success" });
  await m.measure("products", () => new Response(null, {
    headers: { "X-Content-Type-Options": "private-value" },
  }))(new Request("https://example.test/private-path"));
  await m.flush();
  assert.equal(m.securityReport().forwarding.sent, 7);
  const initial = await security(first.id);
  assert.equal(initial.openCount, 1);
  assert.equal(initial.open[0].rule, "loginFailures");
  assert.equal(initial.audit[0].action, "settings");
  assert.equal(initial.decisions.find(d => d.action === "login").identity, "verified");
  assert.deepEqual(initial.headers, [
    { label: "products", name: "referrer-policy", checked: 1, missing: 1, unexpected: 0 },
    { label: "products", name: "x-content-type-options", checked: 1, missing: 0, unexpected: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(initial), /private|actorId/);
  assert.equal((await security(second.id)).lastEventAt, null);

  const otherWorker = createSecrat({ ...options, security: {
    ...options.security, mode: "enforce", forwardActorIds: true,
    rateLimits: { api: { limit: 1, windowMs: 60000, key: () => "private-limit-key" } },
    alerts: { retries: 0, onAlert: () => { throw new Error("private-error"); } },
  } });
  otherWorker.recordLogin(ai, "failure");
  otherWorker.recordAudit({ actorId: "staff_1", action: "role", outcome: "denied" });
  assert.equal(otherWorker.checkAccess(ai, "login").status, 403);
  otherWorker.checkAccess(ai, "api");
  assert.equal(otherWorker.checkAccess(ai, "api").status, 429);
  await otherWorker.flush();
  assert.equal((await security(first.id)).openCount, 2);
  m.recordLogin(ai, "success");
  await m.flush();
  const current = await security(first.id);
  assert.equal(current.openCount, 1);
  assert.notEqual(current.open[0].incidentId, initial.open[0].incidentId);
  assert.equal(current.alerts.find(a => a.state === "recovered").incidentId, initial.open[0].incidentId);
  assert.deepEqual(current.totals, {
    checked: 5, denied: 2, wouldDeny: 1, limited: 1, peakScore: 85, recovered: 1, headerIssues: 2,
  });
  assert.equal(current.audit[0].actorId, "staff_1");
  assert.deepEqual(current.delivery, [{ channel: "callback", sent: 2, dropped: 1, retries: 0 }]);
  assert.doesNotMatch(JSON.stringify(current), /private/);

  const opening = {
    id: randomUUID(), timestamp: new Date(Date.now() - 172800000).toISOString(), type: "alert",
    incidentId: randomUUID(), rule: "traffic", state: "open", observed: 30, baseline: 10, threshold: 20, samples: 3,
  };
  const recovery = { ...opening, id: randomUUID(), state: "recovered", observed: 0 };
  const decision = { ...initial.decisions[0], timestamp: event.timestamp, id: randomUUID(), type: "decision" };
  await call("/v1/security", 401, { events: [opening] }, cookie);
  await sendSecurity(key, Array(51).fill(opening), 400);
  await submit(key, [opening], 400);
  for (const invalid of [
    event, { ...opening, projectId: second.id }, { ...opening, state: "closed" }, { ...opening, incidentId: null },
    { ...opening, type: "constructor" }, { ...decision, score: 101 }, { ...decision, reasons: ["untrusted"] },
    { ...decision, accountId: "private" }, { ...decision, agent: "not-an-agent" },
    { id: event.id, timestamp: event.timestamp, type: "header", label: "products", name: "cookie", result: "ok" },
    { id: event.id, timestamp: event.timestamp, type: "audit", actorId: "raw@email", action: "role", outcome: "success" },
    { id: event.id, timestamp: event.timestamp, type: "delivery", incidentId: opening.incidentId,
      channel: "callback", state: "open", sent: true, attempts: 0 },
  ]) await sendSecurity(key, [opening, invalid], 400);
  assert.equal((await sendSecurity(key, [opening])).accepted, 1);
  assert.equal((await sendSecurity(key, [opening, { ...opening, id: randomUUID() }])).accepted, 0);
  assert.equal((await security(first.id)).openCount, 2, "unresolved openings outlive the 24-hour window");
  assert.equal((await sendSecurity(secondKey, [recovery])).accepted, 1);
  assert.equal((await sendSecurity(secondKey, [opening])).accepted, 1);
  assert.equal((await security(second.id)).openCount, 0, "late opening must not undo a recovery");
  assert.equal((await security(first.id)).openCount, 2, "cannot close another project's alert");
  await sendSecurity(key, [recovery]);
  assert.equal((await security(first.id)).totals.recovered, 1);
  await sendSecurity(secondKey, Array.from({ length: 50 }, () => ({ ...decision, id: randomUUID() })));
  const concurrent = await Promise.all([sendSecurity(secondKey, [decision]), sendSecurity(secondKey, [decision])]);
  assert.equal(concurrent[0].accepted + concurrent[1].accepted, 1);
  const many = await security(second.id);
  assert.equal(many.decisions.length, 50);
  assert.equal(many.totals.checked, 51);

  const demo = await add("alerts.example.com");
  const script = fileURLToPath(new URL("../../examples/alerts/demo.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [script, "--dashboard"], {
    env: { SECRAT_ENDPOINT: origin, SECRAT_API_KEY: await issue(demo.id) },
  });
  const simulated = await security(demo.id);
  assert.equal(simulated.openCount, 0);
  assert.deepEqual(simulated.alerts.map(a => a.state), ["recovered", "open"]);
  assert.equal(simulated.totals.wouldDeny, 2);
  assert.equal(simulated.delivery[0].sent, 2);

  const saved = await security(first.id);
  const rotated = await issue(first.id);
  await submit(key, [event], 401);
  await sendSecurity(key, [opening], 401);
  await sendSecurity(rotated, [opening]);
  await submit(rotated, [event]);
  await call(`${path(first.id)}/revoke`, 204, {}, cookie);
  await submit(rotated, [event], 401);
  await sendSecurity(rotated, [opening], 401);

  await stop();
  await initialize(db, admin);
  await start(true);
  assert.deepEqual(await security(first.id), saved);
  assert.equal((await report(first.id)).traffic.total, 2);
  assert.equal((await report(second.id)).traffic.total, 1);
  const stranger = (await call("/api/register", 200, other)).cookie;
  assert.deepEqual((await call("/api/projects", 200, undefined, stranger)).result.projects, []);
  await call(`${path(first.id)}/report`, 404, undefined, stranger);
  await call(`${path(second.id)}/key`, 404, {}, stranger);
  await call(`${path(second.id)}/revoke`, 404, {}, stranger);
  await call("/api/logout", 204, {}, cookie);
  await call("/api/projects", 401, undefined, cookie);
});
