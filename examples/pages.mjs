// Run from the repository root with the examples' existing playwright-core dependency.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { report } from "./pages-report.mjs";

const refresh = process.argv.includes("--refresh");
const live = process.argv.includes("--live");
assert(!(refresh && live), "Refresh locally before verifying the public site");
const preview = process.env.SECRAT_PAGES_PREVIEW;
const { name, version } = JSON.parse(await readFile("package.json", "utf8"));
assert.equal(name, "secrat");
const heading = "## " + version + " — ";
const title = (await readFile("ROADMAP.md", "utf8")).split("\n").find(line => line.startsWith(heading))?.slice(heading.length).trim();
assert(title && !/[<>]/.test(title), "Add the release heading to ROADMAP.md for " + version);
const site = "https://gabooovwv.github.io/secrat/";
const dashboard = "https://dashboard.example.test/";
const files = new Map();
for (const file of ["index.html", "styles.css", "site.js"]) files.set(file, await readFile("docs/" + file));
let html = files.get("index.html").toString();
for (const [id, value] of [["version", "v" + version], ["release-title", title]]) {
  const pattern = new RegExp('(<[^>]+ id="' + id + '">)([^<]*)(</[a-z]+>)');
  assert(pattern.test(html), "Missing release field " + id);
  html = html.replace(pattern, (_, open, text, close) => open + value.replaceAll("&", "&amp;") + close);
}
const shots = ["screenshot.png", "alerts.png", "screenshot-mobile.png", "alerts-mobile.png"];

// Fully intercept browser traffic. This never loads .env, cookies or the operator's dashboard.
async function capture(browser, mobile) {
  const page = await browser.newPage({ viewport: { width: mobile ? 400 : 1280, height: 1450 }, deviceScaleFactor: 2 });
  await page.clock.setFixedTime(new Date(report.lastEventAt));
  const fixtures = new Map([
    ["api/session", { email: "preview@example.test", registration: false }],
    ["api/projects", { projects: [{ id: "sample", name: "Storefront", domain: "shop.example.test", environment: "demo", hasKey: true }] }],
    ["api/projects/sample/report", report],
  ]);
  await page.route("**/*", route => {
    const url = route.request().url();
    if (!url.startsWith(dashboard)) return route.abort();
    const path = url.slice(dashboard.length) || "index.html";
    if (fixtures.has(path)) return route.fulfill({ json: fixtures.get(path) });
    if (["index.html", "style.css", "app.js"].includes(path)) return route.fulfill({ path: "service/public/" + path });
    return route.abort();
  });
  await page.goto(dashboard);
  await page.locator("#chart").waitFor();
  for (const [i, view] of ["traffic", "security"].entries()) {
    await page.click("#" + view + "-view");
    if (view === "security" && !mobile) await page.selectOption("#alert-filter", "alerts");
    const panel = page.locator("#" + view + "-panel");
    const first = panel.locator(".overview");
    const last = panel.locator(view === "traffic" ? ".details" : ".log").first();
    await last.waitFor();
    if (view === "traffic") {
      assert.equal(await panel.locator("#agents tr").count(), report.agents.length);
      if (!mobile) assert(await page.locator("#agent-list").evaluate(el => el.scrollHeight <= el.clientHeight), "Agent rows clipped");
    } else {
      assert.equal(await panel.locator("#alerts tr").count(), mobile ? report.security.open.length : report.security.alerts.length);
    }
    const start = await first.boundingBox();
    const end = await last.boundingBox();
    // At phone widths stop after the chart, ahead of the wide agent table.
    const bottom = mobile && view === "traffic"
      ? await panel.locator(".details > section").first().boundingBox()
      : end;
    const clip = { x: Math.floor(start.x), y: Math.floor(start.y), width: Math.ceil(start.width),
      height: Math.ceil(bottom.y + bottom.height) - Math.floor(start.y) };
    const png = await page.screenshot({ clip, animations: "disabled" });
    files.set(shots[i + (mobile ? 2 : 0)], png);
  }
  await page.close();
}

async function check(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 960 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const url = route.request().url();
    const file = url.slice(site.length).split("?")[0] || "index.html";
    if (!url.startsWith(site) || !files.has(file)) {
      errors.push("Unknown asset " + url);
      return route.abort();
    }
    const types = { png: "image/png", js: "text/javascript", css: "text/css", html: "text/html" };
    return route.fulfill({ contentType: types[file.split(".").pop()], body: files.get(file) });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async value => { window.copied = value; } } });
  });
  await page.goto(site);
  assert.equal(await page.textContent("#version"), "v" + version);
  assert.equal(await page.textContent("#release-title"), title);
  const layout = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Overflow at " + width);
  await layout();
  await page.click('[data-copy="install-cmd"]');
  assert.equal(await page.evaluate(() => window.copied), "npm install secrat");
  for (const [i, id] of ["traffic", "security", "sdk", "docker", "demo"].entries()) {
    await page.locator('[aria-controls="' + id + '"]').press("Enter");
    await page.locator("#" + id).waitFor();
    assert.equal(await page.locator(".switch [aria-pressed=true]").count(), 2);
    if (i < 2) {
      const current = await page.locator("#" + id + " img").evaluate(async img => { await img.decode(); return img.currentSrc; });
      assert.equal(current.split("?")[0], site + shots[i + (width <= 700 ? 2 : 0)]);
      if (preview && (width === 1440 || width === 390)) {
        await page.locator("h1").click();
        await page.screenshot({ fullPage: true, path: join(preview, id + "-" + width + ".png") });
      }
    } else {
      await page.click(".snippets [data-copy]");
      assert.equal(await page.evaluate(() => window.copied), await page.textContent("#" + id + "-code"));
    }
    await layout();
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS preview, keyboard, copy and layout at " + width + "px");
}

if (live) {
  for (const shot of shots) files.set(shot, await readFile("docs/" + shot));
  for (const [path, expected] of files) {
    const url = new URL(path === "index.html" ? "./" : path, site);
    url.searchParams.set("verify", Date.now());
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    assert(res.ok && expected.equals(Buffer.from(await res.arrayBuffer())), path + " differs on GitHub Pages");
    console.log("PASS live " + path);
  }
} else {
  const chrome = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" };
  const browser = await chromium.launch({ ...chrome, args: ["--disable-gpu"] });
  try {
    if (refresh) {
      await capture(browser, false);
      await capture(browser, true);
    } else {
      for (const shot of shots) files.set(shot, await readFile("docs/" + shot));
    }
    // Reserve the correct aspect ratio before each desktop or mobile image loads.
    for (const shot of shots) {
      const png = files.get(shot);
      const size = ' width="' + png.readUInt32BE(16) + '" height="' + png.readUInt32BE(20) + '"';
      const link = (shot.includes("mobile") ? 'srcset' : 'src') + '="./' + shot + '"';
      assert(html.includes(link), "Missing dashboard preview " + link);
      const start = html.indexOf(link) + link.length;
      html = html.slice(0, start) + size + html.slice(start).replace(/^ width="\d+" height="\d+"/, "");
    }
    if (!refresh) assert(html === files.get("index.html").toString(), "Run npm run pages:refresh to update the release or images");
    files.set("index.html", Buffer.from(html));
    for (const width of [1440, 960, 720, 390, 320]) await check(browser, width);
    if (refresh) {
      for (const file of [...shots, "index.html"]) await writeFile("docs/" + file, files.get(file));
      console.log("Updated Secrat " + version + " and four dashboard previews");
    }
  } finally {
    await browser.close();
  }
}
