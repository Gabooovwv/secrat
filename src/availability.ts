export type HealthResult = "up" | "down";

export interface ServiceAvailability {
  service: string;
  status: HealthResult | "missing" | "stale";
  lastCheckAt: string | null;
  lastResult: HealthResult | null;
  downSince: string | null;
  lastRecoveryAt: string | null;
  downtimeMs: number;
}

interface HealthState {
  checkedAt: number | null;
  result: HealthResult | null;
  downSince: string | null;
  lastRecoveryAt: string | null;
  downtimeMs: number;
}

/** Each observation is valid for at most maxGapMs (two minutes by default). */
export function createAvailability(services: readonly string[], now: () => number, maxGapMs = 120_000) {
  if (!Number.isSafeInteger(maxGapMs) || maxGapMs <= 0) {
    throw new RangeError("healthMaxGapMs must be a positive integer");
  }
  if (!Array.isArray(services)) throw new TypeError("Expected a list of services");
  const states = new Map<string, HealthState>();
  for (const service of services) {
    if (typeof service !== "string" || !/^[a-zA-Z0-9_.-]{1,64}$/.test(service) || states.has(service)) {
      throw new TypeError("Expected unique service names of 1–64 letters, digits, dots, underscores or hyphens");
    }
    states.set(service, { checkedAt: null, result: null, downSince: null, lastRecoveryAt: null, downtimeMs: 0 });
  }

  // Only commit the elapsed interval at the next check. Reports just preview it.
  function interval(state: HealthState, at: number) {
    const elapsed = state.checkedAt === null ? 0 : Math.max(0, at - state.checkedAt);
    return {
      stale: elapsed > maxGapMs,
      downtimeMs: state.downtimeMs + (state.result === "down" ? Math.min(elapsed, maxGapMs) : 0),
    };
  }

  function recordHealth(service: string, result: HealthResult) {
    const state = states.get(service);
    if (!state) throw new RangeError("Unconfigured service");
    if (result !== "up" && result !== "down") throw new TypeError("Invalid health result");

    const at = Math.max(now(), state.checkedAt ?? -Infinity);
    const timestamp = new Date(at).toISOString();
    const { stale, downtimeMs } = interval(state, at);
    const continuing = state.result === "down" && !stale;
    if (continuing && result === "up") state.lastRecoveryAt = timestamp;
    state.downSince = result === "up" ? null : continuing ? state.downSince : timestamp;
    state.downtimeMs = downtimeMs;
    state.checkedAt = at;
    state.result = result;
  }

  function availabilityReport(): ServiceAvailability[] {
    const at = now();
    return Array.from(states, ([service, state]) => {
      const { stale, downtimeMs } = interval(state, at);
      return {
        service,
        status: stale ? "stale" : state.result ?? "missing",
        lastCheckAt: state.checkedAt === null ? null : new Date(state.checkedAt).toISOString(),
        lastResult: state.result,
        downSince: stale ? null : state.downSince,
        lastRecoveryAt: state.lastRecoveryAt,
        downtimeMs,
      };
    });
  }

  return { recordHealth, availabilityReport };
}
