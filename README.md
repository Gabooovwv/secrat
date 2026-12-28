# Secrat

Secrat aggregates page views on your own server, logs login attempts, and checks the AI registration rule before an account is created. It ships with TypeScript types in ESM and CommonJS. There are no required runtime dependencies. The Angular and Vue entry points use the host application's own `@angular/core` or `vue` package.

**By default, registration is blocked for detected AI agents.** Classification is an estimate. An automated browser that hides its identifiers can look like a human. The package leaves normal authentication and abuse protection to the application.

Use Secrat in-process or connect multiple applications to the [self-hosted dashboard](https://github.com/Gabooovwv/secrat/tree/main/service) with Docker Compose and PostgreSQL. The managed service at `secrat.cloud` is [planned](https://github.com/Gabooovwv/secrat/blob/main/ROADMAP.md), not required or contacted by default.

## Try it

In the source directory, with Node.js 18 or later, run:

```sh
npm ci
npm test
npm start
```

Open the [local demo](http://127.0.0.1:4173). Choose an AI agent, try to register, turn on **AI registration**, and try again. Both decisions appear in the log. The demo measures real browser page views and simulates the other actions. It listens only on the local machine. The switch updates the demo server.

For a populated chart, run `SECRAT_SAMPLE=1 npm start` on macOS or Linux. The demo replays 24 hourly samples before accepting live events. Change the period or select a bar with the mouse or arrow keys. Agent totals cover the whole displayed window, not just the selected bar. Without the flag the monitor starts empty.

The project site is at [gabooovwv.github.io/secrat](https://gabooovwv.github.io/secrat/). It includes a screenshot of the running demo.

In the host application directory, install the package from npm.

```sh
npm install secrat
```

## Connect a domain to the dashboard (1.3.0)

1. In a checkout of this repository, copy `.env.example` to `.env`. Set a random database password, an administrator email and a separate random administrator password (12–256 characters). Run `docker compose up -d --build`. See the [deployment guide](https://github.com/Gabooovwv/secrat/blob/main/service/README.md) for production HTTPS, backups and upgrades.
2. Log in at [http://127.0.0.1:4180](http://127.0.0.1:4180), create a project such as `example.com` / `production` and click **Create API key**. Save the two displayed variables on your **application server** (Next.js: `.env.local`, never `NEXT_PUBLIC_*`). Restart the application.
3. Add `endpoint` and `apiKey` to the existing `createSecrat` call as shown below. Keep the page, login and registration hooks on the routes you want to monitor. Visit the application and select the project in the dashboard. It refreshes every five seconds.

```dotenv
SECRAT_ENDPOINT=https://monitor.example.com
SECRAT_API_KEY=replace-with-the-project-write-key
```

`SECRAT_ENDPOINT` is the **monitoring server**, not the monitored website. For local development on the same host, use `http://127.0.0.1:4180`. The project is determined by its key, not a request header. Use a different key for each domain and environment. A key can submit events but cannot read reports. Omit both variables for local-only monitoring.

Try the [runnable Next.js, Angular and Vue examples](https://github.com/Gabooovwv/secrat/tree/main/examples) to check page views, login outcomes and registration decisions against your own dashboard. They use the SDK from the checkout and keep project keys on the server.

## 1. Server

Create one instance when the server starts. Use that same instance on every route. Keep the `secrat` import on the server, and use the `secrat/browser` module in the browser.

```ts
// lib/monitor.ts
import { createSecrat } from "secrat"

export const monitor = createSecrat({
  endpoint: process.env.SECRAT_ENDPOINT,
  apiKey: process.env.SECRAT_API_KEY,
  allowAIRegistration: process.env.ALLOW_AI_REGISTRATION === "true",
  historyLimit: 200,
  onEvent(event) {
    console.info(JSON.stringify(event))
  },
})
```

### Express / Node

`app` is your existing Express application. `login`, `register`, and `renderHtml` are your own route handlers. The registration check must run before every account-creation action.

```ts
import { monitor } from "./lib/monitor.js"

app.post("/api/secrat", monitor.middleware("collect"))
app.post("/api/login", monitor.middleware("login"), login)
app.post("/api/register", monitor.middleware("registration"), register)

// Only on routes that serve HTML pages.
app.get(["/", "/pricing", "/account"], monitor.middleware("page"), renderHtml)
```

`page` handles direct GET requests, including bots that do not run JavaScript. It skips HEAD, known prefetch and RSC requests, and browser fetches with a non-document destination. Do not attach it to static file or API routes. If the server counts the initial load this way, use `trackInitial: false` in the browser.

### Next.js App Router / Fetch API

Each `POST` export goes in its own file. `login` and `register` are your own functions that return a `Response`.

```ts
// app/api/secrat/route.ts
import { monitor } from "@/lib/monitor"
export const POST = monitor.collect
```

```ts
// app/api/login/route.ts
import { monitor } from "@/lib/monitor"
import { login } from "@/lib/auth"
export const POST = monitor.wrap("login", login)
```

```ts
// app/api/register/route.ts
import { monitor } from "@/lib/monitor"
import { register } from "@/lib/auth"
export const POST = monitor.wrap("registration", register)
```

You can also measure requests without JavaScript at the [Next.js proxy](https://nextjs.org/docs/app/api-reference/file-conventions/proxy) layer. The Next.js 16 example below applies to the listed HTML routes. Adjust the list to your own pages. If you already have a proxy, wrap the existing handler.

```ts
// proxy.ts
import { NextResponse } from "next/server"
import { monitor } from "@/lib/monitor"

export const proxy = monitor.wrap("page", () => NextResponse.next())
export const config = { matcher: ["/", "/pricing", "/account/:path*"] }
```

If the proxy, routes and serverless functions run in separate processes, configure the same project key on each instance. In-memory counters remain separate. See the [Next.js 16 example](https://github.com/Gabooovwv/secrat/tree/main/examples/next) for `waitUntil` in the proxy and `after(() => monitor.flush())` in a route handler. Use the same post-response pattern on login and registration routes when your host can suspend execution.

## 2. Browser

Start tracking once in the root component. The returned function stops tracking. The examples assume the server already counts the first HTML request. If you only use client-side measurement, call `startTracking()` with no options. Clients that skip JavaScript are then omitted.

### React and Next.js

Place the `<TrafficMonitor />` component once in the main layout.

```tsx
"use client"
import { useEffect } from "react"
import { startTracking } from "secrat/browser"

export function TrafficMonitor() {
  useEffect(() => startTracking({ trackInitial: false }), [])
  return null
}
```

### Angular

In an Angular 20 or later application, add the `provideSecratTracking` provider to the application config. With SSR it is a no-op on the server and starts when the browser boots.

```ts
// app.config.ts
import { ApplicationConfig } from "@angular/core"
import { provideRouter } from "@angular/router"
import { provideSecratTracking } from "secrat/angular"
import { routes } from "./app.routes"

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(routes),
    provideSecratTracking({ trackInitial: false }),
  ],
}
```

### Vue

In a Vue 3 application, install the plugin once. With Nuxt or other SSR, use the `useSecratTracking()` composable in the root component, because it starts after the browser mount.

```ts
// main.ts
import { createApp } from "vue"
import { secratPlugin } from "secrat/vue"
import App from "./App.vue"

createApp(App).use(secratPlugin({ trackInitial: false })).mount("#app")
```

```vue
<script setup lang="ts">
import { useSecratTracking } from "secrat/vue"

useSecratTracking({ trackInitial: false })
</script>
```

### Plain JavaScript

```js
import { startTracking } from "secrat/browser"

const stop = startTracking({
  endpoint: "/api/secrat",
  trackInitial: true,
  hashRouting: false,
  onError: () => console.warn("Failed to send the page view."),
})
// Call stop() to end tracking.
```

The client watches `pushState`, `replaceState`, and `popstate` route changes. Changing search parameters on the same route does not increment the counter. `hashRouting: true` also watches fragment changes. Starting tracking during server-side rendering has no effect.

## 3. Login and registration

The `login` adapter infers the result from the HTTP response. 2xx is success, 4xx is failure, and a redirect, 5xx, aborted connection, or thrown error is an unknown result. If the API returns 200 on error, uses multi-factor login, or redirects, call `recordLogin` at the final outcome. Log the same attempt in only one place.

```ts
// At the end of server-side authentication
if (user) {
  monitor.recordLogin(request, "success", user.internalId)
} else {
  monitor.recordLogin(request, "failure")
}
```

For the optional `accountId`, pass only an internal, non-secret identifier. The package accepts a 1–64 character string of English letters, digits, hyphens, and underscores. Any other format is omitted from the log.

If you have no route adapter, apply the rule in your own server-side code before writing to the database. Every `checkRegistration` call logs one decision.

```ts
if (!monitor.checkRegistration(request)) {
  return new Response(null, { status: 403 })
}
return register(request)
```

`monitor.setAllowAIRegistration(true)` allows detected AI agents to register on the current instance. `false` turns the block back on. Other categories and logins for existing accounts stay unchanged. After an allowed decision, still run every usual check. With multiple servers, refresh the rule on every instance from shared configuration. Only an authorized administrator should be able to reach the switch.

## 4. Reporting and data handling

```ts
const { traffic, logins, registrations, deliveryErrors } = monitor.report()
const recent = monitor.events()
const lastLogins = recent.filter(event => event.type === "login")
```

| Data | Meaning |
| --- | --- |
| `traffic` | Page view counts in total and in the `ai`, `human`, `bot`, and `unknown` categories. One visitor can produce more than one view. |
| `logins` | The total number of login attempts, plus counts for `success`, `failure`, and `unknown`. |
| `registrations` | Counts of `allowed` and `blocked` decisions. The application knows which accounts were actually created. |
| `events()` | By default, the last 200 events in chronological order. `historyLimit: 0` disables the in-memory log. |
| `onEvent` | Optional function for every event. `deliveryErrors` counts reported synchronous or asynchronous forwarding failures. |

Local history and counters are cleared on restart. `onEvent` is independent of dashboard delivery and is not retried. Expose reports only on a protected admin surface.

The optional server forwarder sends page views, login outcomes and registration decisions to `POST /v1/events`. It excludes account IDs, URLs, raw headers and secrets. Route counts, API timings, error codes, availability, Web Vitals and policy controls remain local. Your application's authentication does not wait for the dashboard.

`monitor.deliveryReport()` returns `enabled`, `queued`, `sent`, `dropped`, `errors` and `retries`. Each monitor buffers up to 500 events (including in-flight events), sending batches of up to 50 after 250 ms or when full. Each attempt has a two-second timeout. Network failures and HTTP 408, 429, 500, 502, 503 and 504 get up to two retries with the same IDs. New events beyond capacity and failed batches are dropped. No redirects or fallback destinations are used. `await monitor.flush()` waits for pending events to finish or be dropped; check the delivery report for failures. Use a durable queue in your application if process termination must not lose events.

The browser sends an empty POST to a same-origin endpoint, marked with `x-secrat-view`. It does not read form fields or send cookies, raw page paths or referrer URLs. Secrat does not log raw headers, IP addresses, passwords or tokens. Configure your own web server access logs separately. For login data handling, see the [OWASP logging cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

By default the public collector accepts only page views. You can also allow browser error codes and Web Vitals. Browser data can be inflated artificially, so rate-limit the endpoint. Only server-side code records authentication outcomes, server errors, API timings and health results.

## 5. Optional monitoring (1.2.0)

Add only the options you need to your existing server instance. No migration is required. These reports are process-local, reset on restart and do not change `report()` or the event schema. `onEvent` still forwards only page views, logins and registration decisions.

```ts
const monitor = createSecrat({
  trends: true,
  routeLabels: ["/", "/products/:id"],
  apiLabels: ["product"],
  errorCodes: ["PRODUCT_LOOKUP", "SCRIPT", "PROMISE"],
  webVitals: true,
  services: ["database"],
  healthMaxGapMs: 120_000,
})
```

### Trends and agents

`monitor.trends("hour")` returns `{ since, buckets, agents }` or `null` when disabled. Each bucket contains `start`, `traffic`, `logins` and `registrations`. The oldest bucket comes first. `since` is the later of process monitoring start and the window start. Empty buckets are zero-filled, including time before `since` when no measurements were available.

- `hour` (default): 24 buckets, starting on the hour.
- `day`: 30 buckets, starting at midnight.
- `week`: 12 buckets, starting Monday at midnight.
- `month`: 12 buckets, starting on the first day of the calendar month at midnight.

All boundaries are UTC, inclusive at the start and exclusive at the end. Each window includes the current partial bucket. Older buckets expire independently of `historyLimit`, even when it is zero. Tests can pass `now: () => epochMilliseconds`.

`agents` contains one row per detected AI identifier with `provider`, `agent`, `purpose`, `views`, `logins` and `registrations`. The purpose is an estimate (`crawler`, `user-initiated` or `unknown`). Unnamed custom AI matches appear as `Unattributed`. Sum `views` to compare with the window's AI page views, not the lifetime total.

### Page labels, errors and Web Vitals

Pass static templates using `monitor.page(request, "/products/:id")`, `monitor.middleware("page", "/products/:id")` or `monitor.wrap("page", render, "/products/:id")`. With `routeLabels` enabled, the first 100 distinct labels get their own counters. Missing, unlisted and excess labels go to `other`. Never use a real URL, user ID or a query string as a configured template.

Call `monitor.recordError("PRODUCT_LOOKUP")` in an application error handler. Unlisted codes return `false`. Use uppercase letters, digits and underscores, starting with a letter (64 characters maximum). Do not pass exceptions or messages.

For optional browser measurements, add these options to the **same** tracking call used for navigation. Install `web-vitals` in the host app only if using its observers. The example assumes the server counts the first view.

```ts
import { startTracking } from "secrat/browser"
import { onLCP, onINP, onCLS } from "web-vitals"

const stop = startTracking({
  trackInitial: false,
  routeLabel: () => /^\/products\/[^/]+$/.test(location.pathname) ? "/products/:id" : undefined,
  browserErrors: { error: "SCRIPT", unhandledrejection: "PROMISE" },
  webVitals: { onLCP, onINP, onCLS },
})
// Call stop() on teardown.
```

`monitor.observations()` returns `routes`, `errors` (separate `server` and `browser` counters per code) and `webVitals` (`count` and `mean` per metric). LCP and INP are in milliseconds; CLS is unitless. A zero count means no samples. Only the configured label, error code or metric name and value are sent, never exception details or performance entries. `stop()` detaches Secrat listeners; the underlying `web-vitals` observers live for the document lifetime. SSR does nothing.

### API performance

Use one adapter per endpoint with a static `apiLabels` entry (up to 100). Unknown labels throw at setup.

```ts
// Fetch / Next.js
export const GET = monitor.measure("product", getProduct)

// Express alternative
app.get("/api/products/:id", monitor.measureMiddleware("product"), getProductHandler)
```

`monitor.performanceReport()` returns lifetime request counts, `statusClasses`, `errors`, `errorRate` (a fraction), elapsed `processingMs` and the AI subset in `ai` per label. Errors include 4xx, 5xx, unknown responses, throws and aborts. Fetch timing ends at handler settlement or abort, not body streaming. Node records the first finish, close or synchronous throw. `p95Ms` and `p99Ms` use nearest rank over the latest 1,000 completions per label. The rate and percentiles are `null` until the first sample.

### Availability

Run checks in the host or an independent observer. After each check, call `monitor.recordHealth("database", healthy ? "up" : "down")` with a configured service name. Secrat does not schedule probes or contact services.

`monitor.availabilityReport()` shows `status`, `lastCheckAt`, `lastResult`, `downSince`, `lastRecoveryAt` and cumulative `downtimeMs`. A service starts `missing`. A check older than `healthMaxGapMs` (default two minutes) is `stale`: downtime stops accruing at the limit, and an unobserved gap is not a confirmed recovery. To detect an outage of the application itself, run the monitor in a separate process that checks the application's health endpoint and records the results there.

## 6. Security policies and alerts (1.4.0)

Install the SDK with `npm install secrat@1.4.0`. For central reporting, upgrade the [self-hosted service](https://github.com/Gabooovwv/secrat/blob/v1.4.0/service/README.md#security-and-alerts) first. Startup creates the additional PostgreSQL table and indexes. Existing 1.3.0 clients can keep sending traffic.

```ts
import { createSecrat } from "secrat"

const monitor = createSecrat({
  // Omit both settings for local monitoring.
  endpoint: process.env.SECRAT_ENDPOINT,
  apiKey: process.env.SECRAT_API_KEY,
  security: {
    mode: "monitor",
    loginFailures: { windowMs: 300_000, minSamples: 20, failureRate: 0.6 },
    anomalies: { windowMs: 60_000, baselineWindows: 3, multiplier: 2, minCount: 10 },
    agentRules: [{ agent: "GPTBot", action: "login", access: "deny" }],
    alerts: {
      onAlert: alert => { console.log(alert.state, alert.rule, alert.observed) },
    },
  },
})
```

With the default `monitor` mode, review `monitor.securityReport()` and compare `allowed` with `wouldAllow` before opting into `"enforce"`. The existing AI registration block remains in effect. Risk scores are informational. Use `checkAccess` for custom handlers or the existing HTTP adapters to check access automatically. Call `await monitor.flush()` during shutdown to drain pending alert and event deliveries.

When both credentials and `security` are configured, select **Security and alerts** in the project dashboard. PostgreSQL stores access decisions, alert transitions, delivery outcomes, audit entries and header checks. Set `security.forward: false` to keep security data local while forwarding traffic. Audit actor IDs are omitted by default. Rule evaluation, rate limits and detector windows run in each application process. See the [security guide](https://github.com/Gabooovwv/secrat/blob/v1.4.0/docs/security.md#central-dashboard-and-postgresql) for delivery guarantees and data handling.

Run `node examples/alerts/demo.mjs` after building to see a simulated incident and recovery. The [notification examples](https://github.com/Gabooovwv/secrat/tree/v1.4.0/examples/alerts) cover email, Slack, Discord and Telegram.

## Detection limits

`classify(request)` returns the `visitor`, `signal`, and optional `agent` fields without logging. The AI label applies to the agent that sent the request. A person who clicks a link from ChatGPT can still appear as human traffic in the browser.

The built-in rules look for known identifiers from [OpenAI](https://developers.openai.com/api/docs/bots), [Anthropic](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler), [Perplexity](https://docs.perplexity.ai/docs/resources/perplexity-crawlers), and [Google](https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers), among others. Known generic bots and browser-reported WebDriver go into a separate `bot` category. `human` means a signal that points to a browser. When information is incomplete, the result is `unknown`.

The `User-Agent` and `Signature-Agent` headers can be forged on their own. The package does not verify signatures. If your infrastructure has already [verified the agent](https://developers.openai.com/commerce/agent-access), you can mark additional requests as AI in the synchronous `createSecrat({ isAI: request => ... })` callback. Use only a trusted server-side source for this.
