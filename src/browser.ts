export interface TrackingOptions {
  /** Same-origin collection URL, defaults to /api/secrat. */
  endpoint?: string;
  /** Disable if the server already counts the initial HTML request. */
  trackInitial?: boolean;
  /** Enable when the router stores the route in the fragment. */
  hashRouting?: boolean;
  /** Optional notification for dropped pageviews. */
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

  async function send() {
    try {
      const response = await window.fetch(url.href, {
        method: "POST",
        headers: { "x-secrat-view": window.navigator.webdriver ? "webdriver" : "page" },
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
    options.onError?.();
  }

  function navigate() {
    if (!active || route() === last) return;
    last = route();
    void send();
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

  const restorePush = watch("pushState");
  const restoreReplace = watch("replaceState");
  window.addEventListener("popstate", navigate);
  if (options.hashRouting) window.addEventListener("hashchange", navigate);
  // A synchronous mount/unmount cycle (e.g. React Strict Mode) should send nothing.
  if (options.trackInitial !== false) queueMicrotask(() => { if (active) void send(); });

  return () => {
    if (!active) return;
    active = false;
    window.removeEventListener("popstate", navigate);
    window.removeEventListener("hashchange", navigate);
    restoreReplace();
    restorePush();
  };
}
