# Security policies and alerts

This guide covers Secrat 1.4.0. Existing installations can keep their configuration. The server-side `security` option enables a separate process-local report. The SDK creates no account locks, starts no polling timers and sends no notifications by default.

## Start in monitor mode

```ts
import { createSecrat, type RequestLike } from "secrat"

// Populate these maps in trusted server middleware, before the Secrat adapter.
const subjects = new WeakMap<RequestLike, string>()
const verified = new WeakMap<RequestLike, string>()

const monitor = createSecrat({
  apiLabels: ["products"],
  security: {
    mode: "monitor",
    loginFailures: { windowMs: 300_000, minSamples: 20, failureRate: 0.6 },
    anomalies: { windowMs: 60_000, baselineWindows: 3, multiplier: 2, minCount: 10 },
    rateLimits: {
      login: { limit: 10, windowMs: 60_000, key: req => subjects.get(req) ?? "guest" },
      api: { limit: 120, windowMs: 60_000, key: req => subjects.get(req) ?? "guest" },
    },
    verifyAgent: req => verified.get(req),
    agentRules: [
      { action: "api", agent: "*", access: "deny" },
      { action: "api", agent: "GPTBot", verifiedOnly: true, access: "allow" },
    ],
    auditLimit: 100,
    headers: { products: { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": true } },
    alerts: {
      cooldownMs: 300_000,
      onAlert: alert => { console.log(alert.state, alert.rule, alert.observed) },
    },
  },
})
```

The example groups unrecognized clients into a shared guest budget. Choose a suitable server-issued key before enforcing limits. Never pass passwords, API keys, raw URLs, email addresses or untrusted forwarded headers as keys.

### Mount one adapter per action

| Action | Fetch handler | Node middleware |
| --- | --- | --- |
| `collect` | `monitor.collect` | `monitor.middleware("collect")` |
| `page` | `monitor.wrap("page", render, "home")` | `monitor.middleware("page", "home")` |
| `login` | `monitor.wrap("login", login)` | `monitor.middleware("login")` |
| `registration` | `monitor.wrap("registration", register)` | `monitor.middleware("registration")` |
| `api` | `monitor.measure("products", getProducts)` | `monitor.measureMiddleware("products")` |

The adapters check access before invoking the handler. Rejected logins and API calls never reach the application and do not count as failed authentication or measured application errors. Each registration check records exactly one allowed or blocked decision. Use the existing `apiLabels` configuration for measured APIs.

For a custom handler, call `monitor.checkAccess(request, action, label?)` once. This consumes one budget entry. Do not combine it with an adapter for the same action. It also logs the decision for `registration`, so omit `checkRegistration` in that case. Use `page` and `recordLogin` only to record observations after checking access manually. They do not enforce policy.

```ts
const decision = monitor.checkAccess(request, "login")
if (!decision.allowed) {
  return new Response(null, {
    status: decision.status,
    headers: decision.status === 429 ? { "Retry-After": String(decision.retryAfter) } : {},
  })
}
// Authenticate using your existing handler and call recordLogin once at the final outcome.
```

### Policy decisions and identity

