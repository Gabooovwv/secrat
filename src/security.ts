import { securityForwarding, type SecuritySink } from "./security-forwarding.js";
import { createAlerts, type AlertOptions } from "./alerts.js";
import { createDetection, type LoginFailureRule, type AnomalyRule } from "./detection.js";
import { createPolicy, type PolicyOptions, type SecurityAction } from "./policy.js";
import { integer, history } from "./security-utils.js";
import type { Classification, RequestLike } from "./classify.js";
import type { SecratEvent } from "./index.js";

export interface SecurityOptions extends PolicyOptions {
  loginFailures?: LoginFailureRule;
  anomalies?: AnomalyRule;
  alerts?: AlertOptions;
  auditLimit?: number;
  /** Send security records when a monitoring endpoint and key are configured. Defaults to true. */
  forward?: boolean;
  /** Include internal actor IDs in remote audit records. Defaults to false. */
  forwardActorIds?: boolean;
  /** Static route label -> header name -> true for presence, string for exact match. */
  headers?: Readonly<Record<string, Readonly<Record<string, true | string>>>>;
}

export interface AuditChange {
  readonly actorId: string;
  readonly action: "policy" | "role" | "settings";
  readonly outcome: "success" | "failure" | "denied";
}

export interface AuditRecord extends AuditChange {
  readonly timestamp: string;
}

type ReadHeader = (name: string) => string | number | string[] | undefined | null;
export const securityHeaders = new Set([
  "content-security-policy", "content-security-policy-report-only", "strict-transport-security",
  "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy",
  "cross-origin-opener-policy", "cross-origin-resource-policy", "cross-origin-embedder-policy",
  "cache-control", "x-xss-protection",
]);

type HeaderStat = { expected: true | string; checked: number; missing: number; unexpected: number };

function headerChecks(requirements: SecurityOptions["headers"] = {}, sink: SecuritySink) {
  const routes = new Map<string, Map<string, HeaderStat>>();
  for (const [label, fields] of Object.entries(requirements)) {
    if (routes.size >= 100 || !/^[a-zA-Z0-9_:/.-]{1,100}$/.test(label) || label.includes("//")) {
      throw new TypeError("Invalid security header route label");
    }
    const checks = new Map<string, HeaderStat>();
    for (const [field, expected] of Object.entries(fields)) {
      const name = field.toLowerCase();
      if (!securityHeaders.has(name) || checks.has(name) ||
          (expected !== true && (typeof expected !== "string" || !expected.trim()))) {
        throw new TypeError("Invalid security header requirement");
      }
      checks.set(name, { expected, checked: 0, missing: 0, unexpected: 0 });
    }
    routes.set(label, checks);
  }
  function inspect(label: string | undefined, read: ReadHeader) {
    if (!label) return;
    const checks = routes.get(label);
    if (!checks) return;
    for (const [name, row] of checks) {
      const value = read(name);
      row.checked++;
      const result = value == null || !String(value).trim() ? "missing" :
        row.expected !== true && String(value) !== row.expected ? "unexpected" : "ok";
      if (result !== "ok") row[result]++;
      sink?.header(label, name, result);
    }
  }
  const report = () => [...routes].flatMap(([label, checks]) =>
    [...checks].map(([name, { checked, missing, unexpected }]) => ({ label, name, checked, missing, unexpected })));
  return { inspect, report };
}

export function createSecurity(config: SecurityOptions, start: number, now: () => number, historyLimit: number,
  endpoint?: string, apiKey?: string) {
  if (typeof window !== "undefined" || typeof document !== "undefined") throw new TypeError("Security is server-only");
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new TypeError("Invalid security configuration");
  const limit = Math.min(historyLimit, 1000);
  const auditLimit = integer("auditLimit", config.auditLimit ?? 0, 0, 1000);
  const audit = history<AuditRecord>(auditLimit);
  const sink = securityForwarding(config, endpoint, apiKey, now);
  const headers = headerChecks(config.headers, sink);
  const alerts = createAlerts(config.alerts, limit, sink);
  const detectors = createDetection(config, start, alerts.update);
  const policy = createPolicy(config, start, limit);
  let last = start;
  const time = () => (last = Math.max(last, now()));

  function recordAudit({ actorId, action, outcome }: AuditChange) {
    if (!auditLimit || typeof actorId !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(actorId) ||
        !["policy", "role", "settings"].includes(action) || !["success", "failure", "denied"].includes(outcome)) {
      return false;
    }
    const record = Object.freeze({ actorId, action, outcome, timestamp: new Date(time()).toISOString() });
    audit.add(record);
    sink?.audit(record);
    return true;
  }

  function decide(request: RequestLike, match: Classification, action: SecurityAction,
    label: string | undefined, allowAIRegistration: boolean) {
    const at = time();
    detectors.tick(at);
    const decision = policy.decide(request, match, action, label, allowAIRegistration, at, alerts.active);
    sink?.decision(decision);
    return decision;
  }

  function observe(event: SecratEvent, at: number) {
    last = Math.max(last, at);
    detectors.tick(last, event.type === "login" ? event.result : undefined);
    if (event.type === "pageview") detectors.page?.(event.visitor === "ai");
  }
  function apiError() {
    detectors.tick(time());
    detectors.apiError?.();
  }
  function report() {
    const at = time();
    detectors.tick(at);
    return {
      ...detectors.read(), ...policy.report(at), alerts: alerts.report(),
      audit: audit.read(), headers: headers.report(), forwarding: sink?.report() ?? null,
    };
  }
  return {
    identify: policy.identify, decide, observe, recordAudit, apiError,
    policyChanged(actorId: string) {
      if (auditLimit && !recordAudit({ actorId, action: "policy", outcome: "success" })) {
        throw new TypeError("Expected an internal actor ID");
      }
    },
    inspect: headers.inspect, report,
    async flush() {
      await alerts.flush();
      await sink?.flush();
    },
  };
}

export type SecurityReport = ReturnType<ReturnType<typeof createSecurity>["report"]>;
