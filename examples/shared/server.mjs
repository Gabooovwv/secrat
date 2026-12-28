// Shared loopback server for the Angular and Vue examples. No real accounts or passwords.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createSecrat } from "secrat";

const monitor = createSecrat({
  endpoint: process.env.SECRAT_ENDPOINT,
  apiKey: process.env.SECRAT_API_KEY,
});
const page = monitor.middleware("page");
const collect = monitor.middleware("collect");
const login = monitor.middleware("login");
const register = monitor.middleware("registration");

const html = await readFile(new URL("./index.html", import.meta.url));
const css = await readFile(new URL("./style.css", import.meta.url));
const script = await readFile("dist/app.js");
const port = Number(process.env.PORT ?? process.argv[2]);

createServer((req, res) => {
  const path = req.url.split("?")[0];
  const send = (status, type, body) => {
    res.writeHead(status, { "Content-Type": type + "; charset=utf-8", "Cache-Control": "no-store" });
    res.end(body);
  };
  if (req.method === "GET") {
    if (path === "/app.js") return send(200, "text/javascript", script);
    if (path === "/style.css") return send(200, "text/css", css);
    if (path === "/" || path === "/about") return page(req, res, () => send(200, "text/html", html));
  }
  if (path === "/api/secrat") return collect(req, res, () => {});
  if (req.method === "POST") {
    const scenario = req.headers["x-demo-scenario"];
    if (path === "/api/login") {
      // Replace this simulated outcome with your application's authentication handler.
      return login(req, res, () => {
        res.statusCode = scenario === "success" ? 204 : 401;
        res.end();
      });
    }
    if (path === "/api/register") {
      // Only the explicit demo fixture substitutes a synthetic user agent.
      const visitor = scenario === "ai" ? { headers: { "user-agent": "GPTBot" } } : req;
      return register(visitor, res, () => {
        // Only allowed requests reach this point. No account is created in this demo.
        res.statusCode = 204;
        res.end();
      });
    }
  }
  send(404, "text/plain", "Not found");
}).listen(port, "127.0.0.1", () => console.log("Secrat example · http://127.0.0.1:" + port));
