import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const host = "127.0.0.1";

async function checkApp(browser, name, project, port) {
  const { endpoint, apiKey, report } = project;
  const url = "http://" + host + ":" + port;
  const args = name === "next"
    ? [require.resolve("next/dist/bin/next"), "start", "-H", host, "-p", String(port)]
    : ["../shared/server.mjs"];
  const app = spawn(process.execPath, args, {
    cwd: new URL("../" + name + "/", import.meta.url),
    env: { ...process.env, PORT: String(port), SECRAT_ENDPOINT: endpoint, SECRAT_API_KEY: apiKey,
      NEXT_TELEMETRY_DISABLED: "1" },
    stdio: "inherit",
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10000);
  try {
    for (let i = 0; i < 100; i++) {
      if (app.exitCode !== null) throw new Error(name + " failed to start");
      try {
        // A HEAD request never counts as a page view.
        await fetch(url, { method: "HEAD" });
        break;
      } catch {
        await delay(100);
      }
    }
    const errors = [];
    const assets = [];
    const views = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (request.url().startsWith(endpoint) ||
          [request.url(), JSON.stringify(request.headers()), request.postData() ?? ""].some(s => s.includes(apiKey))) {
        errors.push("Browser exposed a project credential or contacted the monitor directly");
      }
      if (request.url() === url + "/api/secrat") views.push(request.method());
    });
    page.on("response", response => {
      if (["document", "script"].includes(response.request().resourceType())) {
        assets.push(response.text().then(text => !text.includes(apiKey)));
      }
    });
    await page.goto(url);
    const link = page.getByRole("link", { name: /Test navigation/ });
    await link.waitFor();
    assert.deepEqual(errors, []);
    const output = page.locator("output");
    for (const [label, expected] of [
      ["Successful login", "Login successful · 204"], ["Failed login", "Login failed · 401"],
      ["Try registration", "Registration allowed · 204"], ["Try as GPTBot", "Registration blocked · 403"],
    ]) {
      await page.getByRole("button", { name: label }).click();
      await output.getByText(expected, { exact: true }).waitFor();
    }
    await page.setViewportSize({ width: 360, height: 740 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await link.press("Enter");
    await page.getByRole("heading", { name: "Client-side navigation" }).waitFor();
    await page.getByRole("link", { name: /Back to scenarios/ }).click();
    await link.waitFor();

    // Exercise the real registration guard independently of the button fixture.
    const rejected = await fetch(url + "/api/register", { method: "POST", headers: { "user-agent": "GPTBot" } });
    assert.equal(rejected.status, 403);
    let data;
    for (let i = 0; i < 60; i++) {
      data = await report();
      if (data.events.length >= 8) break;
      await delay(100);
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(views, ["POST", "POST"]);
    assert.ok(assets.length > 1 && (await Promise.all(assets)).every(Boolean), "Key in client assets");
    assert.equal(data.traffic.total, 3);
    assert.deepEqual(data.events.filter(e => e.type === "pageview").map(e => e.source).sort(),
      ["browser", "browser", "server"]);
    assert.deepEqual(data.logins, { total: 2, success: 1, failure: 1, unknown: 0 });
    assert.deepEqual(data.registrations, { total: 3, allowed: 1, blocked: 2 });
    assert.equal(data.events.filter(e => e.agent === "GPTBot" && e.result === "blocked").length, 2);
    console.log("PASS " + name + ": 3 views, 2 logins, 3 decisions, no project key in browser");
  } finally {
    await page.close();
    if (app.exitCode === null && app.signalCode === null) {
      const exited = once(app, "exit");
      app.kill("SIGTERM");
      await exited;
    }
  }
}

async function checkDashboard(browser, endpoint, admin) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const selectProject = async name => {
    const option = page.locator("#project option").filter({ hasText: name + ".example.test" });
    await page.selectOption("#project", await option.getAttribute("value"));
  };
  const checkLayout = async name => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (name === "mobile") {
      assert.ok(await page.locator("#security-panel .scroll").evaluateAll(nodes =>
        nodes.every(node => node.scrollWidth <= node.clientWidth)));
    }
    if (process.env.SECRAT_DASHBOARD_PREVIEW) {
      await page.screenshot({ path: process.env.SECRAT_DASHBOARD_PREVIEW + "-" + name + ".png", fullPage: true });
    }
  };
  try {
    await page.goto(endpoint);
    await page.fill("#login-email", admin.email);
    await page.fill("#password", admin.password);
    await page.click("#auth-submit");
    await selectProject("dashboard");
    await page.locator("#alert-count").filter({ hasText: "1 open" }).waitFor();
    await page.locator("#traffic-view").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.locator("#security-data").waitFor();
    assert.equal(await page.textContent("#open-count"), "1");
    assert.equal(await page.textContent("#recoveries"), "1");
    assert.equal(await page.locator("#alerts tr").count(), 1);
    assert.match(await page.textContent("#alerts"), /100%75%/);
    assert.match(await page.textContent("#audit"), /Hidden/);
    assert.match(await page.textContent("#delivery"), /Callback/);
    assert.match(await page.textContent("#headers"), /x-content-type-options/);
    await page.selectOption("#alert-filter", "alerts");
    await page.locator("#project-name").click();
    assert.equal(await page.locator("#alerts tr").count(), 3);
    assert.match(await page.textContent("#alerts"), /Recovered/);
    await checkLayout("desktop");
    await page.selectOption("#decision-filter", "would");
    assert.equal(await page.locator("#decisions tr").count(), 1);
    assert.match(await page.textContent("#decisions"), /GPTBot.*Would block.*Agent rule/);
    await page.setViewportSize({ width: 360, height: 740 });
    await checkLayout("mobile");
    await page.selectOption("#decision-filter", "denied");
    assert.match(await page.textContent("#decisions"), /403/);
    await selectProject("angular");
    await page.locator("#security-empty").waitFor();
    assert.equal(await page.locator("#security-panel tbody tr").count(), 0);
    assert.equal(await page.locator("#alert-count").isVisible(), false);
    await selectProject("dashboard");
    await page.locator("#security-data").waitFor();
    assert.equal(await page.inputValue("#alert-filter"), "open");
    assert.equal(await page.inputValue("#decision-filter"), "");
    await page.route("**/report", route => route.fulfill({ status: 503, json: { error: "Test outage" } }), { times: 1 });
    await page.getByText("Offline · Showing stale data").waitFor();
    await page.locator("#status.live").waitFor();
    await page.click("#traffic-view");
    await page.locator("#traffic-panel").waitFor();
    assert.equal(await page.locator("#events tr").count(), 5);
    await page.click("#logout");
    await page.locator("#auth").waitFor();
    assert.equal(await page.locator("#security-panel tbody tr").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS Security dashboard on desktop and mobile, keyboard, filters, project switch, offline recovery and logout");
  } finally {
    await page.close();
  }
}

export async function checkExamples(project, freePort, endpoint, admin) {
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: "chrome" });
  try {
    for (const name of ["angular", "vue", "next"]) {
      await checkApp(browser, name, await project(name), await freePort());
    }
    await checkDashboard(browser, endpoint, admin);
  } finally {
    await browser.close();
  }
}
