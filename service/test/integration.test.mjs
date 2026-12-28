import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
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
  const rotated = await issue(first.id);
  await submit(key, [event], 401);
  await submit(rotated, [event]);
  await call(`${path(first.id)}/revoke`, 204, {}, cookie);
  await submit(rotated, [event], 401);

  await stop();
  await start(true);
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
