import test from "node:test";
import assert from "node:assert/strict";
import { createPlugin } from "../lib/plugin.js";

function fakeCtx() {
  const listeners = [];
  const effects = [];
  const web = { register() { return () => {}; } };
  return {
    listeners, effects,
    on(name, fn) { listeners.push({ name, fn }); return () => {}; },
    effect(fn) { const cleanup = fn(); effects.push(cleanup); return () => {}; },
    inject(names, cb) {
      if (!names.includes("webServer")) return;
      cb({ webServer: web, get(name) { return name === "webServer" ? web : undefined; } });
    },
    get(name) { return name === "webServer" ? web : undefined; },
    logger: { warn() {}, error() {} }
  };
}

test("apply wires listeners, interval, and routes; dispose clears them", async () => {
  const ctx = fakeCtx();
  let tickCount = 0;
  let intervalFn;
  let cleared = false;
  const plugin = createPlugin({
    setIntervalFn: (fn) => { intervalFn = fn; return 1; },
    clearIntervalFn: () => { cleared = true; },
    metrics: { noteEvent() {}, noteAgentStatus() {}, noteSize() {}, remove() {}, upsert() {}, snapshot() { return []; }, get() {} },
    guard: { tick: async () => { tickCount++; }, snapshot: () => ({}) },
    readPanel: async () => "panel"
  });
  const config = { sampleIntervalMs: 1000, warnAtEvents: 1 };
  plugin.apply(ctx, config);
  assert.equal(ctx.listeners.some((l) => l.name === "session/event"), true);
  intervalFn();
  await Promise.resolve();
  assert.equal(tickCount, 1);
  for (const cleanup of ctx.effects) if (typeof cleanup === "function") cleanup();
  assert.equal(cleared, true);
});