- The default mode is `monitor`. The existing `allowAIRegistration` setting and classification decide actual registration access. Other actions proceed. Inspect `wouldAllow` to see the proposed outcome. Switch to `mode: "enforce"` explicitly after reviewing the data.
- `identity` is `none`, `asserted` or `verified`. Browser collection skips verification. Header hints and `isAI` produce at most an assertion. Only the synchronous server callback `verifyAgent` can return a verified canonical [agent name](../src/classify.ts). The host performs the actual verification. A known result takes precedence over header hints. An unknown result or thrown error falls back to normal classification.
- Rules apply to AI agents on `page`, `api`, `login` and `registration`. An exact name wins over `*`. Use `unknown` for custom AI without a name. Ordinary unclassified visitors have no agent rule. At equal specificity a verified-only rule wins for verified requests. Duplicate rules at equal specificity are rejected.
- An enforced denial returns 403. Only a verified AI with an explicit allow rule can override the existing default registration block. Without a matching rule, the registration setting still applies. An exceeded enforced budget takes precedence over agent rules and returns 429 with [Retry-After](https://www.rfc-editor.org/rfc/rfc6585#section-4) in whole seconds rounded up.
- Every decision includes `allowed`, `wouldAllow`, `status`, `retryAfter`, `score` and `reasons`. The score is informational. Active monitor-wide signals add 35 for login failures, 15 for traffic, 15 for AI traffic and 20 for API errors. An AI registration block adds 40. An agent denial and a budget problem each add 50. The sum is capped at 100. No score threshold changes access.

Each action has a separate fixed-window budget. Windows begin when the monitor starts. Keys are nonempty strings of up to 128 characters and expire together at the next window boundary. A key callback may use its second argument, the host's static route label, to partition an API budget. Each action admits up to `maxKeys` distinct keys per window (default 1,000, maximum 100,000). New keys beyond capacity and empty, oversized or failed key results count as over budget. Existing keys retain their counters. Reports include counts and never include the keys.

## Detection and recovery

Call `monitor.securityReport()` on a protected server surface. With security disabled it returns `null`. Events, guarded requests and report reads advance windows using the SDK clock. For timely recovery during quiet periods have the host read the report periodically. No observation is needed at an exact boundary. Timestamps on events and decisions are UTC ISO strings. Window `since` values use Unix milliseconds.

- `loginFailures` counts known outcomes in the current fixed window. An alert opens at or above both `minSamples` and `failureRate` (0–1, excluding zero). The denominator is success plus failure. Unknowns stay separate. A drop below threshold or window expiry clears the condition.
- `anomalies` compares the latest **completed** window with the arithmetic mean of the preceding `baselineWindows` complete windows (default 3, range 1–24). It counts page views, AI page views and measured API errors. Use `metrics` to select from `traffic`, `ai`, `apiErrors`. The threshold is the greater of `minCount` (default 1) and the baseline times `multiplier` (default 2, greater than 1). A missing or zero baseline suppresses detection. Empty full intervals count as zero. The report separates current counts from completed observations. Browser traffic can inflate traffic metrics.
- `alerts.active` lists firing rules. `alerts.open` holds the corresponding announced incidents. Each rule sends one opening, then one recovery when it clears. A new opening during `cooldownMs` (default 60,000, zero disables it) is suppressed until the rule is evaluated as firing again after cooldown. A suppressed incident produces no unmatched recovery. Independent rules have independent clocks.

## Alerts and delivery

Use `security.alerts.onAlert(alert, signal)`, `security.alerts.webhook`, or both. The callback and HTTP POST receive only the following aggregate fields.

```json
{
  "rule": "loginFailures",
  "state": "open",
  "timestamp": "2026-01-01T00:00:00.000Z",
  "observed": 0.8,
  "baseline": null,
  "threshold": 0.6,
  "samples": 20
}
```

The other state is `recovered`. For login alerts, samples count known outcomes and observed is the failure fraction (zero on expiry). For anomalies, samples count baseline windows and observed is the latest completed count. Payloads contain no request data, account IDs, actor IDs, route labels, project keys or raw headers.

The webhook must be a fixed server-configured HTTPS URL. HTTP is accepted only for localhost, 127.0.0.1 and [::1]. Embedded credentials, fragments and redirects are rejected. The SDK does not attach a project key. Use the callback for provider-specific authorization. See the [tested email, Slack, Discord and Telegram adapters](../examples/alerts/README.md).

Each channel has an independent FIFO queue of 100 notifications including the active one. It drops new arrivals at capacity. Attempts time out after `timeoutMs` (default 2,000, range 1–60,000). The callback receives an abort signal. Observe it when possible. Callback failures, timeouts, network errors and HTTP 408, 429, 500, 502, 503 and 504 are retried up to `retries` times (default 2, range 0–3) with delays of 100, 200 and 300 ms. Other non-2xx responses are final. Delivery failures do not change access decisions. A timeout can leave a notification already delivered, so handle duplicate attempts.

`await monitor.flush()` waits for pending event forwarding and alert deliveries. Inspect `alerts.delivery.callback` and `alerts.delivery.webhook` for `enabled`, `queued`, `sent`, `dropped`, `errors` and `retries`. Errors and retries count attempts. Other counters count notifications. Use a host shutdown hook or post-response hook before suspension. Avoid awaiting a flush from inside its own callback.

## Audit, headers and retention

Enable `auditLimit` from 1 to 1,000. The default is zero. Call `monitor.recordAudit({ actorId: "staff_7", action: "role", outcome: "success" })` from authorized server code. Valid actions are `role`, `settings` and `policy`. Outcomes are `success`, `failure` and `denied`. Use a nonsecret internal actor ID of 1–64 letters, digits, hyphens or underscores. Invalid or disabled records return false. Additional fields are discarded. A change via `monitor.setAllowAIRegistration(true, "staff_7")` records a successful policy change automatically, with actor `system` if omitted. An invalid actor on an audited change raises an error before applying the change.

Configure `headers` with up to 100 static route labels. A requirement of `true` checks presence. A string checks the exact value. Supported names include CSP and CSP Report Only, HSTS, X-Content-Type-Options, X-Frame-Options, Referrer-Policy, Permissions-Policy, the three Cross-Origin isolation headers, Cache-Control and X-XSS-Protection. See the [header allowlist](../src/security.ts). Only labeled application responses are checked. Node uses `getHeader` on finish and Fetch checks the returned response. Headers added later by a reverse proxy are outside this check. Reports retain checked, missing and unexpected counts per label and header name.

Each monitor keeps its own counters, decision history, audit records, queues and alert state in memory. Restarting it resets them. The recent decision and alert lists each use `historyLimit`, capped at 1,000. Zero disables these local histories while retaining counters, active alerts and forwarding. Audit has its own limit.

## Central dashboard and PostgreSQL

Use the 1.4.0 SDK with the matching [self-hosted service](../service/README.md#security-and-alerts). Add `endpoint` and `apiKey` alongside `security` in your server configuration. Use the same key as for traffic. To try the workflow with synthetic events, see the [dashboard demo](../examples/alerts/README.md#try-the-dashboard).

When configured, the SDK sends security records to `POST /v1/security`. Set `security.forward` to `false` to disable this stream independently of traffic, callbacks and webhooks. With no monitoring credentials both dashboard streams stay off.

- A decision includes action, mode, visitor category, AI identity status, optional agent, result, predicted access, retry delay, risk score and reasons. It excludes the rate limit key and request data.
- Alert openings and recoveries share a random incident ID. The SDK forwards these even without a notification provider. Delivery records add the channel, state, final outcome and attempt count. They omit the destination and error details.
- An enabled audit log sends action and outcome. Set `security.forwardActorIds: true` **only** if internal IDs may be stored in PostgreSQL and displayed to the project owner. Login account IDs stay local.
- A header check sends a static route label, header name and result. Use labels without personal data. Neither expected nor observed header values are sent.

Inspect `monitor.securityReport()?.forwarding` for `queued`, `sent`, `dropped`, `errors` and `retries`. It returns `null` when security forwarding is off. The queue holds 500 records, including the active batch. It uses the [same batching, timeouts and retries](../README.md#4-reporting-and-data-handling) as the independent traffic queue. Call `await monitor.flush()` during graceful shutdown. Records still in memory can be lost on a crash or queue overflow.

PostgreSQL retains accepted records across restarts. Multiple monitors have independent rate limits and detector windows. The dashboard lists unresolved incidents until it receives a matching recovery, even past the reporting window. If the sending monitor exits before reporting recovery or that event is lost, the incident remains unresolved. Check the last security event time when investigating an older alert. The dashboard does not re-run detection or send notifications.

![Security and alerts with an open incident, a recovery, access decisions and audit history](./security-dashboard.png)
