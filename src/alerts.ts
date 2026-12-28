import type { SecuritySink, DeliveryChannel } from "./security-forwarding.js";
import { history, integer } from "./security-utils.js";

export type AlertRule = "loginFailures" | "traffic" | "ai" | "apiErrors";

export interface AlertReading {
  readonly rule: AlertRule;
  readonly observed: number;
  readonly baseline: number | null;
  readonly threshold: number | null;
  readonly samples: number;
}

export interface SecurityAlert extends AlertReading {
  readonly state: "open" | "recovered";
  readonly timestamp: string;
}

export interface AlertOptions {
  cooldownMs?: number;
  onAlert?: (alert: SecurityAlert, signal: AbortSignal) => void | Promise<void>;
  webhook?: string;
  timeoutMs?: number;
  retries?: number;
}

type Sender = (alert: SecurityAlert, signal: AbortSignal) => Promise<"sent" | "retry" | "failed">;

function webhookSender(value: string): Sender {
  const invalid = new TypeError("Expected an HTTPS webhook URL or HTTP loopback");
  if (typeof value !== "string" || !/^https?:\/\/[^/@?#\\\s]+(?:[/?][^#\s\\]*)?$/i.test(value)) throw invalid;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid; // URL exceptions may contain credentials.
  }
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw invalid;
  return async (alert, signal) => {
    const response = await fetch(url.href, {
      method: "POST", redirect: "manual", credentials: "omit", signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(alert),
    });
    void response.body?.cancel().catch(() => {});
    if (response.ok) return "sent";
    return [408, 429, 500, 502, 503, 504].includes(response.status) ? "retry" : "failed";
  };
}

// A slow channel can't delay another channel or execute user code on the authentication stack.
function channel(name: DeliveryChannel, send: Sender | undefined, timeoutMs: number, retries: number, sink: SecuritySink) {
  const stats = { enabled: !!send, queued: 0, sent: 0, dropped: 0, errors: 0, retries: 0 };
  let tail = Promise.resolve();

  async function attempt(alert: SecurityAlert) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<"retry">(resolve => {
        timer = setTimeout(() => {
          resolve("retry");
          controller.abort();
        }, timeoutMs);
      });
      return await Promise.race([timeout, send!(alert, controller.signal)]);
    } catch {
      return "retry";
    } finally {
      clearTimeout(timer);
    }
  }

  async function deliver(alert: SecurityAlert) {
    let attempts = 0;
    try {
      for (let i = 0; i <= retries; i++) {
        if (i) {
          await new Promise(resolve => setTimeout(resolve, i * 100));
          stats.retries++;
        }
        attempts++;
        const result = await attempt(alert);
        if (result === "sent") {
          stats.sent++;
          sink?.delivery(alert, name, true, attempts);
          return;
        }
        stats.errors++;
        if (result === "failed") break;
      }
    } catch {
      stats.errors++;
    } finally {
      stats.queued--;
    }
    stats.dropped++;
    sink?.delivery(alert, name, false, attempts);
  }

  function enqueue(alert: SecurityAlert) {
    if (!send) return;
    if (stats.queued >= 100) {
      stats.dropped++;
      sink?.delivery(alert, name, false, 0);
      return;
    }
    stats.queued++;
    tail = tail.then(() => deliver(alert));
  }
  return { enqueue, flush: () => tail, report: () => ({ ...stats }) };
}

export function createAlerts(options: AlertOptions = {}, limit: number, sink: SecuritySink) {
  const { onAlert, webhook, cooldownMs = 60_000, timeoutMs = 2_000, retries = 2 } = options;
  integer("cooldownMs", cooldownMs, 0);
  integer("timeoutMs", timeoutMs, 1, 60_000);
  integer("retries", retries, 0, 3);
  if (onAlert !== undefined && typeof onAlert !== "function") throw new TypeError("Invalid onAlert");
  const callback = channel("callback", onAlert && (async (alert, signal) => {
    await onAlert(alert, signal);
    return "sent";
  }), timeoutMs, retries, sink);
  const http = channel("webhook", webhook === undefined ? undefined : webhookSender(webhook), timeoutMs, retries, sink);
  const recent = history<SecurityAlert>(limit);
  const opened = new Map<AlertRule, SecurityAlert>();
  const nextOpen = new Map<AlertRule, number>();
  const active = new Set<AlertRule>();
  let suppressed = 0;

  function update(reading: AlertReading, firing: boolean, at: number) {
    const { rule } = reading;
    const wasActive = active.has(rule);
    if (firing) {
      active.add(rule);
      if (opened.has(rule)) return;
      if (at < (nextOpen.get(rule) ?? -Infinity)) {
        if (!wasActive) suppressed++;
        return;
      }
    } else {
      active.delete(rule);
      if (!opened.has(rule)) return;
    }
    const alert: SecurityAlert = Object.freeze({
      ...reading, state: firing ? "open" : "recovered", timestamp: new Date(at).toISOString(),
    });
    sink?.transition(alert, opened.get(rule) ?? alert);
    if (firing) {
      opened.set(rule, alert);
      nextOpen.set(rule, at + cooldownMs);
    } else {
      opened.delete(rule);
    }
    recent.add(alert);
    callback.enqueue(alert);
    http.enqueue(alert);
  }

  async function flush() {
    await Promise.all([callback.flush(), http.flush()]);
  }

  return {
    update, flush, active,
    report: () => ({
      active: [...active], open: [...opened.values()], history: recent.read(), suppressed,
      delivery: { callback: callback.report(), webhook: http.report() },
    }),
  };
}
