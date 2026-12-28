import { securityReport } from "./security.mjs";
import { agents } from "../dist/classify.js";
import { counters } from "../dist/trends.js";
import { digest } from "./accounts.mjs";

const hour = 3_600_000;
const common = ["id", "timestamp", "visitor", "signal", "agent", "type"];
const visitors = ["human", "ai", "bot", "unknown"];
const signals = ["user-agent", "signature-agent", "webdriver", "custom", "none"];

function validEnvelope(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) return false;
  const { id, timestamp } = event;
  if (typeof id !== "string" || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id)) return false;
  if (typeof timestamp !== "string" || timestamp.length !== 24 || !Number.isFinite(Date.parse(timestamp)) ||
      new Date(timestamp).toISOString() !== timestamp || Date.parse(timestamp) > Date.now() + 300_000 ||
      Date.parse(timestamp) < Date.UTC(1970, 0, 1)) return false;
  return true;
}

function validEvent(event) {
  const { visitor, signal, agent, type, source, result } = event;
  if (!visitors.includes(visitor) || !signals.includes(signal)) return false;
  if (agent !== undefined && (visitor !== "ai" || !agents.has(agent))) return false;
  const field = type === "pageview" ? "source" : "result";
  if (Object.keys(event).some(key => !common.includes(key) && key !== field)) return false;
  switch (type) {
    case "pageview": return source === "server" || source === "browser";
    case "login": return ["success", "failure", "unknown"].includes(result);
    case "registration": return result === "allowed" || result === "blocked";
    default: return false;
  }
}

export function validBatch(body, validate = validEvent) {
  return Object.keys(body).length === 1 && Array.isArray(body.events) &&
    body.events.length > 0 && body.events.length <= 50 && body.events.every(e => validEnvelope(e) && validate(e));
}

// A single statement locks the key for the duration of the insert. The payload
// cannot select a project, and an acknowledged retry may insert zero new rows.
export async function ingest(db, key, events) {
  const { rows: [row] } = await db.query(`
    WITH project AS (
      SELECT id FROM projects WHERE key_digest=$1 FOR SHARE
    ), inserted AS (
      INSERT INTO events (project_id,id,observed_at,type,visitor,signal,agent,source,result)
      SELECT p.id,e.id,e.timestamp,e.type,e.visitor,e.signal,e.agent,e.source,e.result
      FROM project p CROSS JOIN jsonb_to_recordset($2::jsonb) AS e(
        id uuid, "timestamp" timestamptz, type text, visitor text, signal text,
        agent text, source text, result text
      )
      ON CONFLICT (project_id,id) DO NOTHING RETURNING id
    )
    SELECT (SELECT count(*)::int FROM inserted) AS accepted FROM project`,
  [digest(key), JSON.stringify(events)]);
  return row;
}

export async function projectReport(db, owner, project) {
  const { rowCount } = await db.query("SELECT 1 FROM projects WHERE id=$1 AND owner_id=$2", [project, owner]);
  if (!rowCount) return null;
  const first = Math.floor(Date.now() / hour) * hour - 23 * hour;
  const buckets = Array.from({ length: 24 }, (_, i) => ({
    start: new Date(first + i * hour).toISOString(), total: 0, ai: 0,
  }));
  // Aggregate in PostgreSQL so the response size does not grow with request volume.
  const { rows: [snapshot] } = await db.query(`
    WITH recent AS (
      SELECT observed_at AS timestamp,type,visitor,signal,agent,source,result
      FROM events WHERE project_id=$1 ORDER BY observed_at DESC, id DESC LIMIT 50
    ), groups AS (
      SELECT floor(extract(epoch FROM (observed_at - $2::timestamptz))/3600)::int AS slot,
             type,visitor,agent,result,count(*) AS n
      FROM events WHERE project_id=$1 AND observed_at >= $2::timestamptz
        AND observed_at < $2::timestamptz + interval '24 hours'
      GROUP BY 1,type,visitor,agent,result
    )
    SELECT (SELECT json_agg(groups) FROM groups) AS totals,
      (SELECT json_agg(json_strip_nulls(row_to_json(recent)) ORDER BY timestamp DESC) FROM recent) AS events`,
  [project, new Date(first)]);
  const { traffic, logins, registrations } = counters();
  const byAgent = new Map();
  for (const { slot, type, visitor, agent, result, n } of snapshot.totals ?? []) {
    if (type === "pageview") {
      traffic.total += n;
      traffic[visitor] += n;
      buckets[slot].total += n;
      if (visitor === "ai") buckets[slot].ai += n;
    } else {
      const totals = type === "login" ? logins : registrations;
      totals.total += n;
      totals[result] += n;
    }
    if (visitor === "ai") {
      const name = agent ?? "Unattributed";
      const row = byAgent.get(name) ?? { agent: name, views: 0, logins: 0, registrations: 0 };
      if (type === "pageview") row.views += n;
      else if (type === "login") row.logins += n;
      else row.registrations += n;
      byAgent.set(name, row);
    }
  }
  const events = snapshot.events ?? [];
  return {
    traffic, logins, registrations, buckets, agents: [...byAgent.values()].sort((a, b) => b.views - a.views),
    events, lastEventAt: events[0]?.timestamp ?? null,
    security: await securityReport(db, project, first),
  };
}
