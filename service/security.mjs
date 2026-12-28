import { agents } from "../dist/classify.js";
import { securityHeaders } from "../dist/security.js";
import { digest } from "./accounts.mjs";

const rules = ["loginFailures", "traffic", "ai", "apiErrors"];
const reasons = new Set([...rules, "agentDenied", "rateExceeded", "keyCapacity", "invalidKey", "aiRegistration"]);
const fields = {
  decision: ["mode", "action", "visitor", "identity", "agent", "status", "wouldAllow", "retryAfter", "score", "reasons"],
  alert: ["incidentId", "rule", "state", "observed", "baseline", "threshold", "samples"],
  delivery: ["incidentId", "state", "channel", "sent", "attempts"],
  audit: ["action", "outcome", "actorId"],
  header: ["label", "name", "result"],
};
const integer = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const numeric = value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
const transition = e => typeof e.incidentId === "string" &&
  /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(e.incidentId) &&
  ["open", "recovered"].includes(e.state);

// IDs and timestamps are validated by the common v1 envelope validator.
export function validSecurityEvent(e) {
  if (typeof e.type !== "string" || !Object.hasOwn(fields, e.type)) return false;
  const allowed = ["id", "timestamp", "type", ...fields[e.type]];
  if (Object.keys(e).some(key => !allowed.includes(key))) return false;
  switch (e.type) {
    case "decision":
      return ["monitor", "enforce"].includes(e.mode) &&
        ["api", "page", "login", "registration", "collect"].includes(e.action) &&
        ["human", "unknown", "bot", "ai"].includes(e.visitor) &&
        (e.visitor === "ai" ? ["verified", "asserted"].includes(e.identity) : e.identity === "none") &&
        (e.agent === undefined || (e.visitor === "ai" && agents.has(e.agent))) &&
        (e.identity !== "verified" || !!e.agent) &&
        (e.action !== "collect" || e.visitor === "unknown") &&
        [200, 403, 429].includes(e.status) && typeof e.wouldAllow === "boolean" &&
        (e.mode !== "enforce" || e.wouldAllow === (e.status === 200)) &&
        (e.mode !== "monitor" || e.status === 200 || (e.action === "registration" && e.status === 403)) &&
        integer(e.retryAfter) && (e.status !== 429 || (e.retryAfter > 0 && e.mode === "enforce")) &&
        integer(e.score, 100) && Array.isArray(e.reasons) && e.reasons.length <= reasons.size &&
        new Set(e.reasons).size === e.reasons.length && e.reasons.every(reason => reasons.has(reason));
    case "alert":
      return transition(e) && rules.includes(e.rule) && numeric(e.observed) &&
        (e.baseline === null || numeric(e.baseline)) && (e.threshold === null || numeric(e.threshold)) &&
        integer(e.samples) && (e.rule !== "loginFailures" ||
          (e.baseline === null && e.observed <= 1 && e.threshold > 0 && e.threshold <= 1));
    case "delivery":
      return transition(e) && ["callback", "webhook"].includes(e.channel) &&
        typeof e.sent === "boolean" && integer(e.attempts, 4) && (!e.sent || e.attempts > 0);
    case "audit":
      return ["role", "policy", "settings"].includes(e.action) && ["success", "failure", "denied"].includes(e.outcome) &&
        (e.actorId === undefined || (typeof e.actorId === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(e.actorId)));
    case "header":
      return typeof e.label === "string" && /^[a-zA-Z0-9_:/.-]{1,100}$/.test(e.label) && !e.label.includes("//") &&
        securityHeaders.has(e.name) && ["ok", "missing", "unexpected"].includes(e.result);
  }
}

export async function ingestSecurity(db, key, events) {
  const { rows: [row] } = await db.query(`
    WITH project AS (
      SELECT id FROM projects WHERE key_digest=$1 FOR SHARE
    ), inserted AS (
      INSERT INTO security_events (project_id,id,observed_at,type,data)
      SELECT p.id,(e->>'id')::uuid,(e->>'timestamp')::timestamptz,e->>'type',
             e - 'id' - 'type' - 'timestamp'
      FROM project p CROSS JOIN jsonb_array_elements($2::jsonb) AS records(e)
      ON CONFLICT DO NOTHING RETURNING id
    )
    SELECT (SELECT count(*)::int FROM inserted) AS accepted FROM project`,
  [digest(key), JSON.stringify(events)]);
  return row;
}

