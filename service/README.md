# Self-hosted Secrat

This is the central monitoring service, separate from the in-memory simulation at `npm start`. It serves the authenticated dashboard and a write-only ingestion API on port 4180. Installing the SDK alone does not start a server.

## Start locally

From the repository root with Docker Compose v2:

```sh
cp .env.example .env
# Fill in the values below before starting.
docker compose up -d --build
docker compose ps
```

- `POSTGRES_PASSWORD`: generate a database password, e.g. with `openssl rand -hex 32`. Do not expose the database port.
- `SECRAT_ADMIN_EMAIL` and `SECRAT_ADMIN_PASSWORD`: the first local account. Use a separate random password (12–256 characters). Creation runs only when the accounts table is empty. Changing these variables does **not** reset the password or create additional users. After setup you may remove both values and recreate the monitor container.
- `SECRAT_ORIGIN`: exact public origin, without a trailing slash. Default: `http://127.0.0.1:4180`. Open this exact address; `localhost` and `127.0.0.1` are different origins.
- `SECRAT_PORT`: optional loopback port on the Docker host. Defaults to 4180. If you also set `SECRAT_ORIGIN`, make sure its port matches the address used in the browser.
- `SECRAT_REGISTRATION`: leave `false` unless you intend to let anyone with access to this instance create an independent account. No email verification or password recovery is provided. Each account manages only its own projects.

Log in, create a project, enter a hostname (e.g. `example.com`) and environment, and generate a key. Put the displayed configuration on the server of the monitored application. Never commit `.env` files. Keep the key out of browser code, screenshots, URLs and logs. One key is active per project. Rotation invalidates the old key immediately; deploy the replacement to all producers. Revocation leaves stored events intact.

For each domain/environment use a separate project. Domains are labels, not verified ownership or automatic host filters. If one application serves several domains, select a preconfigured monitor for each trusted tenant on the server. Do not choose a key from untrusted request data. Secrat observes only the routes you instrument.

The dashboard shows the current UTC hour and the preceding 23 hours, AI counts and the most recent 50 events. The chart window is not a deletion policy. Events are retained in PostgreSQL until removed by the operator; plan disk space and retention accordingly. Times come from the sending server, so keep its clock synchronized.

## Connect Next.js, Angular or Vue

