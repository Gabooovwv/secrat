import { header, type RequestLike } from "./classify.js";

export interface ObservationOptions {
  /** Static page templates, never actual request URLs. The first 100 are tracked separately. */
  routeLabels?: readonly string[];
  /** Application-defined codes shared by server and browser error counters. */
  errorCodes?: readonly string[];
  /** Accept LCP, INP and CLS from the same-origin browser collector. */
  webVitals?: boolean;
}

export function createObservations({ routeLabels = [], errorCodes = [], webVitals = false }: ObservationOptions) {
  if (!Array.isArray(routeLabels) || !Array.isArray(errorCodes) || typeof webVitals !== "boolean") {
    throw new TypeError("Expected routeLabels and errorCodes arrays and a webVitals boolean");
  }
  const routes = new Map<string, number>();
  for (const label of routeLabels) {
    if (typeof label !== "string" || !/^[a-zA-Z0-9_:/.-]{1,100}$/.test(label) ||
        label.includes("//") || label === "other") {
      throw new TypeError("Invalid route label");
    }
    if (routes.size < 100) routes.set(label, 0);
  }
  if (routes.size) routes.set("other", 0);

  function countRoute(label?: string) {
    if (!routes.size) return;
    const key = label && routes.has(label) ? label : "other";
    routes.set(key, routes.get(key)! + 1);
  }

  const errors = new Map<string, { server: number; browser: number }>();
  for (const code of errorCodes) {
    if (typeof code !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/.test(code)) throw new TypeError("Invalid error code");
    errors.set(code, { server: 0, browser: 0 });
  }

  function recordError(code: string) {
    const row = errors.get(code);
    if (!row) return false;
    row.server++;
    return true;
  }

  const vitals = {
    LCP: { count: 0, mean: 0 },
    INP: { count: 0, mean: 0 },
    CLS: { count: 0, mean: 0 },
  };

  // These untrusted samples never become authentication events or server errors.
  function collectObservation(request: RequestLike, kind: string) {
    if (kind === "error") {
      const row = errors.get(header(request, "x-secrat-code"));
      if (!row) return 400;
      row.browser++;
      return 204;
    }
    if (kind !== "vital" || !webVitals) return 400;
    const name = header(request, "x-secrat-metric");
    const raw = header(request, "x-secrat-value");
    if (name !== "LCP" && name !== "INP" && name !== "CLS") return 400;
    const value = Number(raw);
    if (!raw.trim() || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) return 400;
    const row = vitals[name];
    row.count++;
    row.mean += (value - row.mean) / row.count;
    return 204;
  }

  function observations() {
    return {
      routes: Object.fromEntries(routes),
      errors: Object.fromEntries([...errors].map(([code, counts]) => [code, { ...counts }])),
      webVitals: { LCP: { ...vitals.LCP }, INP: { ...vitals.INP }, CLS: { ...vitals.CLS } },
    };
  }

  return { countRoute, recordError, collectObservation, observations };
}
