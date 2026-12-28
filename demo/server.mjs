import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createSecrat } from "secrat";

const port = Number(process.env.PORT ?? 4173);
const sample = process.env.SECRAT_SAMPLE === "1";
const hour = 3_600_000;
let sampleTime = sample ? Date.now() - 23 * hour : undefined;
const monitor = createSecrat({ trends: true, historyLimit: 100, now: () => sampleTime ?? Date.now() });
const files = new Map([
  ["/", ["index.html", "text/html"]],
  ["/demo.css", ["demo.css", "text/css"]],
  ["/demo.js", ["demo.js", "text/javascript"]],
  ["/browser.js", ["../dist/browser.js", "text/javascript"]],
]);
const clients = new Map([
  ["human", "Mozilla/5.0 Chrome/132.0.0.0 Safari/537.36"],
  ["claude", "Mozilla/5.0 Chrome/132.0.0.0 Claude-Agent/1.0"],
  ["openai", "ChatGPT-User/1.0"],
  ["bot", "Googlebot/2.1"],
  ["unknown", "example/1.0"],
]);

// Only this loopback demo can simulate requests or change the policy from the UI.
function simulate(action, client) {
  const agent = clients.get(client);
  if (!agent) return 400;
  const request = { headers: { "user-agent": agent } };
  switch (action) {
    case "page": monitor.page(request); return 200;
    case "success":
    case "failure": monitor.recordLogin(request, action); return 200;
    case "register": return monitor.checkRegistration(request) ? 200 : 403;
    default: return 400;
  }
}

// Replay a short fixture through the same monitor as the live controls.
if (sample) {
  const volumes = [18, 23, 17, 21, 12, 9, 5, 7, 4, 6, 10, 14, 23, 30, 24, 35, 42, 32, 39, 28, 37, 46, 35, 22];
  const mix = ["human", "claude", "human", "bot", "human", "openai", "human", "human", "unknown", "human"];
  for (const [i, views] of volumes.entries()) {
    for (let j = 0; j < views; j++) simulate("page", mix[(i + j) % mix.length]);
    simulate(i % 4 ? "success" : "failure", "human");
    if (i % 3 === 0) simulate("register", "human");
    if (i % 5 === 0) simulate("failure", "openai");
    if (i % 4 === 3) simulate("register", "claude");
    sampleTime += hour;
  }
  sampleTime = undefined;
}

const server = createServer(async (req, res) => {
  const end = (status, data) => {
    res.statusCode = status;
    res.end(data);
  };
  if (!["127.0.0.1:" + port, "localhost:" + port].includes(req.headers.host)) return end(403);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const path = req.url.split("?")[0];
  const file = files.get(path);
  if (req.method === "GET" && file) {
    try {
      res.setHeader("Content-Type", file[1] + "; charset=utf-8");
      return end(200, await readFile(new URL(file[0], import.meta.url)));
    } catch {
      return end(500);
    }
  }
  if (path === "/api/secrat") return monitor.middleware("collect")(req, res, () => {});
  if (req.method === "GET" && path === "/report") {
    const period = new URL(req.url, "http://localhost").searchParams.get("period") ?? "hour";
    if (!["hour", "day", "week", "month"].includes(period)) return end(400);
    res.setHeader("Content-Type", "application/json");
    return end(200, JSON.stringify({
      ...monitor.report(), sample, trends: monitor.trends(period), events: monitor.events().reverse(),
    }));
  }
  if (req.method !== "POST" || req.headers.origin !== "http://" + req.headers.host ||
      req.headers["x-secrat-demo"] !== "1") return end(403);
  if (path === "/policy/allow" || path === "/policy/block") {
    monitor.setAllowAIRegistration(path === "/policy/allow");
    return end(204);
  }
  if (path.startsWith("/simulate/")) {
    return end(simulate(path.slice("/simulate/".length), req.headers["x-demo-client"]));
  }
  end(404);
});

server.listen(port, "127.0.0.1", () => console.log("Secrat • http://127.0.0.1:" + port));