// Invoked only after projectReport checks ownership. Time-window counters are
// independent of the capped lists. Openings stay visible until a matching recovery.
export async function securityReport(db, project, first) {
  const { rows: [report] } = await db.query(`
    WITH period AS NOT MATERIALIZED (
      SELECT type, data FROM security_events
      WHERE project_id=$1 AND observed_at >= $2::timestamptz
        AND observed_at < $2::timestamptz + interval '24 hours'
    ), active AS (
      SELECT a.data, a.observed_at, a.ordinal FROM security_events a
      WHERE a.project_id=$1 AND a.type='alert' AND a.data->>'state'='open'
        AND NOT EXISTS (
          SELECT FROM security_events r WHERE r.project_id=a.project_id AND r.type='alert'
            AND r.data->>'incidentId'=a.data->>'incidentId' AND r.data->>'rule'=a.data->>'rule'
            AND r.data->>'state'='recovered'
        )
    ), latest AS (
      SELECT kinds.kind, rows.* FROM (VALUES ('decision'), ('alert'), ('audit')) AS kinds(kind)
      CROSS JOIN LATERAL (
        SELECT data || jsonb_build_object('timestamp',observed_at) AS item, observed_at, ordinal
        FROM security_events WHERE project_id=$1 AND type=kinds.kind
        ORDER BY observed_at DESC, ordinal DESC LIMIT 50
      ) rows
    ), checks AS (
      SELECT data->>'label' AS label, data->>'name' AS name, count(*) AS checked,
        count(*) FILTER (WHERE data->>'result'='missing') AS missing,
        count(*) FILTER (WHERE data->>'result'='unexpected') AS unexpected
      FROM period WHERE type='header' GROUP BY 1,2
      ORDER BY count(*) FILTER (WHERE data->>'result'<>'ok') DESC, 1,2 LIMIT 100
    )
    SELECT
      (SELECT max(observed_at) FROM security_events WHERE project_id=$1) AS "lastEventAt",
      (SELECT count(*)::int FROM active) AS "openCount",
      (SELECT json_agg(a.item ORDER BY a.observed_at DESC, a.ordinal DESC) FROM (
        SELECT data || jsonb_build_object('timestamp',observed_at) AS item, observed_at, ordinal
        FROM active ORDER BY observed_at DESC, ordinal DESC LIMIT 50
      ) a) AS open,
      (SELECT json_agg(item ORDER BY observed_at DESC,ordinal DESC) FROM latest WHERE kind='alert') AS alerts,
      (SELECT json_agg(item ORDER BY observed_at DESC,ordinal DESC) FROM latest WHERE kind='decision') AS decisions,
      (SELECT json_agg(item ORDER BY observed_at DESC,ordinal DESC) FROM latest WHERE kind='audit') AS audit,
      (SELECT json_agg(checks) FROM checks) AS headers,
      (SELECT json_build_object(
        'checked', count(*) FILTER (WHERE type='decision'),
        'denied', count(*) FILTER (WHERE type='decision' AND data->>'status'<>'200'),
        'wouldDeny', count(*) FILTER (WHERE type='decision' AND data->>'mode'='monitor'
          AND data->>'status'='200' AND data->>'wouldAllow'='false'),
        'limited', count(*) FILTER (WHERE type='decision' AND data->>'status'='429'),
        'peakScore', max((data->>'score')::int) FILTER (WHERE type='decision'),
        'recovered', count(*) FILTER (WHERE type='alert' AND data->>'state'='recovered'),
        'headerIssues', count(*) FILTER (WHERE type='header' AND data->>'result'<>'ok')
      ) FROM period) AS totals,
      (SELECT json_agg(d) FROM (
        SELECT data->>'channel' AS channel, count(*) FILTER (WHERE data->>'sent'='true') AS sent,
          count(*) FILTER (WHERE data->>'sent'='false') AS dropped,
          sum(greatest(0,(data->>'attempts')::int-1)) AS retries
        FROM period WHERE type='delivery' GROUP BY 1 ORDER BY 1
      ) d) AS delivery`, [project, new Date(first)]);
  for (const key of ["open", "alerts", "decisions", "audit", "headers", "delivery"]) report[key] ??= [];
  return report;
}
