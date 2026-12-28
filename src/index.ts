import { classify, header, type Classification, type RequestLike } from "./classify.js";
import { adapters } from "./http.js";
import { count, counters, createTrends, type Period } from "./trends.js";
import { createObservations, type ObservationOptions } from "./observations.js";
import { createPerformance } from "./performance.js";
import { createAvailability } from "./availability.js";
import { createForwarding } from "./forwarding.js";

export { classify, type Classification, type RequestLike, type Visitor, type AgentPurpose } from "./classify.js";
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

  let allowAIRegistration = false;
  function setAllowAIRegistration(value: boolean) {
    if (typeof value !== "boolean") throw new TypeError("Expected a boolean policy");
    allowAIRegistration = value;
  }
  setAllowAIRegistration(options.allowAIRegistration ?? false);

  const now = options.now ?? Date.now;
  const start = now();
  const startedAt = new Date(start).toISOString();
  const totals = counters();
  const { traffic, logins, registrations } = totals;
  const timeline = options.trends ? createTrends(start) : undefined;
  const { observations, recordError, countRoute, collectObservation } = createObservations(options);
  const { enqueue, flush, deliveryReport } = createForwarding(options);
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

  function identify(request: RequestLike): Classification {
    const match = classify(request);
    if (match.visitor !== "ai" && isAI?.(request) === true) {
      return { visitor: "ai", signal: "custom" };
    }
    return match;
  }

  function emit(match: Classification, action: Action) {
    const date = new Date(now());
    const event: SecratEvent = Object.freeze({ timestamp: date.toISOString(), ...match, ...action });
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

  function page(request: RequestLike, label?: string) {
    const match = identify(request);
    countRoute(label);
    emit(match, { type: "pageview", source: "server" });
  }

  function collectBrowser(request: RequestLike): number {
    if (request.method !== "POST") return 405;
    const site = header(request, "sec-fetch-site");
    if (site && site !== "same-origin") return 403;
    const view = header(request, "x-secrat-view");
    if (view !== "page" && view !== "webdriver") return collectObservation(request, view);
    let match = identify(request);
    if (view === "webdriver" && match.visitor !== "ai") {
      match = { visitor: "bot", signal: "webdriver" };
    }
    countRoute(header(request, "x-secrat-route"));
    emit(match, { type: "pageview", source: "browser" });
    return 204;
  }

  function recordLogin(request: RequestLike, result: LoginResult, accountId?: string) {
    if (result !== "success" && result !== "failure" && result !== "unknown") {
      throw new TypeError("Invalid login result");
    }
    const action: Action = { type: "login", result };
    if (typeof accountId === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(accountId)) {
      action.accountId = accountId;
    }
    emit(identify(request), action);
  }

  /** Records a policy decision before any account creation side effects. */
  function checkRegistration(request: RequestLike): boolean {
    const match = identify(request);
    const allowed = match.visitor !== "ai" || allowAIRegistration;
    emit(match, { type: "registration", result: allowed ? "allowed" : "blocked" });
    return allowed;
  }

  return {
    page, recordLogin, checkRegistration, setAllowAIRegistration, report, events,
    trends, observations, recordError, flush, deliveryReport,
    ...createPerformance(identify, options.apiLabels ?? []),
    ...createAvailability(options.services ?? [], now, options.healthMaxGapMs),
    ...adapters({ page, recordLogin, checkRegistration, collectBrowser }),
  };
}

export type Secrat = ReturnType<typeof createSecrat>;
