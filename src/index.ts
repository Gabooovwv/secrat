import { classify, header, type Classification, type RequestLike } from "./classify.js";
import { adapters } from "./http.js";

export { classify, type Classification, type RequestLike, type Visitor } from "./classify.js";
export type { Route } from "./http.js";

export type LoginResult = "success" | "failure" | "unknown";

type Action =
  | { type: "pageview"; source: "server" | "browser" }
  | { type: "login"; result: LoginResult; accountId?: string }
  | { type: "registration"; result: "allowed" | "blocked" };

export type SecratEvent = Readonly<Classification & { timestamp: string } & Action>;

export interface SecratOptions {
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

  const startedAt = new Date().toISOString();
  const traffic = { total: 0, ai: 0, human: 0, bot: 0, unknown: 0 };
  const logins = { total: 0, success: 0, failure: 0, unknown: 0 };
  const registrations = { total: 0, allowed: 0, blocked: 0 };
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

  function identify(request: RequestLike): Classification {
    const match = classify(request);
    if (match.visitor !== "ai" && isAI?.(request) === true) {
      return { visitor: "ai", signal: "custom" };
    }
    return match;
  }

  function emit(match: Classification, action: Action) {
    const event: SecratEvent = Object.freeze({ timestamp: new Date().toISOString(), ...match, ...action });
    switch (event.type) {
      case "pageview":
        traffic.total++;
        traffic[event.visitor]++;
        break;
      case "login":
        logins.total++;
        logins[event.result]++;
        break;
      case "registration":
        registrations.total++;
        registrations[event.result]++;
        break;
    }
    if (historyLimit > 0) {
      history[cursor] = event;
      cursor = (cursor + 1) % historyLimit;
    }
    // A failing analytics destination must not alter an authentication decision.
    if (onEvent) {
      try {
        Promise.resolve(onEvent(event)).catch(() => { deliveryErrors++; });
      } catch {
        deliveryErrors++;
      }
    }
  }

  function page(request: RequestLike) {
    emit(identify(request), { type: "pageview", source: "server" });
  }

  // This is the only action the public telemetry endpoint can trigger.
  function collectPage(request: RequestLike): number {
    if (request.method !== "POST") return 405;
    const site = header(request, "sec-fetch-site");
    if (site && site !== "same-origin") return 403;
    const view = header(request, "x-secrat-view");
    if (view !== "page" && view !== "webdriver") return 400;
    let match = identify(request);
    if (view === "webdriver" && match.visitor !== "ai") {
      match = { visitor: "bot", signal: "webdriver" };
    }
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
    ...adapters({ page, recordLogin, checkRegistration, collectPage }),
  };
}

export type Secrat = ReturnType<typeof createSecrat>;
