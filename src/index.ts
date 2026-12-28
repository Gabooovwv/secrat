import { classify, header, type Classification, type RequestLike } from "./classify.js";
import { adapters } from "./http.js";
import { count, counters, createTrends, type Period } from "./trends.js";
import { createObservations, type ObservationOptions } from "./observations.js";
import { createPerformance } from "./performance.js";
import { createAvailability } from "./availability.js";
import { createSecurity, type SecurityOptions, type SecurityReport, type AuditChange } from "./security.js";
import { createPolicy, type SecurityAction } from "./policy.js";
import { createForwarding } from "./forwarding.js";

export { classify, type Classification, type RequestLike, type Visitor, type AgentPurpose } from "./classify.js";
export type { SecurityOptions, SecurityReport, AuditChange, AuditRecord } from "./security.js";
export type { AgentIdentity, SecurityAction, AccessDecision, AgentRule, RateLimit, RiskReason } from "./policy.js";
export type { LoginFailureRule, AnomalyRule } from "./detection.js";
export type { SecurityAlert, AlertOptions, AlertRule } from "./alerts.js";
export type { Route } from "./http.js";
export type { Period, AgentCounts } from "./trends.js";
export type { HealthResult, ServiceAvailability } from "./availability.js";

export type LoginResult = "success" | "failure" | "unknown";

type Action =
  | { type: "pageview"; source: "server" | "browser" }
  | { type: "login"; result: LoginResult; accountId?: string }
  | { type: "registration"; result: "allowed" | "blocked" };

export type SecratEvent = Readonly<Classification & { timestamp: string } & Action>;

export interface SecratOptions extends ObservationOptions {
  /** Optional, server-only policy evaluation, detection and alert delivery. */
  security?: SecurityOptions;
  /** Server-only HTTPS origin (HTTP allowed on loopback). Omit both settings for local-only use. */
  endpoint?: string | undefined;
  /** Server-only project write key. Required with endpoint; never include it in client code. */
  apiKey?: string | undefined;
  /** Maintain independent, bounded UTC calendar counters. */
  trends?: boolean;
  /** Clock returning Unix milliseconds. Defaults to Date.now. */
  now?: () => number;
  /** Static route names for API latency measurements. */
  apiLabels?: readonly string[];
  /** Services observed by the host application's health checks. */
  services?: readonly string[];
  /** Treat older health results as stale, by default after two minutes. */
  healthMaxGapMs?: number;
  /** Defaults to false. Only applies to requests classified as AI. */
  allowAIRegistration?: boolean;
  /** Number of recent events in memory. Zero disables history, but keeps counters. */
  historyLimit?: number;
  /** Extra positive AI signal from infrastructure you trust. */
  isAI?: (request: RequestLike) => boolean;
  /** Called once per event. Use a separate persistent sink in production. */
  onEvent?: (event: SecratEvent) => void | Promise<void>;
}

