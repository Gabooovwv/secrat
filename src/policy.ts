import { agents, type Classification, type RequestLike } from "./classify.js";
import type { AlertRule } from "./alerts.js";
import { history, integer } from "./security-utils.js";

export type SecurityAction = "page" | "api" | "login" | "registration" | "collect";
export type AgentIdentity = "none" | "asserted" | "verified";

export interface AgentRule {
  action: Exclude<SecurityAction, "collect">;
  agent: string;
  verifiedOnly?: boolean;
  access: "allow" | "deny";
}

export interface RateLimit {
  limit: number;
  windowMs: number;
  maxKeys?: number;
  /** A short, opaque server-provided identifier. Never included in reports. */
  key: (request: RequestLike, label?: string) => string;
}

export interface PolicyOptions {
  mode?: "monitor" | "enforce";
  rateLimits?: Partial<Record<SecurityAction, RateLimit>>;
  verifyAgent?: (request: RequestLike) => string | undefined;
  agentRules?: readonly AgentRule[];
}

export type RiskReason = AlertRule | "agentDenied" | "rateExceeded" | "keyCapacity" | "invalidKey" | "aiRegistration";
export interface AccessDecision extends Classification {
  readonly timestamp: string;
  readonly action: SecurityAction;
  readonly identity: AgentIdentity;
  readonly allowed: boolean;
  readonly wouldAllow: boolean;
  readonly status: 200 | 403 | 429;
  readonly retryAfter: number;
  readonly score: number;
  readonly reasons: readonly RiskReason[];
}

const actions: SecurityAction[] = ["page", "api", "login", "registration", "collect"];
const weights: Record<RiskReason, number> = {
  loginFailures: 35, traffic: 15, ai: 15, apiErrors: 20,
  agentDenied: 50, rateExceeded: 50, keyCapacity: 50, invalidKey: 50, aiRegistration: 40,
};

function budget({ limit, windowMs, maxKeys = 1000, key }: RateLimit, start: number) {
  integer("limit", limit);
  integer("windowMs", windowMs);
  integer("maxKeys", maxKeys, 1, 100_000);
  if (typeof key !== "function") throw new TypeError("Expected a rate limit key function");
  const counts = new Map<string, number>();
  let since = start;
  let exceeded = 0;
  function expire(at: number) {
    const elapsed = Math.floor((at - since) / windowMs);
    if (elapsed > 0) {
      counts.clear();
      since += elapsed * windowMs;
    }
  }
  function take(request: RequestLike, label: string | undefined, at: number) {
    expire(at);
    let id: string | undefined;
    try {
      id = key(request, label);
    } catch {
      // Invalid key providers consume no storage and cannot bypass an enforced limit.
    }
    let reason: RiskReason;
    if (typeof id !== "string" || !id.length || id.length > 128) reason = "invalidKey";
    else {
      const current = counts.get(id);
      if (current === undefined && counts.size >= maxKeys) reason = "keyCapacity";
      else if (current !== undefined && current >= limit) reason = "rateExceeded";
      else {
        counts.set(id, (current ?? 0) + 1);
        return;
      }
    }
    exceeded++;
    return { reason, retryAfter: Math.max(1, Math.ceil((windowMs - (at - since)) / 1000)) };
  }
  return {
    take,
    read(at: number) {
      expire(at);
      return { keys: counts.size, exceeded, limit, maxKeys, windowMs };
    },
  };
}

function compileRules(entries: readonly AgentRule[]) {
  if (!Array.isArray(entries)) throw new TypeError("Expected agent rules");
  const rules = new Map<string, AgentRule["access"]>();
  for (const { action, agent, access, verifiedOnly = false } of entries) {
    if (!actions.includes(action) || action === "collect" ||
        (!agents.has(agent) && agent !== "*" && agent !== "unknown") ||
        (access !== "allow" && access !== "deny") || typeof verifiedOnly !== "boolean") {
      throw new TypeError("Invalid agent rule");
    }
    const key = [action, agent, verifiedOnly].join(":");
    if (rules.has(key)) throw new TypeError("Duplicate agent rule");
    rules.set(key, access);
  }
  return (action: SecurityAction, agent: string | undefined, verified: boolean) => {
    for (const name of [agent ?? "unknown", "*"]) {
      const prefix = action + ":" + name + ":";
      const match = (verified && rules.get(prefix + "true")) || rules.get(prefix + "false");
      if (match) return match;
    }
  };
}

