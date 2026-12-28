import { ingestSecurity, validSecurityEvent } from "./security.mjs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createSession, credentials, digest, login, register, sessionAccount, token } from "./accounts.mjs";
import { ingest, projectReport, validBatch } from "./events.mjs";

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/app.js", ["app.js", "text/javascript"]],
]);
const projectFields = 'id,name,domain,environment,key_digest IS NOT NULL AS "hasKey"';

class InputError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function jsonBody(req, limit) {
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    throw new InputError(415, "Expected application/json");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw new InputError(413, "Request too large");
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {
    // Never include the body or parser diagnostic in a response.
  }
  throw new InputError(400, "Expected a JSON object");
}

function projectDetails(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const domain = typeof body.domain === "string" ? body.domain.trim().toLowerCase() : "";
  const environment = typeof body.environment === "string" ? body.environment.trim().toLowerCase() : "";
  if (!name || name.length > 80 || domain.length > 253 ||
      !domain.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) ||
      !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(environment)) {
    throw new InputError(400, "Use a project name, hostname without protocol or path, and a short environment name.");
  }
  return { name, domain, environment };
}

export function createApp(db, { origin, registration = false }) {
  const url = new URL(origin);
  if (origin !== url.origin || (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Error("SECRAT_ORIGIN must be an HTTPS origin or HTTP loopback without a trailing slash");
  }
  const cookie = (value, age) => `secrat_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}` +
    (url.protocol === "https:" ? "; Secure" : "");
  let activeLogins = 0;

  return createServer({ requestTimeout: 15_000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };
    const fail = (status, error) => send(status, { error });
    try {
      const path = req.url.split("?")[0];
      const post = req.method === "POST";
      if (!post && req.method !== "GET") return fail(405, "Method not allowed");
      if (path === "/health" && !post) {
        await db.query("SELECT 1");
        return send(200, { ok: true });
      }
      if (post && (path === "/v1/events" || path === "/v1/security")) {
        const security = path === "/v1/security";
        const key = /^Bearer (sk_[\w-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
        if (!key) return fail(401, "Invalid project key");
        const body = await jsonBody(req, 32_768);
        if (!validBatch(body, security ? validSecurityEvent : undefined)) return fail(400, "Expected 1–50 valid v1 events");
        const result = await (security ? ingestSecurity : ingest)(db, key, body.events);
        return result ? send(200, result) : fail(401, "Invalid project key");
      }
      if (/^\/v\d+\//.test(path)) return fail(404, "Unsupported API route. Use POST /v1/events or /v1/security");

      // Trust only the explicitly configured dashboard host, not forwarded headers.
      if (req.headers.host !== url.host) return fail(403, "Unexpected dashboard host");
      const asset = assets.get(path);
      if (!post && asset) {
        const bytes = await readFile(new URL(`./public/${asset[0]}`, import.meta.url));
        res.writeHead(200, { "Content-Type": asset[1] + "; charset=utf-8" });
        return res.end(bytes);
      }
      if (post && (req.headers.origin !== origin || req.headers["x-secrat-admin"] !== "1")) {
        return fail(403, "Expected a same-origin dashboard request");
      }
      const body = post ? await jsonBody(req, 4096) : null;
      if (post && (path === "/api/login" || path === "/api/register")) {
        const signup = path === "/api/register";
        if (signup && !registration) return fail(403, "Registration disabled");
        const user = credentials(body);
        if (!user) return fail(400, "Use a valid email and a 12–256 character password.");
        if (activeLogins >= 3) return fail(429, "Please try again later");
        activeLogins++;
        try {
          const account = signup ? await register(db, user) : await login(db, user);
          if (!account) return fail(signup ? 409 : 401, signup ? "Cannot register account" : "Invalid credentials");
          res.setHeader("Set-Cookie", cookie(await createSession(db, account.id), 43_200));
          return send(200, { email: account.email });
        } finally {
          activeLogins--;
        }
      }
      const account = await sessionAccount(db, req.headers.cookie);
      if (!post && path === "/api/session") return send(200, { email: account?.email ?? null, registration });
      if (!account) return fail(401, "Sign in required");
      if (post && path === "/api/logout") {
        await db.query("DELETE FROM sessions WHERE digest=$1", [account.digest]);
        res.setHeader("Set-Cookie", cookie("", 0));
        return send(204);
      }
      if (path === "/api/projects") {
        if (!post) {
          const { rows } = await db.query(`SELECT ${projectFields} FROM projects
            WHERE owner_id=$1 ORDER BY domain,environment`, [account.id]);
          return send(200, { projects: rows });
        }
        const { name, domain, environment } = projectDetails(body);
        const { rows: [project] } = await db.query(`INSERT INTO projects (owner_id,name,domain,environment)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING ${projectFields}`,
        [account.id, name, domain, environment]);
        return project ? send(201, { project }) : fail(409, "This domain and environment already exist");
      }
      const match = /^\/api\/projects\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\/(key|revoke|report)$/.exec(path);
      if (match && !post && match[2] === "report") {
        const report = await projectReport(db, account.id, match[1]);
        if (report) return send(200, report);
      }
      if (match && post && match[2] !== "report") {
        const apiKey = match[2] === "key" ? `sk_${token()}` : null;
        const { rowCount } = await db.query("UPDATE projects SET key_digest=$1 WHERE id=$2 AND owner_id=$3",
          [apiKey && digest(apiKey), match[1], account.id]);
        if (rowCount) return apiKey ? send(201, { apiKey }) : send(204);
      }
      return fail(404, "Not found");
    } catch (error) {
      if (error instanceof InputError) return fail(error.status, error.message);
      console.error("Secrat request failed", error.code ?? "internal");
      return fail(503, "Service unavailable");
    }
  });
}