export function createSecrat(options: SecratOptions = {}) {
  const { historyLimit = 200, onEvent, isAI } = options;
  if (!Number.isSafeInteger(historyLimit) || historyLimit < 0) {
    throw new RangeError("historyLimit must be a non-negative integer");
  }

  const now = options.now ?? Date.now;
  const start = now();
  const security = options.security === undefined ? undefined :
    createSecurity(options.security, start, now, historyLimit, options.endpoint, options.apiKey);
  let allowAIRegistration = options.allowAIRegistration ?? false;
  if (typeof allowAIRegistration !== "boolean") throw new TypeError("Expected a boolean policy");
  function setAllowAIRegistration(value: boolean, actorId = "system") {
    if (typeof value !== "boolean") throw new TypeError("Expected a boolean policy");
    if (value !== allowAIRegistration) security?.policyChanged(actorId);
    allowAIRegistration = value;
  }
  const startedAt = new Date(start).toISOString();
  const totals = counters();
  const { traffic, logins, registrations } = totals;
  const timeline = options.trends ? createTrends(start) : undefined;
  const { observations, recordError, countRoute, collectObservation } = createObservations(options);
  const { enqueue, flush: flushEvents, deliveryReport } = createForwarding(options);
  const history: SecratEvent[] = [];
  let cursor = 0;
  let deliveryErrors = 0;

  function report() {
    return {
      startedAt, allowAIRegistration, deliveryErrors,
      traffic: { ...traffic },
      logins: { ...logins },
      registrations: { ...registrations },
    };
  }

  function events(): SecratEvent[] {
    return history.slice(cursor).concat(history.slice(0, cursor));
  }

  function trends(period: Period = "hour") {
    return timeline?.read(period, new Date(now())) ?? null;
  }

  function classifyRequest(request: RequestLike): Classification {
    const match = classify(request);
    if (match.visitor !== "ai" && isAI?.(request) === true) {
      return { visitor: "ai", signal: "custom" };
    }
    return match;
  }

  function identify(request: RequestLike): Classification {
    const match = classifyRequest(request);
    return security?.identify(request, match) ?? match;
  }

  function emit(match: Classification, action: Action) {
    const date = new Date(now());
    // Only the original classification fields belong in the v1 event stream.
    const { visitor, signal, agent } = match;
    const event: SecratEvent = Object.freeze({
      timestamp: date.toISOString(), visitor, signal, ...(agent ? { agent } : {}), ...action,
    });
    security?.observe(event, date.getTime());
    count(totals, event);
    timeline?.record(date, event);
    if (historyLimit > 0) {
      history[cursor] = event;
      cursor = (cursor + 1) % historyLimit;
    }
    enqueue(event);
    // A failing analytics destination must not alter an authentication decision.
    if (onEvent) {
      try {
        Promise.resolve(onEvent(event)).catch(() => { deliveryErrors++; });
      } catch {
        deliveryErrors++;
      }
    }
  }

  function recordPage(request: RequestLike, label?: string, match = identify(request)) {
    countRoute(label);
    emit(match, { type: "pageview", source: "server" });
  }

  function page(request: RequestLike, label?: string) {
    recordPage(request, label);
  }

  function collectBrowser(request: RequestLike): number {
    if (request.method !== "POST") return 405;
    const site = header(request, "sec-fetch-site");
    if (site && site !== "same-origin") return 403;
    const view = header(request, "x-secrat-view");
    if (view !== "page" && view !== "webdriver") return collectObservation(request, view);
    let match = classifyRequest(request);
    if (view === "webdriver" && match.visitor !== "ai") {
      match = { visitor: "bot", signal: "webdriver" };
    }
    countRoute(header(request, "x-secrat-route"));
    emit(match, { type: "pageview", source: "browser" });
    return 204;
  }

  function recordLogin(request: RequestLike, result: LoginResult, accountId?: string) {
    login(request, result, undefined, accountId);
  }

  function login(request: RequestLike, result: LoginResult, match?: Classification, accountId?: string) {
    if (result !== "success" && result !== "failure" && result !== "unknown") {
      throw new TypeError("Invalid login result");
    }
    const action: Action = { type: "login", result };
    if (typeof accountId === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(accountId)) {
      action.accountId = accountId;
    }
    emit(match ?? identify(request), action);
  }

  let defaultPolicy: ReturnType<typeof createPolicy> | undefined;
  /** Consume one access check. Registration checks also record the final decision. */
  function checkAccess(request: RequestLike, action: SecurityAction, label?: string) {
    const match: Classification = action === "collect" ? { visitor: "unknown", signal: "none" } : classifyRequest(request);
    const decision = security
      ? security.decide(request, match, action, label, allowAIRegistration)
      : (defaultPolicy ??= createPolicy({}, start, 0)).decide(request, match, action, label, allowAIRegistration, now());
    if (action === "registration") {
      emit(decision, { type: "registration", result: decision.allowed ? "allowed" : "blocked" });
    }
    return decision;
  }

  function checkRegistration(request: RequestLike): boolean {
    if (security) return checkAccess(request, "registration").allowed;
    const match = classifyRequest(request);
    const allowed = match.visitor !== "ai" || allowAIRegistration;
    emit(match, { type: "registration", result: allowed ? "allowed" : "blocked" });
    return allowed;
  }

  async function flush() {
    await Promise.all([flushEvents(), security?.flush()]);
  }

  const guard = security ? { checkAccess, inspect: security.inspect, apiError: security.apiError } : undefined;
  return {
    page, recordLogin, checkRegistration, setAllowAIRegistration, report, events,
    trends, observations, recordError, flush, deliveryReport, checkAccess,
    recordAudit: (change: AuditChange) => security?.recordAudit(change) ?? false,
    securityReport: (): SecurityReport | null => security?.report() ?? null,
    ...createPerformance(identify, options.apiLabels ?? [], guard),
    ...createAvailability(options.services ?? [], now, options.healthMaxGapMs),
    ...adapters({ page: recordPage, recordLogin: login, checkRegistration, collectBrowser }, guard),
  };
}

export type Secrat = ReturnType<typeof createSecrat>;
