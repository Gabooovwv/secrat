// Explicit opt-in only. Never use a developer's Compose project, .env, volume or credentials.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSecrat } from "../../dist/index.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const id = "secrat-test-" + randomUUID();
const image = id + ":local";
const tmp = mkdtempSync(join(tmpdir(), "secrat-"));
const file = name => join(tmp, name);
writeFileSync(file("empty.env"), "");
writeFileSync(file("test.yaml"), JSON.stringify({ services: { monitor: { image } } }));
writeFileSync(file("offline.yaml"), JSON.stringify({ networks: { default: { internal: true } } }));

async function freePort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  return port;
}

const admin = { email: "admin@example.test", password: randomUUID() };
const port = await freePort();
const env = {
  ...process.env, POSTGRES_PASSWORD: randomUUID(), SECRAT_PORT: String(port), SECRAT_ORIGIN: "http://127.0.0.1:" + port,
  SECRAT_ADMIN_EMAIL: admin.email, SECRAT_ADMIN_PASSWORD: admin.password, SECRAT_REGISTRATION: "false",
};
const used = new Set();
function stack(name, offline = false) {
  const project = id + "-" + name;
  used.add(name);
  const flags = ["compose", "--env-file", file("empty.env"), "-p", project,
    "-f", "compose.yaml", "-f", file("test.yaml")];
  if (offline) flags.push("-f", file("offline.yaml"));
  return (args, input) => execFileSync("docker", [...flags, ...args], {
    cwd: root, env, input, timeout: 240_000, stdio: ["pipe", "pipe", "inherit"],
  });
}
const db = ["exec", "-T", "db"];
const auth = ["-U", "secrat", "-d", "secrat"];
const sql = (run, statement) => run([...db, "psql", ...auth, "-v", "ON_ERROR_STOP=1", "-Atc", statement]).toString().trim();
const snapshot = run => sql(run, `
  SELECT jsonb_agg(a ORDER BY id) FROM accounts a;
  SELECT jsonb_agg(p ORDER BY id) FROM projects p;
  SELECT jsonb_agg(e ORDER BY project_id,id) FROM events e;
  SELECT jsonb_agg(s ORDER BY project_id,id) FROM security_events s;`);
const cached = ["up", "-d", "--wait", "--pull", "never", "--no-build"];

let cookie = "";
async function api(path, body, expected = 200) {
  const origin = env.SECRAT_ORIGIN;
  const response = await fetch(origin + path, {
    method: body ? "POST" : "GET",
    headers: { origin, cookie, "content-type": "application/json", "x-secrat-admin": "1" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, expected, path + " returned " + response.status);
  if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
  return response.json();
}

async function project(name) {
  const { project } = await api("/api/projects", {
    name, domain: name + ".example.test", environment: "test",
  }, 201);
  const path = "/api/projects/" + project.id;
  const { apiKey } = await api(path + "/key", {}, 201);
  return { endpoint: env.SECRAT_ORIGIN, apiKey, report: () => api(path + "/report") };
}

const source = stack("source");
let built = false;
try {
  source(["build", "monitor"]);
  built = true;
  source(["up", "-d", "--wait", "--no-build"]);
  assert.equal((await api("/health")).ok, true);
  await api("/api/login", admin);
  const first = await project("dashboard");
  const credentials = { endpoint: first.endpoint, apiKey: first.apiKey };
  const loginFailures = { windowMs: 60_000, minSamples: 1, failureRate: 0.75 };
  const alerts = { onAlert: () => {} };
  const monitor = createSecrat({ ...credentials, apiLabels: ["products"], security: {
    loginFailures, alerts, auditLimit: 5, headers: { products: { "X-Content-Type-Options": "nosniff" } },
    agentRules: [{ action: "login", agent: "GPTBot", access: "deny" }],
  } });
  const ai = { headers: { "user-agent": "GPTBot" } };
  monitor.page(ai);
  monitor.recordLogin(ai, "failure");
  assert.equal(monitor.checkAccess(ai, "login").wouldAllow, false);
  assert.equal(monitor.checkRegistration(ai), false);
  monitor.recordAudit({ actorId: "private_staff", action: "settings", outcome: "success" });
  await monitor.measure("products", () => new Response(null))(new Request("https://example.test/"));
  await monitor.flush();
  assert.equal(monitor.deliveryReport().sent, 3);
  const worker = createSecrat({ ...credentials, security: { loginFailures, alerts } });
  worker.recordLogin(ai, "failure");
  worker.recordLogin(ai, "success");
  await worker.flush();
  const original = await first.report();
  assert.equal(original.events.length, 5);
  assert.equal(original.security.openCount, 1);
  assert.equal(original.security.totals.recovered, 1);
  assert.equal(original.security.totals.headerIssues, 1);
  assert.equal(original.security.totals.wouldDeny, 1);
  assert.equal(original.security.delivery[0].sent, 3);
  assert.doesNotMatch(JSON.stringify(original), /private_staff/);
  console.log("PASS Fresh install, database health, login, traffic and security delivery");

  if (process.argv.includes("--examples")) {
    const { checkExamples } = await import("../../examples/test/browser.mjs");
    await checkExamples(project, freePort, first.endpoint, admin);
  }

  const before = snapshot(source);
  const dump = source([...db, "pg_dump", ...auth, "-Fc"]);
  assert.equal(dump.subarray(0, 5).toString(), "PGDMP");
  console.log("PASS PostgreSQL custom-format backup (" + dump.length + " bytes)");

  // Pick a different port while the first is still occupied. No pooled HTTP
  // connection to the source stack can then be reused for the restored stack.
  const restorePort = await freePort();
  // Recreate both containers with the original named volume and no outbound network.
  source(["down"]);
  const isolated = stack("source", true);
  isolated(cached);
  isolated(["exec", "-T", "monitor", "node", "-e",
    "fetch('http://127.0.0.1:4180/health').then(r=>process.exit(r.ok?0:1))"]);
  assert.ok(snapshot(isolated) === before, "Data changed after container recreation");
  console.log("PASS Offline restart with cached images and original volume");
  isolated(["down"]);
  env.SECRAT_PORT = String(restorePort);
  env.SECRAT_ORIGIN = "http://127.0.0.1:" + restorePort;
  const fresh = stack("restore");
  fresh([...cached, "db"]);
  assert.equal(sql(fresh, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"), "0");
  fresh([...db, "pg_restore", "--exit-on-error", "--no-owner", ...auth], dump);
  assert.ok(Number(sql(fresh, "SELECT count(*) FROM sessions")) > 0);
  sql(fresh, "DELETE FROM sessions");
  fresh([...cached, "monitor"]);
  assert.ok(snapshot(fresh) === before, "Restored accounts, projects or events differ");
  await api("/api/projects", undefined, 401);
  await api("/api/login", admin);
  const report = await first.report();
  assert.equal(report.events.length, 5);
  assert.deepEqual(report.security, original.security);
  const restored = createSecrat({ endpoint: env.SECRAT_ORIGIN, apiKey: first.apiKey, security: {} });
  restored.page(ai);
  restored.checkAccess(ai, "page");
  await restored.flush();
  assert.equal(restored.deliveryReport().sent, 1);
  assert.equal((await first.report()).events.length, 6);
  assert.equal((await first.report()).security.totals.checked, original.security.totals.checked + 1);
  console.log("PASS Empty-volume restore, identical security records, expired sessions, re-login and new events");
} finally {
  for (const name of used) stack(name)(["down", "--volumes"]);
  if (built) execFileSync("docker", ["image", "rm", image]);
  rmSync(tmp, { recursive: true, force: true });
}
