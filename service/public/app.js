const el = id => document.getElementById(id);
function text(id, value) {
  const node = el(id);
  if (node.textContent !== value) node.textContent = value;
}
const number = new Intl.NumberFormat("en-US").format;
const utc = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC",
});
const dateTime = value => utc.format(new Date(value));
const clock = value => new Date(value).toISOString().slice(11, 19);
const visitors = { human: "Human", ai: "AI", bot: "Other bot", unknown: "Unknown" };
const actions = { pageview: "Page view", login: "Login", registration: "Registration" };
const results = { success: "Successful", failure: "Failed", allowed: "Allowed", blocked: "Blocked", unknown: "Unknown" };

let registering = false;
let projects = [];
let project;
let busy = false;
let revision = 0;
let timer;
let events = [];
let selectedStart;

async function api(path, body) {
  const options = {
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  };
  if (body !== undefined) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json", "X-Secrat-Admin": "1" };
    options.body = JSON.stringify(body);
  }
  const response = await fetch("/api/" + path, options);
  if (response.status === 204) return;
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error);
    error.status = response.status;
    throw error;
  }
  return data;
}

// Serialize form submissions and key changes; polling has its own revision check.
async function run(task, errorId = "error") {
  if (busy) return;
  busy = true;
  text(errorId, "");
  const controls = document.querySelectorAll("button:not(#secret button), #project");
  for (const control of controls) control.disabled = true;
  try {
    await task();
  } catch (error) {
    if (error.status === 401 && !el("account").hidden) {
      signedOut("Your session expired. Log in again.");
    } else {
      const message = error.status ? error.message : "Could not reach Secrat. Check your connection and try again.";
      if (el("loading").hidden) text(errorId, message);
      else {
        text("loading-message", message);
        el("retry").hidden = false;
      }
    }
  } finally {
    for (const control of controls) control.disabled = false;
    busy = false;
  }
}

function show(view) {
  for (const id of ["loading", "dashboard", "auth", "new-project"]) el(id).hidden = id !== view;
  el("setup").hidden = view !== "auth" && view !== "new-project";
  el("intro").hidden = view !== "auth";
  el("steps").hidden = view !== "new-project";
  text("error", "");
}

function authMode(create) {
  registering = create;
  text("auth-title", create ? "Create an account" : "Log in");
  text("auth-note", create ? "Register on this Secrat server." : "Use your Secrat admin account.");
  text("auth-submit", create ? "Create account" : "Log in");
  text("auth-mode", create ? "Back to login" : "Create an account");
  text("auth-error", "");
  el("password").value = "";
  el("password").autocomplete = create ? "new-password" : "current-password";
  el("password").minLength = create ? 12 : 0;
  el("password-hint").hidden = !create;
  el("auth-title").focus();
}

function signedOut(message = "") {
  stopPolling();
  showReport("traffic");
  el("confirmation").close();
  clearSecret();
  projects = [];
  project = undefined;
  el("project").replaceChildren();
  el("account").hidden = true;
  text("email", "");
  text("project-name", "");
  el("auth").reset();
  el("new-project").reset();
  show("auth");
  authMode(false);
  text("auth-error", message);
}

async function signedIn(email) {
  show("loading");
  text("loading-message", "Loading projects…");
  el("retry").hidden = true;
  text("email", email);
  el("account").hidden = false;
  projects = (await api("projects")).projects;
  if (projects.length) selectProject(projects[0]);
  else newProject();
}

function start() {
  run(async () => {
    el("retry").hidden = true;
    text("loading-message", "Connecting to Secrat…");
    const session = await api("session");
    el("auth-mode").hidden = !session.registration;
    if (session.email) await signedIn(session.email);
    else signedOut();
  });
}

el("retry").onclick = start;
el("auth-mode").onclick = () => authMode(!registering);
el("auth").onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const { email } = await api(registering ? "register" : "login", {
      email: el("login-email").value.trim(),
      password: el("password").value,
    });
    el("auth").reset();
    await signedIn(email);
  }, "auth-error");
};
el("logout").onclick = () => run(async () => {
  stopPolling();
  try {
    await api("logout", {});
    signedOut();
  } catch (error) {
    if (!el("dashboard").hidden && error.status !== 401) selectProject(project);
    throw error;
  }
});

function newProject() {
  stopPolling();
  show("new-project");
  el("new-project").reset();
  el("cancel-project").hidden = !project;
  text("project-error", "");
  el("new-title").focus();
}

