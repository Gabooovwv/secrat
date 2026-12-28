# Alert integrations

After `npm ci` and `npm run build` at the repository root, run `node examples/alerts/demo.mjs`. The [demo](./demo.mjs) uses a simulated clock and local callbacks. It prints an opening alert, a monitor-only decision and a recovery. No provider account is needed.

## Try the dashboard

Start the [self-hosted service](../../service/README.md) from this checkout and create a disposable test project. Export its `SECRAT_ENDPOINT` and `SECRAT_API_KEY` in your server shell, then run `node examples/alerts/demo.mjs --dashboard`. This writes simulated failed logins, decisions, an opening, its recovery and callback delivery results to PostgreSQL. Open **Security and alerts → Recent changes** to see both transitions. The demo leaves no open alert. Without the flag it stays local even if both variables are set.

## Choose a callback

[notifications.mjs](./notifications.mjs) exports four server-side callback factories. Copy the file into your server project or import it directly in this checkout. Choose one callback per monitor. Keep credentials and destination addresses in the host's secret store. The browser never needs them.

```js
import { createSecrat } from "secrat"
import { slack } from "./notifications.mjs"

const monitor = createSecrat({
  security: {
    loginFailures: { windowMs: 300_000, minSamples: 20, failureRate: 0.6 },
    alerts: {
      onAlert: slack(process.env.SLACK_WEBHOOK_URL),
      timeoutMs: 3000,
      retries: 1,
      cooldownMs: 600_000,
    },
  },
})
```

Replace the `onAlert` value and import the corresponding factory to change channels.

| Destination | Callback | Host configuration |
| --- | --- | --- |
| [Slack](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/) | `slack(process.env.SLACK_WEBHOOK_URL)` | An incoming webhook for the destination channel |
| [Discord](https://docs.discord.com/developers/resources/webhook#execute-webhook) | `discord(process.env.DISCORD_WEBHOOK_URL)` | A channel webhook. The example disables automatic mention parsing. |
| [Telegram](https://core.telegram.org/bots/api#sendmessage) | `telegram(process.env.BOT_TOKEN, process.env.CHAT_ID)` | A bot token and a chat the bot can post to |
| [Email](https://nodemailer.com/message) | `email(transport, process.env.ALERT_FROM, process.env.ALERT_TO)` | A host-provided mail transport with an asynchronous `sendMail` method |

For example, with Nodemailer already installed and configured in the host application, create the callback on the server.

```js
import nodemailer from "nodemailer"
import { email } from "./notifications.mjs"

const transport = nodemailer.createTransport(process.env.SMTP_URL)
const onAlert = email(transport, process.env.ALERT_FROM, process.env.ALERT_TO)
```

Each factory receives an aggregate alert. HTTP callbacks use the attempt's abort signal and reject redirects. Configure timeouts in your mail transport too. A timeout ends the SDK's wait, but a provider may already have accepted the notification. Retries can therefore produce duplicates. For multiple providers with independent retries, use the generic webhook to reach a notification service you operate.

The tests exercise the factories with injected HTTP and mail transports. They do not use live accounts. Run `node --test test/alerts.test.mjs` after building the SDK to check request formats, the loopback webhook receiver, timeouts, retries and recovery.

See the [security guide](../../docs/security.md) for rule evaluation, payloads and delivery counters.
