import type { Classification, RequestLike } from "./classify.js";
import { rejection, rejectNode, inspectNode, type Guard, type NodeResponse } from "./http.js";

const sampleLimit = 1000;

function counters() {
  return {
    requests: 0, processingMs: 0,
    ai: { requests: 0, processingMs: 0 },
    statusClasses: { "1xx": 0, "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, unknown: 0, thrown: 0, aborted: 0 },
    latencies: [] as number[],
  };
}

function statusClass(status: number) {
  if (!Number.isInteger(status) || status < 100 || status >= 600) return "unknown";
  if (status < 200) return "1xx";
  if (status < 300) return "2xx";
  if (status < 400) return "3xx";
  if (status < 500) return "4xx";
  return "5xx";
}

function start(stats: ReturnType<typeof counters>, ai: boolean, guard?: Guard) {
  const started = performance.now();
  let recorded = false;
  return (outcome: keyof typeof stats.statusClasses) => {
    if (recorded) return;
    recorded = true;
    const ms = performance.now() - started;
    stats.latencies[stats.requests % sampleLimit] = ms;
    stats.requests++;
    stats.processingMs += ms;
    stats.statusClasses[outcome]++;
    if (outcome !== "1xx" && outcome !== "2xx" && outcome !== "3xx") guard?.apiError();
    if (ai) {
      stats.ai.requests++;
      stats.ai.processingMs += ms;
    }
  };
}

export function createPerformance(identify: (request: RequestLike) => Classification, labels: readonly string[], guard?: Guard) {
  if (!Array.isArray(labels)) throw new TypeError("apiLabels must be an array");
  if (labels.length > 100) throw new RangeError("Expected at most 100 API labels");
  const routes = new Map<string, ReturnType<typeof counters>>();
  for (const label of labels) {
    if (typeof label !== "string" || !/^[a-zA-Z0-9_:/.-]{1,100}$/.test(label) || label.includes("//")) {
      throw new TypeError("Expected a static API label");
    }
    routes.set(label, counters());
  }

  function lookup(label: string) {
    const stats = routes.get(label);
    if (!stats) throw new TypeError("Unlisted API label");
    return stats;
  }

  /** Measures until the Fetch handler settles or its request is aborted, not body streaming. */
  function measure<R extends Request, A extends unknown[]>(
    label: string,
    handler: (request: R, ...args: A) => Response | Promise<Response>,
  ) {
    const stats = lookup(label);
    return async (request: R, ...args: A): Promise<Response> => {
      const decision = guard?.checkAccess(request, "api", label);
      if (decision && !decision.allowed) return rejection(decision);
      const record = start(stats, (decision ?? identify(request)).visitor === "ai", guard);
      const { signal } = request;
      const abort = () => record("aborted");
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
      try {
        const response = await handler(request, ...args);
        record(statusClass(response.status));
        if (!signal.aborted) guard?.inspect(label, name => response.headers.get(name));
        return response;
      } catch (error) {
        record("thrown");
        throw error;
      } finally {
        signal.removeEventListener("abort", abort);
      }
    };
  }

  function measureMiddleware(label: string) {
    const stats = lookup(label);
    return (request: RequestLike, response: NodeResponse, next: () => void): void => {
      const decision = guard?.checkAccess(request, "api", label);
      if (decision && !decision.allowed) return rejectNode(response, decision);
      inspectNode(guard, label, response);
      const record = start(stats, (decision ?? identify(request)).visitor === "ai", guard);
      response.once("finish", () => record(statusClass(response.statusCode)));
      response.once("close", () => record("aborted"));
      try {
        next();
      } catch (error) {
        record("thrown");
        throw error;
      }
    };
  }

  /** Lifetime counters with nearest-rank percentiles over the most recent completions. */
  function performanceReport() {
    return Array.from(routes, ([label, { requests, processingMs, ai, statusClasses, latencies }]) => {
      const sorted = latencies.slice().sort((a, b) => a - b);
      const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
      const errors = requests - statusClasses["1xx"] - statusClasses["2xx"] - statusClasses["3xx"];
      return {
        label, requests, processingMs, ai: { ...ai }, statusClasses: { ...statusClasses },
        errors, errorRate: requests ? errors / requests : null,
        samples: sorted.length, p95Ms: percentile(0.95), p99Ms: percentile(0.99),
      };
    });
  }

  return { measure, measureMiddleware, performanceReport };
}