For an existing app, follow the [SDK guide](../README.md#connect-a-domain-to-the-dashboard-130). To try a working integration from this checkout, follow the [example setup](../examples/README.md). Each app demonstrates direct and client-side page views, successful and failed logins, and allowed and blocked registration decisions. Only the app server forwards events. A production app on another machine needs a reachable HTTPS endpoint.

## Security and alerts

Security reporting requires the 1.4.0 SDK and service. Back up your database, then rebuild the service from this checkout with `docker compose up -d --build`. Startup adds the `security_events` table and indexes to the existing PostgreSQL database. The old traffic endpoint stays available. Add the [security configuration](../docs/security.md#central-dashboard-and-postgresql) to the application server with its existing project endpoint and key. You can try it with the [simulated incident](../examples/alerts/README.md#try-the-dashboard).

Select **Security and alerts** next to **Traffic and access**. The project owner can review the following data.

- **Open alerts** shows up to 50 unresolved incidents, with an all-time count. **Recent changes** shows the last 50 openings and recoveries. A matching recovery resolves only the incident from that producer, even if the opening arrives later.
- **Access decisions** shows the last 50 checks with modes, risk scores and reasons. Blocked requests include both 403 and 429 results. Would block counts requests that monitor mode let through despite a rule.
- **Audit log** shows the last 50 changes from the application. Actor IDs are hidden unless the sender opts in. **Notification delivery** shows callback and webhook results. **Response headers** groups checks by route and header, with the 100 most affected pairs shown first.

Totals, delivery results and header checks cover the current UTC hour and the previous 23 hours. The dashboard reads persisted data. Configure policies, notification destinations and thresholds in the sending application. Each guarded request and each configured header check can add a record. Plan for storage growth and include `security_events` in your retention and backup procedures. There is no automatic expiration.

## Deployment and recovery

The Compose port is bound to IPv4 loopback. For remote senders, place an HTTPS reverse proxy on the host, set `SECRAT_ORIGIN=https://monitor.example.com`, preserve the original `Host` header and forward to `http://127.0.0.1:4180`. Allow application servers to reach `POST /v1/events` and, for security reporting, `POST /v1/security`. Restrict the dashboard and `/api/` to trusted users or a VPN. Rate-limit authentication and ingestion at the proxy. Do not log authorization headers, cookies or bodies. `/health` checks database connectivity. Sessions expire after 12 hours.

Before upgrading, back up the named volume's database and protect the backup as sensitive data:

```sh
docker compose exec -T db pg_dump -U secrat -d secrat -Fc > /secure/path/secrat.dump
```

Review schema changes before switching versions. The initial schema is created on startup; there is no destructive automatic migration. Rebuild with `docker compose up -d --build`, then check `/health` and a project. `docker compose down` preserves the data volume; `down -v` deletes it.

To restore on a **fresh, empty** stack, configure its `.env`, start only `db` and wait for its health check. Restore before starting the application:

```sh
docker compose up -d db
docker compose exec -T db pg_restore --exit-on-error --no-owner -U secrat -d secrat < /secure/path/secrat.dump
docker compose exec -T db psql -U secrat -d secrat -c 'DELETE FROM sessions'
docker compose up -d --build monitor
```

Verify project counts and rotate keys if a backup may have restored an earlier key state. The initial build requires access to container and npm registries. Running the built service requires only PostgreSQL and its clients; there is no dependency on `secrat.cloud`.

## Test installation and recovery

With Docker running, Node.js 22.12+ and Compose v2 supporting `up --wait`, run the following from the repository root.

```sh
npm ci
npm run build
npm --prefix service run test:docker
```

The test builds the service, creates a fresh project and volume, checks health, submits SDK events and takes a PostgreSQL custom-format backup in memory. It recreates the containers with the same volume on an internal network using only cached images. It then restores the backup into a second empty volume, clears the restored sessions, compares accounts, projects, traffic, security records and the alert report, and verifies a fresh login and delivery to both streams with the original project key.

The test generates temporary credentials, an independent project name and a free loopback port. It ignores the repository's `.env` and removes only its own containers, networks, volumes and test image tag. The [browser suite](../examples/README.md#automated-check) runs the same recovery test with events from all three examples.

## Ingestion contract

`POST /v1/events` with `Authorization: Bearer <project key>` and `Content-Type: application/json`. The only top-level field is `events` (1–50 objects, 32 KiB total body limit).

- Required: `id` (UUID v4), `timestamp` (UTC ISO with milliseconds since 1970, at most five minutes in the future), `visitor` (`human`, `ai`, `bot`, `unknown`), `signal` (`user-agent`, `signature-agent`, `webdriver`, `custom`, `none`) and `type`. Optional `agent` must be a known Secrat AI identifier and `visitor` must be `ai`.
- `pageview` requires `source` (`server` or `browser`); `login` requires `result` (`success`, `failure`, `unknown`); `registration` requires `result` (`allowed`, `blocked`). No other fields are accepted.
- `200` with `{ "accepted": n }` counts newly inserted rows. Duplicate `(project, id)` pairs are ignored, including during retries. Invalid batches are rejected as a whole. Errors include `400` invalid schema, `401` missing or revoked key, `404` unknown version, `413` oversized payload, `415` wrong media type and `503` storage unavailable.

### Security events

`POST /v1/security` uses the same authentication, batch envelope, size limits, timestamps, UUIDs, responses and retry semantics. The project key selects the project. Each event requires `id`, `timestamp`, `type` and the fields for its type below. The [validator](./security.mjs) rejects unknown fields and event types.

| Type | Fields |
| --- | --- |
| `decision` | `mode`, `action`, `visitor`, `identity`, optional `agent`, `status`, `wouldAllow`, `retryAfter`, `score`, `reasons` |
| `alert` | `incidentId` (UUID v4), `rule`, `state` (open or recovered), `observed`, `baseline`, `threshold`, `samples` |
| `delivery` | `incidentId`, `state`, `channel`, `sent`, `attempts` |
| `audit` | `action`, `outcome`, optional `actorId` |
| `header` | `label`, `name`, `result` |

Each stream deduplicates by project and event ID. A project can record each state once per incident ID and rule. Only authenticated project owners can read the `security` section of `GET /api/projects/{id}/report`. The ingest key provides write access only.

## Develop without Docker

Run `npm ci && npm run build` at the root and `npm ci --prefix service`. Configure `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` for a dedicated PostgreSQL 17 database and export the `SECRAT_*` service settings above. Start with `npm --prefix service start`. Run `npm --prefix service test` against a **test** database with permission to create temporary schemas. The integration suite creates and drops its own randomly named schema.
