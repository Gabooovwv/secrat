import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createSecrat } from "secrat";
import { discord, email, slack, telegram } from "../examples/alerts/notifications.mjs";

const loginFailures = { windowMs: 1000, minSamples: 1, failureRate: 0.75 };
const req = { headers: { "user-agent": "GPTBot secret", cookie: "secret" } };

test("open, suppress duplicates and flapping, recover once, and reopen after cooldown", async () => {
  let at = 0;
  const messages = [];
  const monitor = createSecrat({ now: () => at, security: {
    loginFailures, alerts: { cooldownMs: 2500, onAlert: a => { messages.push(a); } },
  } });
  const fail = () => monitor.recordLogin(req, "failure", "private-actor");
  fail();
  fail();
  assert.equal(messages.length, 0);
  assert.throws(() => { monitor.securityReport().alerts.open[0].rule = "other"; });
  at = 1000;
  monitor.securityReport();
  fail();
  fail();
  assert.equal(monitor.securityReport().alerts.suppressed, 1);
  assert.deepEqual(monitor.securityReport().alerts.active, ["loginFailures"]);
  assert.deepEqual(monitor.securityReport().alerts.open, []);
  at = 2000;
  fail();
  at = 2500;
  monitor.securityReport();
  at = 3000;
  monitor.securityReport();
  await monitor.flush();
  assert.deepEqual(messages.map(x => x.state), ["open", "recovered", "open", "recovered"]);
  assert.deepEqual(messages.map(x => Date.parse(x.timestamp)), [0, 1000, 2500, 3000]);
  assert.deepEqual(monitor.securityReport().alerts.history, messages);
  assert.doesNotMatch(JSON.stringify(messages), /private-actor|GPTBot|secret/);
});

test("separate rules have independent notifications even with long cooldowns", async () => {
  let at = 0;
  const messages = [];
  const m = createSecrat({ now: () => at, security: {
    loginFailures, anomalies: { windowMs: 100, baselineWindows: 1, metrics: ["ai"] },
    alerts: { onAlert: alert => { messages.push([alert.rule, alert.state]); } },
  } });
  m.recordLogin(req, "failure");
  m.page(req);
  at = 100;
  m.page(req);
  m.page(req);
  at = 200;
  assert.equal(m.securityReport().alerts.open.length, 2);
  m.recordLogin(req, "success");
  at = 300;
  m.securityReport();
  await m.flush();
  assert.deepEqual(messages, [
    ["loginFailures", "open"], ["ai", "open"], ["loginFailures", "recovered"], ["ai", "recovered"],
  ]);
});

test("webhook receives a redacted payload and retries transient failures without replaying callback", async t => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push({ headers: req.headers, path: req.url, body: JSON.parse(body) });
    res.writeHead(calls.length === 1 ? 503 : 204);
    res.end();
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const delivered = [];
  const m = createSecrat({ now: () => 0, security: {
    loginFailures, alerts: {
      webhook: "http://127.0.0.1:" + server.address().port + "/notify?key=private",
      onAlert: a => { delivered.push(a); },
    },
  } });
  m.recordLogin(req, "failure", "private-actor");
  m.recordLogin(req, "success");
  await Promise.all([m.flush(), m.flush()]);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map(c => c.body), [delivered[0], delivered[0], delivered[1]]);
  assert.deepEqual(calls[0].body, {
    rule: "loginFailures", state: "open", timestamp: "1970-01-01T00:00:00.000Z",
    observed: 1, baseline: null, threshold: 0.75, samples: 1,
  });
  assert.equal(calls[0].path, "/notify?key=private");
  assert.equal(calls[0].headers.authorization, undefined);
  assert.equal(calls[0].headers.cookie, undefined);
  assert.equal(calls[0].headers["content-type"], "application/json");
  const { callback, webhook } = m.securityReport().alerts.delivery;
  assert.deepEqual([callback.sent, callback.retries, callback.queued], [2, 0, 0]);
  assert.deepEqual(webhook, { enabled: true, queued: 0, sent: 2, dropped: 0, retries: 1, errors: 1 });
  assert.doesNotMatch(JSON.stringify(m.securityReport()), /private|secret|127\.0\.0\.1/);
});

