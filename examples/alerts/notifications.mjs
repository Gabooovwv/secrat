// Server-only factories. Pass one returned callback as security.alerts.onAlert.
function summary({ rule, state, timestamp, observed, baseline, threshold, samples }) {
  return [
    "Secrat · " + rule + " · " + state, timestamp,
    "Observed " + observed, "Threshold " + (threshold ?? "n/a"),
    "Baseline " + (baseline ?? "n/a"), "Samples " + samples,
  ].join("\n");
}

function post(url, payload, send) {
  if (typeof url !== "string" || !url.startsWith("https://")) throw new TypeError("Expected a provider HTTPS URL");
  return async (alert, signal) => {
    const response = await send(url, {
      method: "POST", redirect: "error", credentials: "omit", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload(summary(alert))),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("Notification delivery failed");
  };
}

export function email(transport, from, to) {
  return async alert => {
    await transport.sendMail({ from, to, subject: "Secrat · " + alert.rule + " · " + alert.state, text: summary(alert) });
  };
}

export function slack(webhook, send = fetch) {
  return post(webhook, text => ({ text }), send);
}

export function discord(webhook, send = fetch) {
  return post(webhook, content => ({ content, allowed_mentions: { parse: [] } }), send);
}

export function telegram(botToken, chatId, send = fetch) {
  if (!botToken || !chatId) throw new TypeError("Missing Telegram settings");
  return post("https://api.telegram.org/bot" + botToken + "/sendMessage",
    text => ({ chat_id: chatId, text }), send);
}
