// Run from the repository root with: node examples/alerts/demo.mjs
import { createSecrat } from "../../dist/index.js";

const dashboard = process.argv.includes("--dashboard");
const { SECRAT_ENDPOINT: endpoint, SECRAT_API_KEY: apiKey } = process.env;
if (dashboard && (!endpoint || !apiKey)) {
  throw new Error("Set SECRAT_ENDPOINT and SECRAT_API_KEY for a test project");
}
let now = Date.now() - 60_000;
const monitor = createSecrat({
  ...(dashboard ? { endpoint, apiKey } : {}),
  now: () => now,
  security: {
    loginFailures: { windowMs: 60_000, minSamples: 4, failureRate: 0.75 },
    rateLimits: { login: { limit: 3, windowMs: 60_000, key: () => "demo" } },
    alerts: { onAlert: alert => console.log(alert.state, alert.rule, alert.observed) },
  },
});

const request = new Request("https://example.test/login", { method: "POST" });
const login = monitor.wrap("login", () => new Response(null, { status: 401 }));
for (let i = 0; i < 4; i++) await login(request);
const decision = monitor.checkAccess(request, "login");
console.log({ allowed: decision.allowed, wouldAllow: decision.wouldAllow, score: decision.score, reasons: decision.reasons });
now += 60_000;
monitor.securityReport();
await monitor.flush();
console.log(monitor.securityReport().alerts.delivery.callback);
if (dashboard) {
  const forwarding = monitor.securityReport().forwarding;
  console.log({ traffic: monitor.deliveryReport(), security: forwarding });
  if (forwarding.dropped || monitor.deliveryReport().dropped) process.exitCode = 1;
}
