import { startTracking } from "/browser.js";

const el = id => document.getElementById(id);
const clock = new Intl.DateTimeFormat("en-US", { timeStyle: "medium" });
const utc = options => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options });
const dateTime = utc({ dateStyle: "medium", timeStyle: "short", hourCycle: "h23" });
const day = utc({ month: "short", day: "numeric" });
const month = utc({ month: "short", year: "numeric" });
const visitors = { human: "Human", ai: "AI", bot: "Other bot", unknown: "Unknown" };
const actions = { pageview: "Page view", login: "Login", registration: "Registration" };
const results = {
  success: "Successful", failure: "Failed", unknown: "Unknown",
  allowed: "Allowed", blocked: "Blocked",
};
let events = [];
let selectedStart;

function intervalLabel(start, period, short = false) {
  const date = new Date(start);
  if (period === "hour") return short ? start.slice(11, 16) : dateTime.format(date) + " UTC";
  if (period === "month") return month.format(date);
  return (period === "week" && !short ? "Week of " : "") + day.format(date);
}

function intervalSummary(bucket, period) {
  const { start, traffic } = bucket;
  const unit = traffic.total === 1 ? " page view" : " page views";
  return intervalLabel(start, period) + " · " + traffic.total + unit;
}

function showInterval(bucket, period) {
  el("interval").textContent = intervalSummary(bucket, period);
  for (const key of Object.keys(visitors)) el("trend-" + key).textContent = bucket.traffic[key];
}

function createColumn() {
  const column = document.createElement("label");
  const radio = document.createElement("input");
  radio.type = "radio";
  radio.name = "interval";
  radio.onkeydown = event => {
    const chart = column.parentElement;
    const targets = {
      ArrowLeft: column.previousElementSibling ?? chart.lastElementChild,
      ArrowRight: column.nextElementSibling ?? chart.firstElementChild,
      Home: chart.firstElementChild,
      End: chart.lastElementChild,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    const target = targets[event.key].querySelector("input");
    target.focus();
    target.click();
  };
  const stack = document.createElement("span");
  stack.className = "stack";
  for (const key of Object.keys(visitors)) {
    const segment = document.createElement("i");
    segment.className = key;
    stack.append(segment);
  }
  column.append(radio, stack, document.createElement("small"));
  return column;
}

function renderChart(buckets, period) {
  const peak = Math.max(0, ...buckets.map(bucket => bucket.traffic.total));
  el("chart").hidden = !peak;
  el("no-views").hidden = peak > 0;
  if (!peak) return;
  el("peak").textContent = peak;
  const chart = el("buckets");
  const latest = buckets.at(-1);
  const selected = buckets.find(bucket => bucket.start === selectedStart) ?? latest;
  // Keep native radio controls mounted so polling never interrupts keyboard navigation.
  while (chart.childElementCount > buckets.length) chart.lastElementChild.remove();
  buckets.forEach((bucket, index) => {
    const { start, traffic } = bucket;
    if (!chart.children[index]) chart.append(createColumn());
    const [radio, stack, tick] = chart.children[index].children;
    stack.style.height = 100 * traffic.total / peak + "%";
    const counts = Object.entries(visitors).map(([key, name], i) => {
      stack.children[i].style.flexGrow = traffic[key];
      return name + ": " + traffic[key];
    });
    const description = intervalSummary(bucket, period) + " · " + counts.join(", ");
    radio.setAttribute("aria-label", description);
    radio.title = description;
    radio.checked = bucket === selected;
    radio.onchange = () => {
      selectedStart = bucket === latest ? undefined : start;
      showInterval(bucket, period);
    };
    const middle = buckets.length >= 5 && index === Math.floor(buckets.length / 2);
    tick.textContent = !index || bucket === latest || middle ? intervalLabel(start, period, true) : "";
  });
  showInterval(selected, period);
}

function renderAgents(agents) {
  const purposes = { crawler: "Crawler", "user-initiated": "User-initiated", unknown: "Unknown purpose" };
  const rows = agents.map(({ agent, provider, purpose, views, logins, registrations }) => {
    const row = document.createElement("li");
    const identity = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = agent;
    const detail = document.createElement("small");
    detail.textContent = provider + " · " + purposes[purpose];
    identity.append(name, detail);
    const counts = document.createElement("dl");
    for (const [label, count] of Object.entries({ Views: views, Logins: logins, Registrations: registrations })) {
      const term = document.createElement("dt");
      term.textContent = label;
      const value = document.createElement("dd");
      value.textContent = count;
      counts.append(term, value);
    }
    row.append(identity, counts);
    return row;
  });
  el("agents").replaceChildren(...rows);
  el("no-agents").hidden = rows.length > 0;
  el("count-note").hidden = !rows.length;
}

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
  el("since").textContent = report.sample
    ? "Includes 24 hours of sample data"
    : "Measuring since " + clock.format(new Date(report.startedAt));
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
  const { since, buckets, agents } = report.trends;
  el("history").textContent = "History since " + dateTime.format(new Date(since)) + " UTC";
  renderChart(buckets, el("period").value);
  renderAgents(agents);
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
    const response = await fetch("/report?period=" + el("period").value);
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
el("period").onchange = () => {
  selectedStart = undefined;
  void refresh();
};
el("filter").onchange = renderEvents;
for (const button of document.querySelectorAll("[data-action]")) {
  button.onclick = () => submit("/simulate/" + button.dataset.action);
}
startTracking();
await refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 2500);
