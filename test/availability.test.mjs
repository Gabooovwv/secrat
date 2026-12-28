import test from "node:test";
import assert from "node:assert/strict";
import { createSecrat } from "secrat";

const iso = ms => new Date(ms).toISOString();

test("availability is opt-in and limited to configured service names and health results", () => {
  const disabled = createSecrat();
  assert.deepEqual(disabled.availabilityReport(), []);
  assert.throws(() => disabled.recordHealth("db", "up"), RangeError);
  for (const services of ["db", [1], ["db", "db"], [""], ["db?secret"], ["x".repeat(65)]]) {
    assert.throws(() => createSecrat({ services }), TypeError);
  }
  for (const healthMaxGapMs of [0, -1, Infinity, 1.5]) {
    assert.throws(() => createSecrat({ healthMaxGapMs, services: ["db"] }), RangeError);
  }

  const services = ["db"];
  const monitor = createSecrat({ services, now: () => 0 });
  services.push("other");
  assert.throws(() => monitor.recordHealth("other", "down"), RangeError);
  assert.throws(() => monitor.recordHealth("db", "error"), TypeError);
  assert.deepEqual(monitor.availabilityReport(), [{
    service: "db", status: "missing", lastCheckAt: null, lastResult: null,
    downSince: null, lastRecoveryAt: null, downtimeMs: 0,
  }]);
});

test("repeated failures extend an outage; only the first successful check records recovery", () => {
  let time = 0;
  const monitor = createSecrat({ services: ["db", "api"], now: () => time, historyLimit: 0 });
  monitor.recordHealth("db", "down");
  time = 50;
  monitor.recordHealth("db", "down");
  time = 75;
  const [db, api] = monitor.availabilityReport();
  assert.deepEqual(db, {
    service: "db", status: "down", lastCheckAt: iso(50), lastResult: "down",
    downSince: iso(0), lastRecoveryAt: null, downtimeMs: 75,
  });
  assert.equal(api.status, "missing");
  db.downtimeMs = 0;
  assert.equal(monitor.availabilityReport()[0].downtimeMs, 75);

  time = 100;
  monitor.recordHealth("db", "up");
  time = 150;
  monitor.recordHealth("db", "up");
  assert.deepEqual(monitor.availabilityReport()[0], {
    service: "db", status: "up", lastCheckAt: iso(150), lastResult: "up",
    downSince: null, lastRecoveryAt: iso(100), downtimeMs: 100,
  });
  monitor.recordHealth("db", "down");
  time = 160;
  assert.equal(monitor.availabilityReport()[0].downtimeMs, 110);
  assert.equal(monitor.availabilityReport()[0].lastRecoveryAt, iso(100));
});

test("stale checks retain the last observation without counting the missing interval", () => {
  let time = 0;
  const monitor = createSecrat({ services: ["db", "api"], now: () => time, healthMaxGapMs: 100 });
  monitor.recordHealth("db", "down");
  monitor.recordHealth("api", "up");
  time = 100;
  assert.deepEqual(monitor.availabilityReport().map(row => row.status), ["down", "up"]);
  time = 101;
  const [db, api] = monitor.availabilityReport();
  assert.deepEqual(db, {
    service: "db", status: "stale", lastCheckAt: iso(0), lastResult: "down",
    downSince: null, lastRecoveryAt: null, downtimeMs: 100,
  });
  assert.equal(api.status, "stale");
  assert.equal(api.downtimeMs, 0);

  time = 500;
  monitor.recordHealth("db", "up");
  assert.equal(monitor.availabilityReport()[0].lastRecoveryAt, null);
  monitor.recordHealth("db", "down");
  time = 800;
  monitor.recordHealth("db", "down");
  assert.equal(monitor.availabilityReport()[0].downSince, iso(800));
  time = 900;
  monitor.recordHealth("db", "up");
  assert.equal(monitor.availabilityReport()[0].downtimeMs, 300);
  assert.equal(monitor.availabilityReport()[0].lastRecoveryAt, iso(900));
});

test("the default observation expires after two minutes", () => {
  let time = 0;
  const monitor = createSecrat({ services: ["db"], now: () => time });
  monitor.recordHealth("db", "down");
  time = 120_001;
  const [db] = monitor.availabilityReport();
  assert.equal(db.status, "stale");
  assert.equal(db.downtimeMs, 120_000);
});
