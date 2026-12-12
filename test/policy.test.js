import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSession, evaluateHost } from "../lib/policy.js";

const config = {
  warnAtEvents: 40000,
  compactAtEvents: 50000,
  compactHeapCeilingBytes: 2147483648,
  rolloverAtEvents: 60000,
  rolloverAtTurns: 250,
  emergency: {
    enabled: false,
    oldSpaceBytes: 2415919104,
    cgroupBytes: 3006477107,
    idleForMs: 300000,
    cooldownMs: 3600000,
    bootGraceMs: 900000
  }
};

test("rollover takes precedence over compact, and running agent cannot act", () => {
  const session = { events: 63240, turns: 312, agentStatus: "running", lastEventAt: 1000 };
  const value = evaluateSession({ session, host: { oldSpaceBytes: 1 }, config, now: 2000 });
  assert.equal(value.level, "rollover");
  assert.equal(value.canAct, false);
});

test("compact requires old_space below the ceiling", () => {
  const session = { events: 50000, turns: 10, agentStatus: "idle" };
  assert.equal(evaluateSession({ session, host: { oldSpaceBytes: 2_200_000_000 }, config, now: 0 }).level, "warn");
  assert.equal(evaluateSession({ session, host: { oldSpaceBytes: 2_000_000_000 }, config, now: 0 }).level, "compact");
});

test("warn threshold and ok boundary are exact", () => {
  const session = { events: 40000, turns: 0, agentStatus: "idle" };
  assert.equal(evaluateSession({ session, host: {}, config, now: 0 }).level, "warn");
  assert.equal(evaluateSession({ session: { ...session, events: 39999 }, host: {}, config, now: 0 }).level, "ok");
});

test("host emergency requires enabled, idle, boot grace, and cooldown", () => {
  const base = { oldSpaceBytes: 2_500_000_000, cgroupAnonBytes: 1 };
  assert.equal(evaluateHost({ host: base, config, now: 1_000_000, allIdle: true, lastEventAt: 0, bootAt: 0 }).level, "high");
  const enabled = { ...config, emergency: { ...config.emergency, enabled: true } };
  assert.equal(evaluateHost({ host: base, config: enabled, now: 100_000, allIdle: true, lastEventAt: 0, bootAt: 90_000 }).level, "high");
  assert.equal(evaluateHost({ host: base, config: enabled, now: 1_000_000, allIdle: false, lastEventAt: 999_000, bootAt: 0 }).level, "high");
  assert.equal(evaluateHost({ host: base, config: enabled, now: 1_000_000, allIdle: true, lastEventAt: 900_000, bootAt: 0 }).level, "high");
  assert.equal(evaluateHost({ host: base, config: enabled, now: 1_000_000, allIdle: true, lastEventAt: 600_000, bootAt: 0, state: { lastEmergencyAt: 999_000 } }).level, "high");
  assert.equal(evaluateHost({ host: base, config: enabled, now: 1_000_000, allIdle: true, lastEventAt: 600_000, bootAt: 0 }).level, "emergency");
});
