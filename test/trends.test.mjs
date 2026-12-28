import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createSecrat } from "secrat";

const request = agent => ({ headers: { "user-agent": agent } });

test("trends are opt-in and leave the legacy report shape unchanged", () => {
  const basic = createSecrat();
  assert.equal(basic.trends(), null);
  const monitor = createRequire(import.meta.url)("secrat").createSecrat({ trends: true });
  assert.deepEqual(Object.keys(monitor.report()), Object.keys(basic.report()));
  assert.throws(() => monitor.trends("year"), TypeError);
  assert.equal(monitor.trends().buckets.length, 24);
});

for (const [period, limit, boundary, previous, expires] of [
  ["hour", 24, "2025-01-01T00:00Z", "2024-12-31T23:00Z", "2025-01-01T23:00Z"],
  ["day", 30, "2024-03-01", "2024-02-29", "2024-03-30"],
  ["week", 12, "2024-12-30", "2024-12-23", "2025-03-17"],
  ["month", 12, "2025-01-01", "2024-12-01", "2025-12-01"],
]) {
  test(`${period}: UTC boundary, empty intervals, idle expiry and slot reuse`, () => {
    let time = Date.parse(boundary) - 1;
    const monitor = createSecrat({ trends: true, now: () => time });
    monitor.page(request("GPTBot"));
    time++;
    monitor.page(request("Chrome/132"));
    const { since, buckets } = monitor.trends(period);
    assert.equal(buckets.length, limit);
    assert.equal(since, new Date(time - 1).toISOString());
    assert.equal(buckets.at(-2).start, new Date(previous).toISOString());
    assert.equal(buckets.at(-2).traffic.ai, 1);
    assert.equal(buckets.at(-1).start, new Date(boundary).toISOString());
    assert.equal(buckets.at(-1).traffic.human, 1);
    assert.ok(buckets.slice(0, -2).every(b => b.traffic.total === 0));

    time = Date.parse(expires);
    const expired = monitor.trends(period);
    assert.equal(expired.since, new Date(boundary).toISOString());
    assert.equal(expired.buckets[0].traffic.human, 1);
    assert.deepEqual(expired.agents, []);
    monitor.page(request("ClaudeBot"));
    assert.equal(monitor.trends(period).buckets.at(-1).traffic.total, 1);
    assert.equal(monitor.report().traffic.total, 3);
  });
}

for (const historyLimit of [0, 2]) {
  test(`trend totals and AI activity are independent of historyLimit=${historyLimit}`, () => {
    let time = Date.parse("2024-12-31T23:59:59Z");
    const custom = request("not-a-real-agent secret");
    const monitor = createSecrat({ trends: true, historyLimit, now: () => time, isAI: r => r === custom });
    monitor.page(request("secret GPTBot/1"));
    monitor.recordLogin(request("Claude-User"), "success");
    monitor.checkRegistration(custom);
    time += 2000;
    monitor.page(request("GPTBot"));
    monitor.page(custom);
    monitor.recordLogin(request("Chrome/132"), "unknown");
    monitor.recordLogin(request("GPTBot"), "failure");
    monitor.checkRegistration(request("Chrome/132"));
    assert.equal(monitor.events().length, historyLimit);
    for (const period of ["hour", "day", "week", "month"]) {
      const { buckets, agents } = monitor.trends(period);
      for (const group of ["traffic", "logins", "registrations"]) {
        for (const [key, total] of Object.entries(monitor.report()[group])) {
          assert.equal(buckets.reduce((sum, bucket) => sum + bucket[group][key], 0), total);
        }
      }
      assert.equal(agents.reduce((sum, a) => sum + a.views, 0), monitor.report().traffic.ai);
      assert.deepEqual(agents.find(a => a.agent === "GPTBot"), {
        agent: "GPTBot", provider: "OpenAI", purpose: "crawler", views: 2, logins: 1, registrations: 0,
      });
      assert.equal(agents.find(a => a.provider === "Anthropic").purpose, "user-initiated");
      assert.equal(agents.find(a => a.agent === "Unattributed").registrations, 1);
      assert.ok(!JSON.stringify(agents).includes("secret"));
      agents[0].views = 900;
      buckets.at(-1).traffic.total = 900;
      assert.ok(monitor.trends(period).agents[0].views < 900);
      assert.equal(monitor.trends(period).buckets.at(-1).traffic.total, period === "week" ? 3 : 2);
    }
  });
}
