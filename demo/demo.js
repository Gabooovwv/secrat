import { startTracking } from "/browser.js";

const el = id => document.getElementById(id);
const clock = new Intl.DateTimeFormat("en-US", { timeStyle: "medium" });
const visitors = { human: "Human", ai: "AI", bot: "Other bot", unknown: "Unknown" };
const actions = { pageview: "Page view", login: "Login", registration: "Registration" };
const results = {
  success: "Successful", failure: "Failed", unknown: "Unknown",
  allowed: "Allowed", blocked: "Blocked",
};
let events = [];

function renderEvents() {
  const filter = el("filter").value;
  const rows = events.filter(event => !filter || event.type === filter).map(event => {
    const row = document.createElement("tr");
    row.insertCell().textContent = clock.format(new Date(event.timestamp));
    const visitor = row.insertCell();
    const dot = document.createElement("i");
    dot.className = event.visitor;
    visitor.append(dot, visitors[event.visitor]);
    if (event.agent) {
      const agent = document.createElement("small");
      agent.textContent = event.agent;
      visitor.append(agent);
    }
    row.insertCell().textContent = actions[event.type];
    const cell = row.insertCell();
    if (event.result) {
      const badge = document.createElement("span");
      badge.textContent = results[event.result];
      if (["blocked", "failure"].includes(event.result)) badge.className = "bad";
      if (["allowed", "success"].includes(event.result)) badge.className = "good";
      cell.append(badge);
    } else cell.textContent = "—";
    return row;
  });
  el("events").replaceChildren(...rows);
  el("empty").hidden = rows.length > 0;
}

function render(report) {
  const { traffic, logins, registrations, allowAIRegistration } = report;
  el("since").textContent = "Measuring since " + clock.format(new Date(report.startedAt));
  el("views").textContent = traffic.total;
  for (const visitor of Object.keys(visitors)) {
    el(visitor).textContent = traffic[visitor];
    document.querySelector(".bar ." + visitor).style.flexGrow = traffic[visitor];
  }
  el("logins").textContent = logins.total;
  el("success").textContent = logins.success;
  el("failure").textContent = logins.failure;
  el("uncertain").textContent = logins.unknown;
  el("registrations").textContent = registrations.total;
  el("allowed").textContent = registrations.allowed;
  el("blocked").textContent = registrations.blocked;
  el("policy").checked = allowAIRegistration;
  el("policy").disabled = false;
  el("decision").textContent = allowAIRegistration
    ? "Detected AI agents can register."
    : "The server rejects registration from detected AI agents.";
  events = report.events;
  renderEvents();
}

function connection(online) {
  el("status").className = online ? "live" : "offline";
  el("status").textContent = online ? "Live data" : "No connection";
}

let revision = 0;
async function refresh() {
  const current = ++revision;
  try {
    const response = await fetch("/report");
    if (!response.ok) throw new Error();
    const report = await response.json();
    if (current !== revision) return;
    render(report);
    connection(true);
  } catch {
    if (current === revision) connection(false);
  }
}

async function submit(path) {
  ++revision;
  el("policy").disabled = true;
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "x-secrat-demo": "1", "x-demo-client": el("client").value },
    });
    const registration = path === "/simulate/register";
    const blocked = registration && response.status === 403;
    if (!response.ok && !blocked) throw new Error();
    el("feedback").className = blocked ? "bad" : "";
    el("feedback").textContent = registration
      ? (blocked ? "The server rejected the request (403)." : "The server allowed the request.")
      : (path.startsWith("/policy/") ? "The rule was updated." : "The event was added to the log.");
    if (path.startsWith("/simulate/")) el("filter").value = "";
  } catch {
    el("feedback").textContent = "The action failed.";
  } finally {
    await refresh();
  }
}

el("policy").onchange = () => submit(el("policy").checked ? "/policy/allow" : "/policy/block");
el("filter").onchange = renderEvents;
for (const button of document.querySelectorAll("[data-action]")) {
  button.onclick = () => submit("/simulate/" + button.dataset.action);
}
startTracking();
await refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 2500);