const projectLabel = item => `${item.domain} · ${item.environment}`;
const projectPath = action => `projects/${encodeURIComponent(project.id)}/${action}`;
function selectProject(item) {
  stopPolling();
  project = item;
  show("dashboard");
  el("project").replaceChildren(...projects.map(p => new Option(`${projectLabel(p)} — ${p.name}`, p.id)));
  el("project").value = project.id;
  text("project-name", project.name);
  keyState(project.hasKey);
  el("filter").value = "";
  el("status").className = "";
  text("status", "Loading report…");
  text("updated", "");
  text("report-message", "");
  refresh();
}

el("add-project").onclick = newProject;
el("cancel-project").onclick = () => selectProject(project);
el("project").onchange = event => selectProject(projects.find(p => p.id === event.target.value));
el("new-project").onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const { project: created } = await api("projects", {
      name: el("name").value.trim(),
      domain: el("domain").value.trim(),
      environment: el("environment").value.trim(),
    });
    projects.push(created);
    selectProject(created);
    el("project-name").focus();
  }, "project-error");
};

function keyState(active) {
  project.hasKey = active;
  el("connect").hidden = active;
  el("key-controls").hidden = !active;
}

function clearSecret() {
  el("config").value = "";
  text("copy-result", "");
  el("secret").close();
}

async function changeKey(revoke) {
  const target = project;
  const result = await api(projectPath(revoke ? "revoke" : "key"), {});
  if (target !== project) return;
  keyState(!revoke);
  el("confirmation").close();
  if (revoke) return;
  el("secret").querySelector(".target").textContent = projectLabel(project);
  el("config").value = `SECRAT_ENDPOINT=${location.origin}\nSECRAT_API_KEY=${result.apiKey}`;
  el("secret").showModal();
}

function confirmChange(revoke) {
  const action = revoke ? "Revoke" : "Rotate";
  text("key-error", "");
  text("confirm-title", action + " API key?");
  text("confirm-key", action + " key");
  el("confirmation").querySelector(".target").textContent = projectLabel(project);
  text("warning", revoke
    ? "The key will stop working immediately. Your server won’t be able to send new events until you configure a new key."
    : "The current key will stop working immediately. Replace it on every server that sends events to this project.");
  el("confirm-key").onclick = () => run(() => changeKey(revoke), "key-error");
  el("confirmation").showModal();
}

el("create-key").onclick = () => run(() => changeKey(false));
el("rotate").onclick = () => confirmChange(false);
el("revoke").onclick = () => confirmChange(true);
el("cancel-key").onclick = () => el("confirmation").close();
el("confirmation").oncancel = event => { if (busy) event.preventDefault(); };
el("close-secret").onclick = clearSecret;
el("secret").oncancel = clearSecret;
el("copy").onclick = async () => {
  const current = el("config").value;
  try {
    await navigator.clipboard.writeText(current);
    if (el("config").value === current) text("copy-result", "Configuration copied.");
  } catch {
    if (el("config").value !== current) return;
    el("config").select();
    text("copy-result", "Automatic copy unavailable. Copy the selected text manually.");
  }
};

function renderCounts({ traffic, logins, registrations }) {
  text("views", number(traffic.total));
  let offset = 0;
  for (const key of Object.keys(visitors)) {
    text(key, number(traffic[key]));
    const segment = document.querySelector(".bar ." + key);
    const width = 100 * traffic[key] / (traffic.total || 1);
    segment.setAttribute("x", offset);
    segment.setAttribute("width", width);
    offset += width;
  }
  text("logins", number(logins.total));
  text("success", number(logins.success));
  text("failure", number(logins.failure));
  text("uncertain", number(logins.unknown));
  text("registrations", number(registrations.total));
  text("allowed", number(registrations.allowed));
  text("blocked", number(registrations.blocked));
}

function column() {
  const label = document.createElement("label");
  const input = document.createElement("input");
  input.type = "radio";
  input.name = "hour";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  for (const name of ["human", "ai"]) {
    const bar = document.createElementNS(svg.namespaceURI, "rect");
    bar.setAttribute("class", name);
    bar.setAttribute("width", "100%");
    svg.append(bar);
  }
  label.append(input, svg, document.createElement("small"));
  return label;
}

function renderTrend(buckets) {
  const peak = Math.max(...buckets.map(b => b.total));
  const last = buckets.at(-1);
  text("window", `Since ${dateTime(buckets[0].start)} UTC · Current hour in progress`);
  el("no-views").hidden = peak > 0;
  el("chart").hidden = !peak;
  if (!peak) return;
  text("peak", number(peak));
  const plot = el("buckets");
  const selected = buckets.find(b => b.start === selectedStart) ?? last;
  // Reuse native radios so keyboard focus survives a poll. SVG attributes work under strict CSP.
  buckets.forEach(({ start, total, ai }, i) => {
    if (!plot.children[i]) plot.append(column());
    const [input, svg, tick] = plot.children[i].children;
    [total, ai].forEach((count, index) => {
      const height = count ? Math.max(1, count / peak * 100) : 0;
      svg.children[index].setAttribute("height", height + "%");
      svg.children[index].setAttribute("y", 100 - height + "%");
    });
    tick.textContent = [0, 6, 12, 18, 23].includes(i) ? start.slice(11, 16) : "";
    const label = `${dateTime(start)} UTC · ${number(total)} ${total === 1 ? "view" : "views"} · ${number(ai)} AI`;
    input.setAttribute("aria-label", label);
    input.title = label;
    input.checked = start === selected.start;
    input.onchange = () => {
      selectedStart = start === last.start ? undefined : start;
      text("reading", label);
    };
    if (input.checked) text("reading", label);
  });
}