export function createPolicy(config: PolicyOptions, start: number, limit: number) {
  const { mode = "monitor", rateLimits = {}, agentRules = [], verifyAgent } = config;
  if (mode !== "monitor" && mode !== "enforce") throw new TypeError("Expected monitor or enforce");
  if (verifyAgent !== undefined && typeof verifyAgent !== "function") throw new TypeError("Invalid verifyAgent");
  const rules = compileRules(agentRules);
  const budgets = new Map<SecurityAction, ReturnType<typeof budget>>();
  for (const [action, options] of Object.entries(rateLimits)) {
    if (!actions.includes(action as SecurityAction)) throw new TypeError("Invalid rate limit action");
    budgets.set(action as SecurityAction, budget(options, start));
  }
  const decisions = history<AccessDecision>(limit);
  let checked = 0, denied = 0, wouldDeny = 0;

  function identify(request: RequestLike, match: Classification) {
    if (verifyAgent) {
      try {
        const agent = verifyAgent(request);
        if (agent && agents.has(agent)) {
          return { visitor: "ai", agent, signal: "custom", identity: "verified" } as const;
        }
      } catch {
        // Verification failure never grants verified access.
      }
    }
    return { ...match, identity: match.visitor === "ai" ? "asserted" as const : "none" as const };
  }

  function decide(request: RequestLike, classification: Classification, action: SecurityAction,
    label: string | undefined, allowAIRegistration: boolean, at: number, active: Iterable<AlertRule> = []): AccessDecision {
    if (!actions.includes(action)) throw new TypeError("Unknown security action");
    const match = action === "collect"
      ? { ...classification, identity: "none" as const }
      : identify(request, classification);
    const verified = match.identity === "verified";
    const ai = match.visitor === "ai";
    const blockAI = action === "registration" && !allowAIRegistration;
    const legacy = !blockAI || classification.visitor !== "ai";
    const access = ai ? rules(action, match.agent, verified) : undefined;
    const blocked = budgets.get(action)?.take(request, label, at);
    // An unverified name can restrict access, but cannot lift the existing registration block.
    const agentAllows = access !== "deny" && (!blockAI || !ai || (access === "allow" && verified));
    const wouldAllow = !blocked && agentAllows;
    const allowed = mode === "enforce" ? wouldAllow : legacy;
    const reasons: RiskReason[] = [...active];
    if (blockAI && ai && (!agentAllows || (mode === "monitor" && !legacy))) reasons.push("aiRegistration");
    if (access === "deny") reasons.push("agentDenied");
    if (blocked) reasons.push(blocked.reason);
    const decision: AccessDecision = Object.freeze({
      ...match, action, timestamp: new Date(at).toISOString(), allowed, wouldAllow,
      status: allowed ? 200 : mode === "enforce" && blocked ? 429 : 403,
      retryAfter: blocked?.retryAfter ?? 0, reasons: Object.freeze(reasons),
      score: Math.min(100, reasons.reduce((sum, reason) => sum + weights[reason], 0)),
    });
    checked++;
    if (!allowed) denied++;
    if (!wouldAllow) wouldDeny++;
    decisions.add(decision);
    return decision;
  }

  function report(at: number) {
    return {
      mode, checked, denied, wouldDeny, decisions: decisions.read(),
      rateLimits: [...budgets].map(([action, b]) => ({ action, ...b.read(at) })),
    };
  }
  return { identify, decide, report };
}