test("timeouts and permanent webhook failures leave authentication and event forwarding intact", async t => {
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, ...init });
    if (url.startsWith("https://monitor.test/")) return new Response(null, { status: 200 });
    return new Response(null, { status: 302, headers: { Location: "https://foreign.test" } });
  };
  t.after(() => { globalThis.fetch = previous; });
  const signals = [];
  const m = createSecrat({
    endpoint: "https://monitor.test", apiKey: "private-token", security: {
      loginFailures, auditLimit: 10, alerts: {
        webhook: "https://alerts.test/secret", retries: 1, timeoutMs: 10,
        onAlert: (_, signal) => {
          signals.push(signal);
          return new Promise(() => {});
        },
      },
    },
  });
  m.recordAudit({ actorId: "private-actor", action: "role", outcome: "success" });
  const response = new Response(null, { status: 401 });
  const result = await m.wrap("login", () => response)(new Request("https://app.test"));
  assert.equal(result, response);
  assert.equal(m.checkRegistration(req), false);
  await m.flush();
  assert.equal(m.report().logins.failure, 1);
  assert.equal(m.report().deliveryErrors, 0);
  assert.equal(m.deliveryReport().sent, 2);
  const channel = m.securityReport().alerts.delivery;
  assert.equal(signals.length, 2);
  assert.ok(signals.every(s => s.aborted));
  assert.deepEqual([channel.callback.errors, channel.callback.dropped, channel.callback.retries], [2, 1, 1]);
  assert.deepEqual([channel.webhook.errors, channel.webhook.dropped, channel.webhook.retries], [1, 1, 0]);
  const hook = calls.find(c => c.url.includes("alerts.test"));
  assert.equal(hook.redirect, "manual");
  assert.equal(hook.credentials, "omit");
  assert.doesNotMatch(hook.body, /private|secret|actor/);
  const events = calls.find(c => c.url.endsWith("/v1/events"));
  assert.doesNotMatch(events.body, /identity|actor|audit|score|reasons|rule|private|secret/);
  const security = calls.filter(c => c.url.endsWith("/v1/security")).flatMap(c => JSON.parse(c.body).events);
  const deliveries = security.filter(e => e.type === "delivery");
  assert.equal(deliveries.length, 2);
  assert.ok(deliveries.every(e => !e.sent && e.incidentId === security.find(a => a.type === "alert").incidentId));
  assert.doesNotMatch(JSON.stringify(security), /private|secret|alerts.test/);
});

test("bounded queue, no unhandled callback throws or webhook hangs", async t => {
  const previous = globalThis.fetch;
  let signal;
  globalThis.fetch = (_, init) => {
    signal = init.signal;
    return new Promise(() => {});
  };
  t.after(() => { globalThis.fetch = previous; });
  const m = createSecrat({ security: {
    loginFailures, alerts: { webhook: "https://test.invalid", timeoutMs: 10, retries: 0 },
  } });
  m.recordLogin(req, "failure");
  await m.flush();
  assert.ok(signal.aborted);
  assert.equal(m.securityReport().alerts.delivery.webhook.dropped, 1);
  let at = 0;
  const many = createSecrat({ now: () => at, historyLimit: 5, security: {
    loginFailures, alerts: { cooldownMs: 0, retries: 0, onAlert() { throw new Error("secret"); } },
  } });
  for (let i = 0; i < 80; i++) {
    many.recordLogin(req, "failure");
    many.recordLogin(req, "success");
    at += 1000;
  }
  assert.equal(many.securityReport().alerts.delivery.callback.queued, 100);
  await many.flush();
  const report = many.securityReport().alerts;
  assert.equal(report.history.length, 5);
  assert.equal(report.delivery.callback.dropped, 160);
  assert.equal(report.delivery.callback.queued, 0);
  assert.equal(report.delivery.callback.errors, 100);
  assert.doesNotMatch(JSON.stringify(report), /secret/);
});

test("rejects unsafe alert configuration without repeating webhook secrets", () => {
  for (const webhook of ["https://user:secret@example.test", "http://example.test/secret",
    "https://example.test/alert#secret", "file:///secret", "https://secret@localhost", "https://[secret"]) {
    assert.throws(() => createSecrat({ security: { alerts: { webhook } } }),
      e => e instanceof TypeError && !e.message.includes("secret"));
  }
  for (const alerts of [{ timeoutMs: 0 }, { retries: 4 }, { cooldownMs: -1 }, { onAlert: true }]) {
    assert.throws(() => createSecrat({ security: { alerts } }));
  }
});

test("email, Slack, Discord and Telegram adapters deliver only the summary to injected transports", async () => {
  const sent = [];
  const send = async (url, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.redirect, "error");
    sent.push({ url, body: JSON.parse(init.body) });
    return new Response(null, { status: 204 });
  };
  const mail = { async sendMail(body) { sent.push({ body }); } };
  const callbacks = [
    email(mail, "from@example.test", "to@example.test"),
    slack("https://slack.test/hook", send),
    discord("https://discord.test/hook", send),
    telegram("placeholder", "-100", send),
  ];
  for (const onAlert of callbacks) {
    const m = createSecrat({ now: () => 0, security: { loginFailures, alerts: { onAlert, retries: 0 } } });
    m.recordLogin(req, "failure", "private-actor");
    await m.flush();
    assert.equal(m.securityReport().alerts.delivery.callback.sent, 1);
  }
  const text = sent[0].body.text;
  assert.match(text, /loginFailures · open/);
  assert.doesNotMatch(text, /secret|GPTBot|private-actor/);
  assert.equal(sent[0].body.to, "to@example.test");
  assert.deepEqual(sent[1].body, { text });
  assert.deepEqual(sent[2].body, { content: text, allowed_mentions: { parse: [] } });
  assert.deepEqual(sent[3].body, { chat_id: "-100", text });
  assert.equal(sent[3].url, "https://api.telegram.org/botplaceholder/sendMessage");
  await assert.rejects(slack("https://slack.test", async () => new Response(null, { status: 503 }))({}));
});

test("the first failure after a long idle gap cannot keep a previous incident open", () => {
  let at = 0;
  const m = createSecrat({ now: () => at, security: { loginFailures } });
  m.recordLogin(req, "failure");
  at = 90_000;
  m.recordLogin(req, "failure");
  assert.deepEqual(m.securityReport().alerts.history.map(a => [a.state, Date.parse(a.timestamp)]),
    [["open", 0], ["recovered", 1000], ["open", 90_000]]);
});