function renderAgents(agents) {
  el("no-agents").hidden = !!agents.length;
  el("agent-list").hidden = !agents.length;
  el("agents").replaceChildren(...agents.map(({ agent, views, logins, registrations }) => {
    const row = document.createElement("tr");
    row.insertCell().textContent = agent;
    for (const count of [views, logins, registrations]) row.insertCell().textContent = number(count);
    return row;
  }));
}

function renderEvents() {
  const filter = el("filter").value;
  const rows = events.filter(e => !filter || e.type === filter).map(event => {
    const row = document.createElement("tr");
    row.insertCell().textContent = dateTime(event.timestamp) + ":" + clock(event.timestamp).slice(-2);
    const visitor = row.insertCell();
    const dot = document.createElement("i");
    dot.className = Object.hasOwn(visitors, event.visitor) ? event.visitor : "unknown";
    visitor.append(dot, visitors[dot.className]);
    if (event.agent) {
      const agent = document.createElement("small");
      agent.textContent = event.agent;
      visitor.append(agent);
    }
    row.insertCell().textContent = actions[event.type];
    const result = row.insertCell();
    if (event.result) {
      const badge = document.createElement("span");
      badge.className = "badge";
      if (["success", "allowed"].includes(event.result)) badge.classList.add("good");
      if (["failure", "blocked"].includes(event.result)) badge.classList.add("bad");
      badge.textContent = Object.hasOwn(results, event.result) ? results[event.result] : event.result;
      result.append(badge);
    } else result.textContent = "—";
    row.insertCell().textContent = event.source || "—";
    return row;
  });
  el("events").replaceChildren(...rows);
  el("no-events").hidden = !!rows.length;
  text("no-events", events.length ? "No matching recent events." : "No events received yet.");
}
el("filter").onchange = renderEvents;

function showReport(view) {
  for (const name of ["traffic", "security"]) {
    el(name + "-view").setAttribute("aria-pressed", String(name === view));
    el(name + "-panel").hidden = name !== view;
  }
}
el("traffic-view").onclick = () => showReport("traffic");
el("security-view").onclick = () => showReport("security");

const reasons = {
  loginFailures: "Login failure rate", traffic: "Traffic spike", ai: "AI traffic spike", apiErrors: "API error spike",
  agentDenied: "Agent rule", aiRegistration: "AI registration", rateExceeded: "Rate limit exceeded",
  keyCapacity: "Rate limit capacity", invalidKey: "Invalid rate limit key",
};
const checkActions = { ...actions, api: "API", page: "Page", collect: "Collection" };
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 }).format;
const timestamp = value => dateTime(value) + ":" + clock(value).slice(-2);
const capitalize = value => value[0].toUpperCase() + value.slice(1);
let security;

function badge(label, color) {
  const node = document.createElement("span");
  node.className = "badge " + color;
  node.textContent = label;
  return node;
}

function detail(label, note) {
  const small = document.createElement("small");
  small.textContent = note;
  const fragment = document.createDocumentFragment();
  fragment.append(label, small);
  return fragment;
}

function table(id, records, cells) {
  const body = el(id);
  const table = body.closest("table");
  table.hidden = !records.length;
  const labels = Array.from(table.tHead.rows[0].cells, cell => cell.textContent);
  el("no-" + id).hidden = !!records.length;
  body.replaceChildren(...records.map(record => {
    const row = document.createElement("tr");
    for (const [index, value] of cells(record).entries()) {
      const cell = row.insertCell();
      cell.dataset.label = labels[index];
      cell.append(value);
    }
    return row;
  }));
}

function renderAlerts() {
  if (!security) return;
  const filter = el("alert-filter").value;
  const open = filter === "open";
  text("alerts-caption", open ? "Up to 50 unresolved alerts, including older incidents" : "Latest 50 openings and recoveries");
  text("no-alerts", open ? "No open alerts." : "No alerts received yet.");
  table("alerts", security[filter], item => {
    const format = item.rule === "loginFailures" ? percent : number;
    const state = item.state === "recovered" ? badge("Recovered", "good") : badge(open ? "Open" : "Opened", "bad");
    return [detail(reasons[item.rule], "#" + item.incidentId.slice(0, 8)), state, timestamp(item.timestamp),
      format(item.observed), item.threshold === null ? "—" : format(item.threshold),
      item.baseline === null ? "—" : number(item.baseline), number(item.samples)];
  });
}
el("alert-filter").onchange = renderAlerts;

