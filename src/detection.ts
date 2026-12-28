import { type AlertReading, type AlertRule, type createAlerts } from "./alerts.js";
import type { LoginResult } from "./index.js";
import { integer } from "./security-utils.js";

export interface LoginFailureRule {
  windowMs: number;
  minSamples: number;
  failureRate: number;
}

type Metric = Exclude<AlertRule, "loginFailures">;
export interface AnomalyRule {
  windowMs: number;
  baselineWindows?: number;
  multiplier?: number;
  minCount?: number;
  metrics?: readonly Metric[];
}

type Update = ReturnType<typeof createAlerts>["update"];

function loginDetector(config: LoginFailureRule, start: number, update: Update) {
  const { windowMs, minSamples, failureRate } = config;
  integer("login windowMs", windowMs);
  integer("minSamples", minSamples);
  if (!Number.isFinite(failureRate) || failureRate <= 0 || failureRate > 1) {
    throw new RangeError("failureRate must be in (0, 1]");
  }
  let since = start;
  let success = 0, failure = 0, unknown = 0;

  function read() {
    const samples = success + failure;
    return { since, success, failure, unknown, samples, failureRate: samples ? failure / samples : null };
  }

  function evaluate(at: number) {
    const samples = success + failure;
    const observed = samples ? failure / samples : 0;
    update({ rule: "loginFailures", observed, samples, baseline: null, threshold: failureRate },
      samples >= minSamples && observed >= failureRate, at);
  }

  function tick(at: number, result?: LoginResult) {
    const elapsed = Math.floor((at - since) / windowMs);
    if (elapsed > 0) {
      success = failure = unknown = 0;
      // Expire the old incident before the first sample in a new window.
      evaluate(since + windowMs);
      since += elapsed * windowMs;
    }
    if (result === "success") success++;
    if (result === "failure") failure++;
    if (result === "unknown") unknown++;
    if (result || failure) evaluate(at);
  }
  return { tick, read };
}

const empty = () => ({ traffic: 0, ai: 0, apiErrors: 0 });
const allMetrics: Metric[] = ["traffic", "ai", "apiErrors"];

function anomalyDetector(config: AnomalyRule, start: number, update: Update) {
  const { windowMs, baselineWindows = 3, multiplier = 2, minCount = 1, metrics = allMetrics } = config;
  integer("anomaly windowMs", windowMs);
  integer("baselineWindows", baselineWindows, 1, 24);
  integer("minCount", minCount);
  if (!Number.isFinite(multiplier) || multiplier <= 1 || multiplier > 1_000_000) {
    throw new RangeError("Invalid anomaly multiplier");
  }
  if (!Array.isArray(metrics) || !metrics.length || metrics.some(m => !allMetrics.includes(m))) {
    throw new TypeError("Invalid anomaly metrics");
  }
  const enabled = [...new Set<Metric>(metrics)];
  const previous: ReturnType<typeof empty>[] = [];
  let current = empty();
  let since = start;
  let readings: AlertReading[] = [];

  // Compare whole, equally long windows. No partial interval is used as a baseline.
  function close() {
    since += windowMs;
    readings = enabled.map(rule => {
      const observed = current[rule];
      const samples = previous.length;
      const baseline = samples < baselineWindows ? null :
        previous.reduce((total, bucket) => total + bucket[rule], 0) / samples;
      const threshold = baseline ? Math.max(minCount, baseline * multiplier) : null;
      const reading = { rule, observed, baseline, threshold, samples };
      update(reading, threshold !== null && observed >= threshold, since);
      return reading;
    });
    previous.push(current);
    if (previous.length > baselineWindows) previous.shift();
    current = empty();
  }

  function tick(at: number) {
    const elapsed = Math.floor((at - since) / windowMs);
    // After this many idle windows both current and history contain only zeroes.
    const steps = Math.min(elapsed, baselineWindows + 2);
    for (let i = 0; i < steps; i++) close();
    if (elapsed > steps) since += (elapsed - steps) * windowMs;
  }

  return {
    tick,
    page(ai: boolean) {
      current.traffic++;
      if (ai) current.ai++;
    },
    apiError() { current.apiErrors++; },
    read: () => ({ since, current: { ...current }, completed: readings.map(r => ({ ...r })) }),
  };
}

export function createDetection(config: { loginFailures?: LoginFailureRule; anomalies?: AnomalyRule },
  start: number, update: Update) {
  const login = config.loginFailures && loginDetector(config.loginFailures, start, update);
  const anomalies = config.anomalies && anomalyDetector(config.anomalies, start, update);
  function tick(at: number, result?: LoginResult) {
    login?.tick(at, result);
    anomalies?.tick(at);
  }
  return {
    tick,
    page: anomalies?.page,
    apiError: anomalies?.apiError,
    read: () => ({ loginFailures: login?.read() ?? null, anomalies: anomalies?.read() ?? null }),
  };
}
