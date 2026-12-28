# Secrat roadmap

Checked tasks are implemented. Unchecked items are proposed release targets. See the [README](./README.md) for the current API.

Secrat 1.4.0 adds security policies and alerts to the SDK and [self-hosted dashboard](./service/README.md#security-and-alerts). The SDK still works locally without credentials.

## Two ways to run the monitoring service

- **Self-hosted (Docker Compose).** Operators run the monitoring API, dashboard and database on their own infrastructure. They create a local administrator and connect applications without a Secrat Cloud account or any calls to `secrat.cloud`.
- **Secrat Cloud (`secrat.cloud`, planned).** Users will register, create a project, issue an API key and configure their application's server. They will be able to view live activity and historical reports without operating a monitoring server.

Both use the same `secrat` npm package and event format. The existing in-process monitor remains usable on its own. Forwarding is opt-in: the application server sends events to one configured destination. Browser integrations continue to send page views to the application's own endpoint, **never** a project secret. An API key allows event submission only; people access the dashboard through authenticated accounts.

## 1.2.0 — Monitoring and AI traffic

- [x] **MON-01 — Define time windows.** Document UTC boundaries, week start, empty intervals, retention and maximum bucket count. Cover hour, day, week, month and year transitions with fixed timestamps.
- [x] **MON-02 — Aggregate events over time.** Add opt-in hourly, daily, weekly and monthly reports for traffic, login outcomes and registration decisions. Verify totals against the same input events with `historyLimit: 0` and after history wraps. Keep `report()` backward compatible.
- [x] **AI-01 — Break down AI activity by agent.** Group existing agent identifiers by provider and purpose (crawler, user-initiated or unknown) only where documented. Include unattributed AI events so the breakdown matches the AI total. Never store raw headers.
- [x] **DEMO-01 — Show live trends in the local demo.** Add a period selector, a traffic chart and an agent breakdown. Simulated events update the view without a reload. Show an empty state and the start of the available history.
- [x] **MON-03 — Count views by route.** Accept optional application-defined labels such as `/products/:id`. Cap label counts and group excess labels under `other`. Verify that actual IDs, query strings and fragments never enter reports.
- [x] **MON-04 — Measure API performance.** For Node and Fetch handlers, report request counts, status classes, error rates and p95/p99 latency per route label. Test normal, failed and aborted requests without double counting. Include an AI traffic breakdown to show request volume and processing time.
- [x] **MON-05 — Track application errors.** Add opt-in server and browser error counters grouped by approved error codes. Test that messages, stack traces, request bodies and credentials are excluded by default.
- [x] **MON-06 — Collect Web Vitals.** Provide an optional browser integration for LCP, INP and CLS. Verify cleanup on teardown and no collection during SSR. Keep browser observations separate from trusted server events.
- [x] **MON-07 — Report service availability.** Accept health results from host-defined checks. Show last check, downtime and recovery; distinguish missing observations from downtime. Document how an external observer can report an application outage.

## 1.3.0 — Central monitoring and domain projects

- [x] **API-01 — Define a versioned ingestion API.** Validate batches, reject unsupported versions and deduplicate event IDs within each project.
- [x] **API-02 — Issue project-scoped API keys.** Create, rotate and revoke write-only keys. Show each secret once and persist only a verifier. Derive the destination project from its key.
- [x] **API-03 — Add optional server-side forwarding.** Bound queues and retries, report dropped events and document serverless delivery limits. Never fall back to Cloud.
- [x] **API-04 — Add [Next.js, Angular and Vue examples](./examples/README.md).** Verify server and browser page views, login outcomes and registration decisions against the self-hosted service. Keep secrets out of client assets.
- [x] **SELF-02 — Bootstrap a local administrator.** Create a first account once, with no default credentials. Allow separate accounts to manage their own domain and environment projects.
- [x] **SELF-04 — Show per-project reports.** Display a 24-hour traffic chart, AI activity, authentication counts and recent events from PostgreSQL. Test isolation across projects and accounts.
- [x] **SELF-01 — Verify the Compose stack on a clean Docker host.** Check startup, service health, offline operation with cached images, and history after container recreation.
- [x] **SELF-03 — Exercise the documented backup and recovery steps.** Verify a backup restores project data on a fresh stack.

Run the [Docker recovery test](./service/README.md#test-installation-and-recovery) with `npm --prefix service run test:docker` or include the [browser checks](./examples/README.md#automated-check) with `npm --prefix examples test` after building the SDK and examples.

## 1.4.0 — Security events, policies and alerts

See the [security guide](./docs/security.md) and [notification examples](./examples/alerts/README.md). Run `npm test` and `node examples/alerts/demo.mjs` to verify local behavior. The [self-hosted dashboard](./service/README.md#security-and-alerts) uses the existing project owner permissions.

- [x] **SEC-01 — Detect unusual login failures.** Support configurable time windows, minimum sample size and failure thresholds. Test threshold crossing and recovery with a fake clock. Keep `unknown` outcomes separate from failures.
- [x] **SEC-02 — Detect traffic anomalies.** Compare traffic, AI activity and API errors with previous comparable windows. Show observed and baseline values. Suppress alerts when history is insufficient or the baseline is zero.
- [x] **SEC-03 — Explain risk decisions.** Return a bounded score with reason codes for enabled signals. Start new rules in monitor-only mode and record what would have happened. A score alone must not lock an account or change the existing registration default.
- [x] **SEC-04 — Add opt-in rate limits.** Allow separate budgets for collection, login, registration and application routes. Use bounded, expiring counters and host-provided keys. Test monitor-only mode, `429` responses with `Retry-After`, and recovery when the window expires.
- [x] **AI-02 — Distinguish asserted and verified identity.** Accept verification results only from a trusted server integration. Test that header matches and the existing `isAI` classification alone never produce a verified label.
- [x] **AI-03 — Configure agent access by action.** Support per-agent rules for public pages, API access, login and registration. Document precedence, unknown-agent behavior and monitor-only results. Preserve `allowAIRegistration` behavior when no new rules are configured.
- [x] **SEC-05 — Record administrative changes.** Log policy, role and settings changes with time, actor ID, action and outcome. Verify that secret values are omitted and browser submissions cannot generate audit records.
- [x] **SEC-06 — Monitor response headers.** Compare the application's own responses with configured security header requirements. Report missing or unexpected settings by route label without retaining full response headers.
- [x] **ALT-01 — Manage alert lifecycles.** Emit a single opening alert, suppress duplicates during a configurable cooldown and emit a recovery event. Test independent rules and verify delivery failures do not affect authentication.
- [x] **ALT-02 — Deliver alerts.** Add a callback and optional webhook with timeouts, bounded retries and delivery counters. Test against a local receiver and document the redacted payload.
- [x] **ALT-03 — Document notification integrations.** Provide tested examples for email, Slack, Discord and Telegram using the callback or webhook. Keep provider credentials in the host application.
- [x] **SELF-05 — Store and display security events and alerts.** Persist project-scoped decisions, audit entries, header checks, incidents and notification outcomes in PostgreSQL. Verify retries, overlapping incidents, upgrades, isolated reports, backup and restore, and desktop and mobile layouts.

## Planned — Storage, retention and export

- [ ] **DATA-01 — Define the storage adapter contract.** Cover writes, time-range queries, deletion, shutdown and failure reporting. Run shared contract tests against the default memory adapter. Document how adapters differ from best-effort `onEvent` delivery.
- [ ] **DATA-02 — Add optional SQLite storage.** Verify that data survives a restart and schema upgrades preserve existing events. Document setup for a single application instance.
- [ ] **DATA-03 — Add optional PostgreSQL storage.** Test concurrent writers and verify that two application instances read the same totals without duplicating retried events.
- [ ] **DATA-04 — Share counters through Redis.** Test atomic increments, expiry and consistent rate limits across two instances. Document behavior when Redis is unavailable.
- [ ] **DATA-05 — Enforce retention and deletion.** Support separate lifetimes for events and aggregates, automatic expiry and explicit deletion. Test cutoff boundaries and application isolation across supported stores.
- [ ] **DATA-06 — Export reports.** Add time-filtered JSON and CSV exports. Verify totals against reports and ensure spreadsheet applications treat untrusted text as data, not formulas.
- [ ] **DATA-07 — Integrate with observability tools.** Provide optional Prometheus and OpenTelemetry exporters. Test bounded metric labels and exclude account IDs, raw URLs and headers.

## 2.0.0 — Extended dashboard and hosted service

### Shared dashboard

- [ ] **UI-01 — Package the dashboard separately.** Prototype `secrat/dashboard` with Node and Fetch examples. Require host authorization for every admin route, including live updates and exports. Test denied access and confirm the core import loads no UI code.
- [ ] **UI-02 — Build Overview and Live Traffic.** Show time filters, trends and live events. Verify reconnects do not duplicate events and distinguish empty, stale and unavailable data.
- [ ] **UI-03 — Build AI Agents and Authentication.** Show agent purpose and verification status, login outcomes and registration decisions. Do not present an allowed registration as a created account.
- [ ] **UI-04 — Bring Security and Alerts to the shared dashboard.** Reuse the self-hosted view from SELF-05 and verify read-only users cannot change rules when team permissions are introduced.
- [ ] **UI-05 — Build Performance.** Display route latency, error rates, availability and Web Vitals for the selected period. Make missing measurements distinct from zero values.
- [ ] **UI-06 — Build Settings.** Let authorized administrators preview and apply policy, alert and retention changes. Require confirmation for destructive actions and record changes in the audit log.
- [ ] **UI-07 — Support multiple applications.** Scope reports, live events, settings and exports to authorized applications. Test isolation with two applications and users with different permissions.

### Secrat Cloud at `secrat.cloud`

- [ ] **CLOUD-01 — Add account and project onboarding.** Support registration, email verification, sign-in, recovery and project creation. Show the project owner how to issue a key, configure the server and confirm the timestamp of the first accepted event.
- [ ] **CLOUD-02 — Isolate customer data.** Authorize dashboard access through project membership, including live streams, reports, exports and key management. Test with two unrelated accounts and verify that removing membership ends access.
- [ ] **CLOUD-03 — Operate the hosted service.** Configure HTTPS for `secrat.cloud`, project quotas, service monitoring and database backups. Test recovery, quota notifications and project deletion. Publish data location and retention policies before accepting customer traffic.
- [ ] **CLOUD-04 — Verify the hosted onboarding flow.** From a new account, connect the Next.js example, see live events, restart the monitored app and confirm earlier reports remain visible. Revoke the key and confirm new submissions stop without disrupting the app.

## Definition of done

Check off a task only after its acceptance criteria above and the applicable checks below pass:

- Add regression tests and run `npm test`. For public APIs, verify TypeScript, ESM and CommonJS usage.
- Keep the core free of required runtime dependencies. New integrations must be opt-in.
- Keep telemetry first-party and cookie-free by default. Do not introduce fingerprinting. Test data minimization before storage, forwarding and export.
- Document configuration, defaults, failure behavior and any migration steps in English. State which data is process-local and what survives a restart.
- For UI changes, check desktop and mobile layouts, keyboard navigation and empty/error states. Refresh the demo screenshot when the displayed workflow changes.