function renderDecisions() {
  if (!security) return;
  const filter = el("decision-filter").value;
  const result = d => d.status !== 200 ? "denied" : d.wouldAllow ? "allowed" : "would";
  table("decisions", security.decisions.filter(d => !filter || result(d) === filter), d => {
    const visitor = visitors[d.visitor];
    const status = d.status === 429 ? badge("429 · Limited", "bad") : d.status === 403 ? badge("403 · Blocked", "bad") :
      d.wouldAllow ? badge("Allowed", "good") : badge("Would block", "warn");
    return [timestamp(d.timestamp), checkActions[d.action],
      d.identity === "none" ? visitor : detail(d.agent || visitor, capitalize(d.identity)), capitalize(d.mode),
      d.retryAfter ? detail(status, "Retry in " + number(d.retryAfter) + "s") : status,
      number(d.score), d.reasons.map(key => reasons[key]).join(" · ") || "—"];
  });
}
el("decision-filter").onchange = renderDecisions;

function renderSecurity(data) {
  security = data;
  el("alert-count").hidden = !data?.openCount;
  text("alert-count", data?.openCount ? number(data.openCount) + " open" : "");
  el("security-empty").hidden = !!data?.lastEventAt;
  el("security-data").hidden = !data?.lastEventAt;
  if (!data?.lastEventAt) {
    for (const node of document.querySelectorAll("#security-data tbody, #security-data strong, #security-data b, #security-updated")) {
      node.replaceChildren();
    }
    return;
  }
  const { totals, delivery } = data;
  text("open-count", number(data.openCount));
  el("open-count").classList.toggle("attention", data.openCount > 0);
  text("recoveries", number(totals.recovered));
  text("dropped", number(delivery.reduce((sum, item) => sum + item.dropped, 0)));
  text("checked", number(totals.checked));
  text("denied", number(totals.denied));
  text("would-deny", number(totals.wouldDeny));
  text("risk", totals.peakScore === null ? "—" : number(totals.peakScore) + " / 100");
  text("limited", number(totals.limited));
  text("header-issues", number(totals.headerIssues));
  renderAlerts();
  renderDecisions();
  table("audit", data.audit, a => [timestamp(a.timestamp), capitalize(a.action), a.actorId ?? "Hidden",
    badge(capitalize(a.outcome), a.outcome === "success" ? "good" : "bad")]);
  table("delivery", delivery, d => [capitalize(d.channel), number(d.sent), number(d.retries), number(d.dropped)]);
  table("headers", data.headers, h => [h.label, h.name, number(h.checked), number(h.missing), number(h.unexpected)]);
  text("security-updated", "Last security event " + timestamp(data.lastEventAt) +
    " UTC · Your application controls security rules and sends notifications.");
}

function stopPolling() {
  ++revision;
  clearTimeout(timer);
  el("report").hidden = true;
  events = [];
  selectedStart = undefined;
  for (const id of ["events", "agents", "buckets"]) el(id).replaceChildren();
  el("alert-filter").value = "open";
  el("decision-filter").value = "";
  renderSecurity(null);
}

async function refresh() {
  clearTimeout(timer);
  if (el("dashboard").hidden) return;
  if (document.hidden) {
    timer = setTimeout(refresh, 5000);
    return;
  }
  const current = ++revision;
  try {
    const report = await api(projectPath("report"));
    if (current !== revision) return;
    renderCounts(report);
    renderTrend(report.buckets);
    renderAgents(report.agents);
    events = report.events;
    renderEvents();
    renderSecurity(report.security);
    text("last-event", report.lastEventAt ? `Last event: ${dateTime(report.lastEventAt)} UTC` : "Waiting for the first event");
    text("report-message", "");
    el("report").hidden = false;
    el("status").className = "live";
    text("status", "Live");
    text("updated", `Updated ${clock(Date.now())} UTC`);
  } catch (error) {
    if (current !== revision) return;
    if (error.status === 401) return signedOut("Your session expired. Log in again.");
    el("status").className = "offline";
    text("status", el("report").hidden ? "Offline" : "Offline · Showing stale data");
    text("report-message", `${error.status ? error.message : "Could not refresh the report."} Retrying automatically.`);
  }
  timer = setTimeout(refresh, 5000);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !busy) refresh();
});
window.addEventListener("pagehide", clearSecret);
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
start();
