import test from "node:test";
import assert from "node:assert/strict";
import { createSessionMetrics } from "../lib/metrics.js";
import { createGuard } from "../lib/guard.js";

const config = {
  warnAtEvents: 40000, compactAtEvents: 50000, compactHeapCeilingBytes: 2147483648,
  rolloverAtEvents: 60000, rolloverAtTurns: 250,
  emergency: { enabled: false, oldSpaceBytes: 2415919104, cgroupBytes: 3006477107, idleForMs: 300000, cooldownMs: 3600000, bootGraceMs: 900000 }
};

function setup(overrides = {}) {
  const metrics = createSessionMetrics({ now: () => 5000 });
  const host = overrides.host ?? { oldSpaceBytes: 1000, cgroupAnonBytes: 1000, psiSomeAvg10: 0, rssBytes: 1, heapUsedBytes: 1, errors: [] };
  const services = {
    listLiveSessions: () => [{ id: "live", seq: 39999, cwd: "/w" }],
    listAgents: () => [{ id: "live", status: "idle" }],
    listStoredSessions: async () => [],
    statSession: async () => undefined,
    ...overrides.services
  };
  const guard = createGuard({ config, metrics, collectHost: async () => host, services, now: () => 5000, logger: { warn() {} } });
  return { guard, metrics };
}

test("live session uses seq as events and reports warn", async () => {
  const { guard } = setup();
  await guard.tick();
  const row = guard.snapshot().sessions.find((s) => s.id === "live");
  assert.equal(row.events, 40000);
  assert.equal(row.turns, 0);
  assert.equal(row.level, "warn");
  assert.equal(row.live, true);
});

test("cold stored session appears without being opened", async () => {
  const { guard } = setup({ services: {
    listLiveSessions: () => [],
    listAgents: () => [],
    listStoredSessions: async () => [{ header: { id: "cold", cwd: "/w" }, sizeBytes: 137400976 }],
    statSession: async () => undefined
  }});
  await guard.tick();
  const row = guard.snapshot().sessions.find((s) => s.id === "cold");
  assert.equal(row.live, false);
  assert.equal(row.events, null);
  assert.equal(row.sizeBytes, 137400976);
});

test("late persistence service is picked up on a later tick", async () => {
  let available = false;
  const { guard } = setup({ services: {
    listLiveSessions: () => [],
    listAgents: () => [],
    listStoredSessions: async () => available ? [{ header: { id: "late", cwd: "/w" }, sizeBytes: 10 }] : [],
    statSession: async () => undefined
  }});
  await guard.tick();
  assert.equal(guard.snapshot().sessions.length, 0);
  available = true;
  await guard.tick();
  assert.equal(guard.snapshot().sessions.some((s) => s.id === "late"), true);
});

test("snapshot never contains event payload text", async () => {
  const { guard, metrics } = setup();
  metrics.noteEvent("live", { seq: 60000, type: "tool/result", data: { text: "SECRET" } });
  await guard.tick();
  assert.equal(JSON.stringify(guard.snapshot()).includes("SECRET"), false);
});

test("overlapping ticks do not overlap host collection", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let active = 0;
  let max = 0;
  const metrics = createSessionMetrics({ now: () => 5000 });
  const guard = createGuard({
    config,
    metrics,
    services: {
      listLiveSessions: () => [],
      listAgents: () => [],
      listStoredSessions: async () => [],
      statSession: async () => undefined
    },
    collectHost: async () => {
      active += 1;
      max = Math.max(max, active);
      await gate;
      active -= 1;
      return { oldSpaceBytes: 1, cgroupAnonBytes: 1 };
    },
    now: () => 5000,
    logger: { warn() {} }
  });
  const first = guard.tick();
  await new Promise((resolve) => setImmediate(resolve));
  const second = guard.tick();
  release();
  await Promise.all([first, second]);
  assert.equal(max, 1);
});
