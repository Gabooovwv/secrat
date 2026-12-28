# Secrat integration examples

Three small apps demonstrate the same flow with [Next.js](./next), [Angular](./angular) and [Vue](./vue). They run on loopback. A direct HTML visit produces a server event, and each client-side navigation produces a browser event. Only the server sends data to the monitoring service.

For a server-only example with a simulated incident, recovery and notification callbacks, see [Security alerts](./alerts/README.md).

## Install from this checkout

Use Node.js 22.12 or later and npm 10 or later. Run these commands from the **repository root**.

```sh
npm ci
npm run build
npm ci --prefix examples
npm --prefix examples run build
```

The example workspaces install a packaged copy of the local SDK using `file:` and `install-links=true`. The examples work without downloading Secrat from npm. After editing the SDK, repeat the build, example install and example build to refresh that copy.

## Connect a project

Start the [self-hosted service](../service/README.md). Create a separate test project for each app. For each project, select **Create API key** and save the two displayed values in the corresponding file below. Leave both unset for local-only operation. Restart the app after changing its environment.

| Framework | Server configuration | Start from the repository root | Open |
| --- | --- | --- | --- |
| Next.js 16 | `examples/next/.env.local` | `npm --prefix examples run next` | [Port 3000](http://127.0.0.1:3000) |
| Angular 20 | `examples/angular/.env.local` | `npm --prefix examples run angular` | [Port 4200](http://127.0.0.1:4200) |
| Vue 3 | `examples/vue/.env.local` | `npm --prefix examples run vue` | [Port 5173](http://127.0.0.1:5173) |

```dotenv
SECRAT_ENDPOINT=http://127.0.0.1:4180
SECRAT_API_KEY=replace_with_your_project_write_key
```

Do not put the key in browser code, public environment variables or version control. The demo buttons simulate authentication with fixed scenarios. They never accept passwords, create accounts or grant access. In a real app replace the simulation with server-side authentication and use the incoming request for the registration check. Never trust a client-selected scenario in production.

## Check the report

1. Open the home page once. Choose **Successful login** and **Failed login**. Expect one success and one failure.
2. In a regular browser, choose **Try registration** and **Try as GPTBot**. Expect an allowed decision (204) and a blocked decision (403). The second button uses a synthetic request on the example server.
3. Follow **Test navigation** and **Back to scenarios**. The report should show three page views in total, one server and two browser events. Wait for the next dashboard refresh.
4. To test the actual request headers independently, send a request to the app port. This adds one more blocked decision.

```sh
curl -i -X POST -A GPTBot http://127.0.0.1:3000/api/register
```

Next.js uses the [proxy](./next/proxy.js), [browser tracker](./next/app/tracker.js) and [route handlers](./next/app/api). The proxy uses `waitUntil` and the handlers use `after` to flush queued events. [Angular](./angular/main.ts) uses `provideSecratTracking` with Angular Router. [Vue](./vue/main.js) uses `secratPlugin` with Vue Router. Both use a [shared Node server](./shared/server.mjs) with the SDK's middleware. All three disable the initial browser event with `trackInitial: false`.

## Automated check

After building, start Docker and run `npm --prefix examples test`. This requires Docker Compose v2 with `--wait` and a locally installed Google Chrome, or a Chromium executable specified via `CHROME_PATH`. The test uses an isolated browser, test credentials and temporary Compose projects. No manual configuration or existing dashboard is required.

The test exercises the three apps on temporary ports, checks navigation and authentication counts in separate project reports, checks browser requests and loaded assets for the project key, and runs the [Docker recovery test](../service/README.md#test-installation-and-recovery). It also opens the central security dashboard with test data, checks desktop and mobile layouts, keyboard navigation, filtering, project switches, connection recovery and logout. It removes its temporary containers, volumes and image tag on completion.
