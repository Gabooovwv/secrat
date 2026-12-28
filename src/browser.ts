type VitalName = "LCP" | "INP" | "CLS";
type VitalListener = (metric: { value: number }) => void;
type Observe = (listener: VitalListener) => void;

// web-vitals registers for the lifetime of a document. Share one registration
// per observer across framework remounts, removing the app listener on stop.
const subscriptions = new WeakMap<Observe, Set<VitalListener>>();
function subscribe(observe: Observe, listener: VitalListener) {
  const current = subscriptions.get(observe);
  if (current) {
    current.add(listener);
    return () => current.delete(listener);
  }
  const listeners = new Set([listener]);
  observe(metric => { for (const notify of listeners) notify(metric); });
  subscriptions.set(observe, listeners);
  return () => listeners.delete(listener);
}

export interface TrackingOptions {
  /** Same-origin collection URL, defaults to /api/secrat. */
  endpoint?: string;
  /** Disable if the server already counts the initial HTML request. */
  trackInitial?: boolean;
  /** Enable when the router stores the route in the fragment. */
  hashRouting?: boolean;
  /** Return a static route template, not the current URL. */
  routeLabel?: () => string | undefined;
  /** Static codes for uncaught errors and rejected promises. */
  browserErrors?: { error?: string; unhandledrejection?: string };
  /** Pass the three observer functions from the optional web-vitals library. */
  webVitals?: Record<`on${VitalName}`, Observe>;
  /** Optional notification for dropped measurements. */
  onError?: () => void;
}

/** Start once in the application root. The returned function stops tracking. */
export function startTracking(options: TrackingOptions = {}): () => void {
  if (typeof window === "undefined") return () => {};
  const { location, history } = window;
  const url = new URL(options.endpoint ?? "/api/secrat", location.origin);
  if (url.origin !== location.origin || url.username || url.password || !/^https?:$/.test(url.protocol)) {
    throw new TypeError("Secrat requires a same-origin HTTP(S) endpoint");
  }

  let active = true;
  const route = () => location.pathname + (options.hashRouting ? location.hash : "");
  let last = route();

  function dropped() {
    // A failing notification must not become another measured rejection.
    if (!active) return;
    try {
      Promise.resolve(options.onError?.()).catch(() => {});
    } catch {
      // Reporting is best effort.
    }
  }

  async function send(headers: Record<string, string>) {
    try {
      const response = await window.fetch(url.href, {
        method: "POST",
        headers,
        mode: "same-origin",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        keepalive: true,
      });
      if (response.ok) return;
    } catch {
      // Offline requests and unsuccessful responses share the same notification.
    }
    dropped();
  }

  function sendPage() {
    const headers: Record<string, string> = {
      "x-secrat-view": window.navigator.webdriver ? "webdriver" : "page",
    };
    try {
      const label = options.routeLabel?.();
      if (label && /^[a-zA-Z0-9_:/.-]{1,100}$/.test(label) && !label.includes("//")) {
        headers["x-secrat-route"] = label;
      }
    } catch {
      // Router metadata can be unavailable during navigation. Still count the view.
      dropped();
    }
    void send(headers);
  }

  function navigate() {
    if (!active || route() === last) return;
    last = route();
    sendPage();
  }

  function watch(method: "pushState" | "replaceState") {
    const original = history[method];
    const wrapped: History[typeof method] = function (this: History, ...args) {
      original.apply(this, args);
      navigate();
    };
    history[method] = wrapped;
    return () => {
      // A router may have installed its own wrapper after we started.
      if (history[method] === wrapped) history[method] = original;
    };
  }

  const cleanup: Array<() => void> = [];
  for (const type of ["error", "unhandledrejection"] as const) {
    const code = options.browserErrors?.[type];
    if (!code || !/^[A-Z][A-Z0-9_]{0,63}$/.test(code)) continue;
    const notify = () => { void send({ "x-secrat-view": "error", "x-secrat-code": code }); };
    window.addEventListener(type, notify);
    cleanup.push(() => window.removeEventListener(type, notify));
  }
  const restorePush = watch("pushState");
  const restoreReplace = watch("replaceState");
  window.addEventListener("popstate", navigate);
  if (options.hashRouting) window.addEventListener("hashchange", navigate);
  // A synchronous mount/unmount cycle (e.g. React Strict Mode) should send nothing.
  queueMicrotask(() => {
    if (!active) return;
    if (options.trackInitial !== false) sendPage();
    if (!options.webVitals) return;
    for (const name of ["LCP", "INP", "CLS"] as const) {
      const observe = options.webVitals[`on${name}`];
      try {
        cleanup.push(subscribe(observe, ({ value }) => {
          if (!active || !Number.isFinite(value) || value < 0) return;
          void send({ "x-secrat-view": "vital", "x-secrat-metric": name, "x-secrat-value": String(value) });
        }));
      } catch {
        dropped();
      }
    }
  });

  return () => {
    if (!active) return;
    active = false;
    window.removeEventListener("popstate", navigate);
    window.removeEventListener("hashchange", navigate);
    for (const remove of cleanup) remove();
    restoreReplace();
    restorePush();
  };
}
