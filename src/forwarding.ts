import type { SecratEvent, SecratOptions } from "./index.js";

const queueLimit = 500;
const batchLimit = 50;
const batchDelayMs = 250;
const timeoutMs = 2_000;
const backoffMs = [100, 200];
const retryable = [408, 429, 500, 502, 503, 504];

function destination(endpoint: string | undefined, apiKey: string | undefined, path: string) {
  if (endpoint === undefined && apiKey === undefined) return;
  if (typeof window !== "undefined" || typeof document !== "undefined") {
    throw new TypeError("Secrat forwarding is server-only");
  }
  if (typeof apiKey !== "string" || !/^[!-~]+$/.test(apiKey)) {
    throw new TypeError("Forwarding requires an apiKey without whitespace or control characters");
  }
  // Check the raw authority too: URL normalizes dot segments and empty credentials.
  const invalid = new TypeError("Expected an HTTPS endpoint origin (HTTP only for loopback)");
  if (typeof endpoint !== "string" || !/^https?:\/\/[^/@\\?#\s]+\/?$/i.test(endpoint)) throw invalid;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw invalid; // URL errors can contain the input.
  }
  const loopback = url.hostname === "localhost" || url.hostname === "[::1]" ||
    /^127(?:\.\d+){3}$/.test(url.hostname);
  if (url.protocol !== "https:" && !loopback) throw invalid;
  return { url: `${url.origin}${path}`, apiKey };
}

export function eventId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else {
    // Node 18 may lack global Web Crypto. These IDs are only for deduplication, never secrets.
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Explicit allowlist: account IDs and future local event fields must stay local.
function wireEvent(event: SecratEvent) {
  const { timestamp, visitor, signal, agent, type } = event;
  const common = { id: eventId(), timestamp, visitor, signal, agent, type };
  return type === "pageview" ? { ...common, source: event.source } : { ...common, result: event.result };
}

async function post(url: string, apiKey: string, body: string) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Also settle when a Fetch implementation ignores the abort signal.
    const timeout = new Promise<null>(resolve => {
      timer = setTimeout(() => {
        resolve(null);
        controller.abort();
      }, timeoutMs);
    });
    const response = await Promise.race([timeout, fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body, credentials: "omit", redirect: "manual", signal: controller.signal,
    })]);
    void response?.body?.cancel().catch(() => {});
    return response?.status ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function createForwarding({ endpoint, apiKey }: SecratOptions) {
  return createQueue(endpoint, apiKey, "/v1/events", wireEvent);
}

export function createQueue<T>(endpoint: string | undefined, apiKey: string | undefined,
  path: "/v1/events" | "/v1/security", serialize: (event: T) => object) {
  const target = destination(endpoint, apiKey, path);
  const queue: object[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<number> | undefined;
  let sent = 0, dropped = 0, errors = 0, retries = 0;

  /** Event counts include pending requests in queued. Errors and retries count attempts. */
  function deliveryReport() {
    return { enabled: !!target, queued: queue.length, sent, dropped, errors, retries };
  }

  async function deliver(body: string) {
    if (!target) return false;
    for (let attempt = 0; ; attempt++) {
      const status = await post(target.url, target.apiKey, body);
      if (status !== null && status >= 200 && status < 300) return true;
      errors++;
      const delay = backoffMs[attempt];
      if (delay === undefined || (status !== null && !retryable.includes(status))) return false;
      await new Promise(resolve => setTimeout(resolve, delay));
      retries++;
    }
  }

  function schedule() {
    if (active || !queue.length) return;
    try {
      if (queue.length >= batchLimit) void startBatch();
      else if (timer === undefined) timer = setTimeout(startBatch, batchDelayMs);
    } catch {
      // Some edge runtimes prohibit timers outside a live request.
      errors++;
      dropped += queue.length;
      queue.length = 0;
    }
  }

  function startBatch(): Promise<number> {
    if (active) return active;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const size = Math.min(queue.length, batchLimit);
    // Keep the batch in the bounded FIFO through all attempts. Never fetch on the auth stack.
    active = Promise.resolve().then(async () => {
      let delivered = false;
      try {
        delivered = await deliver(JSON.stringify({ events: queue.slice(0, size) }));
      } catch {
        errors++;
      }
      if (delivered) sent += size;
      else dropped += size;
      queue.splice(0, size);
      active = undefined;
      schedule();
      return size;
    });
    return active;
  }

  function enqueue(event: T) {
    if (!target) return;
    if (queue.length >= queueLimit) {
      dropped++;
      return;
    }
    try {
      queue.push(serialize(event));
    } catch {
      errors++;
      dropped++;
      return;
    }
    schedule();
  }

  /** Wait for events pending at invocation, even if the server keeps receiving traffic. */
  async function flush(): Promise<void> {
    let remaining = queue.length;
    while (remaining > 0 && queue.length) remaining -= await startBatch();
  }

  return { enqueue, flush, deliveryReport };
}
