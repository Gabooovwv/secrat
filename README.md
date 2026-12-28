# Secrat

Secrat aggregates page views on your own server, logs login attempts, and checks the AI registration rule before an account is created. It ships with TypeScript types in ESM and CommonJS. There are no required runtime dependencies. The Angular and Vue entry points use the host application's own `@angular/core` or `vue` package.

**By default, registration is blocked for detected AI agents.** Classification is an estimate. An automated browser that hides its identifiers can look like a human. The package leaves normal authentication and abuse protection to the application.

## Try it

In the source directory, with Node.js 18 or later, run:

```sh
npm ci
npm test
npm start
```

Open the [local demo](http://127.0.0.1:4173). Choose an AI agent, try to register, turn on **AI registration**, and try again. Both decisions appear in the log. The demo measures real browser page views and simulates the other actions. It listens only on the local machine. The switch updates the demo server.

The project site is at [gabooovwv.github.io/secrat](https://gabooovwv.github.io/secrat/). It includes a screenshot of the running demo.

In the host application directory, install the package from npm.

```sh
npm install secrat
```

## 1. Server

Create one instance when the server starts. Use that same instance on every route. Keep the `secrat` import on the server, and use the `secrat/browser` module in the browser.

```ts
// lib/monitor.ts
import { createSecrat } from "secrat"

export const monitor = createSecrat({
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

`page` handles direct GET requests, including bots that do not run JavaScript. It skips HEAD, known prefetch, and RSC requests. Do not attach it to static file or API routes. If the server counts the initial load this way, use `trackInitial: false` in the browser.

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

If the proxy, routes, and serverless functions run in separate processes, forward events to a shared log. In-memory counters live separately in each instance.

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

Local history and counters are cleared on restart. For a durable log, connect `onEvent` to your own log collector. Event delivery does not wait for asynchronous storage and does not retry. If you need guaranteed delivery, queue events durably in the host application. Expose the totals and events only on a protected admin surface.

The browser sends an empty POST to a same-origin endpoint, marked with `x-secrat-view`. The package does not read form fields, send cookies, page paths, or referrer URLs, and does not log raw headers, IP addresses, passwords, or tokens. Configure your own web server access logs separately. For login data handling, see the [OWASP logging cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

The public collector accepts page views only. Counters can be inflated artificially, so set a rate limit on the endpoint. Login and registration results are recorded only by server-side code.

## Detection limits

`classify(request)` returns the `visitor`, `signal`, and optional `agent` fields without logging. The AI label applies to the agent that sent the request. A person who clicks a link from ChatGPT can still appear as human traffic in the browser.

The built-in rules look for known identifiers from [OpenAI](https://developers.openai.com/api/docs/bots), [Anthropic](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler), [Perplexity](https://docs.perplexity.ai/docs/resources/perplexity-crawlers), and [Google](https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers), among others. Known generic bots and browser-reported WebDriver go into a separate `bot` category. `human` means a signal that points to a browser. When information is incomplete, the result is `unknown`.

The `User-Agent` and `Signature-Agent` headers can be forged on their own. The package does not verify signatures. If your infrastructure has already [verified the agent](https://developers.openai.com/commerce/agent-access), you can mark additional requests as AI in the synchronous `createSecrat({ isAI: request => ... })` callback. Use only a trusted server-side source for this.
