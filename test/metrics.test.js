import test from "node:test";
import assert from "node:assert/strict";
import { createSessionMetrics } from "../lib/metrics.js";

test("seeds a resumed session from seq without inventing turns", () => {
  const m = createSessionMetrics({ now: () => 1000 });
  m.upsert("s1", { seq: 63240, cwd: "/home/ova", live: true });
  assert.equal(m.get("s1").events, 63241);
  assert.equal(m.get("s1").turns, 0);
  assert.equal(m.get("s1").lastEventAt, 1000);
});

test("event seq is authoritative and turn/start increments turns", () => {
  const m = createSessionMetrics({ now: () => 2000 });
  m.noteEvent("s1", { seq: 0, type: "turn/start" });
  m.noteEvent("s1", { seq: 5, type: "assistant/message" });
  assert.equal(m.get("s1").events, 6);
  assert.equal(m.get("s1").turns, 1);
  assert.equal(m.get("s1").lastEventAt, 2000);
});

test("event payloads are not retained", () => {
  const m = createSessionMetrics({ now: () => 3000 });
  m.noteEvent("s1", { seq: 7, type: "tool/result", data: { text: "SECRET-PAYLOAD" } });
  assert.equal(JSON.stringify(m.snapshot()).includes("SECRET-PAYLOAD"), false);
});

test("agent status and size are primitive fields; remove drops the row", () => {
  const m = createSessionMetrics({ now: () => 4000 });
  m.upsert("s1", { seq: 2, cwd: "/w", live: true });
  m.noteAgentStatus("s1", "running");
  m.noteSize("s1", 12345);
  assert.equal(m.get("s1").agentStatus, "running");
  assert.equal(m.get("s1").sizeBytes, 12345);
  m.remove("s1");
  assert.equal(m.get("s1"), undefined);
  assert.deepEqual(m.snapshot(), []);
});

test("cold session can mark events unknown instead of one", () => {
  const m = createSessionMetrics({ now: () => 5000 });
  m.upsert("cold", { events: null, live: false });
  assert.equal(m.get("cold").events, null);
  assert.equal(m.get("cold").seq, -1);
});
