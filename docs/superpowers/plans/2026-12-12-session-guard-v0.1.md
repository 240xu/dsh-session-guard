# DSH Session Guard v0.1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the read-only observability release of `@240xu/dsh-session-guard`: per-session event/size/status metrics, host old-space/cgroup/PSI metrics, and a loopback-only panel that shows which sessions are approaching the danger thresholds.

**Architecture:** A small cordis plugin with pure, testable modules: `metrics` (session counters), `host` (V8/cgroup/PSI parsing), `policy` (threshold evaluation), `guard` (tick orchestration), `routes` (HTTP + trust gate), and `plugin` (cordis wiring). v0.1 performs **no actions** other than reading services and registering listeners; no writes to session files, no compaction, no rollover, no restart.

**Tech Stack:** Node >= 24, ESM, cordis, `@deepseek-ai/schemastery` (provided by the dsh profile tree at runtime), `node:test`, `node:assert/strict`. No new npm runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-12-session-guard-design.md`

## Scope

This plan implements **v0.1 (observability only)** from the spec. v0.2 (auto-compact), v0.3 (budget/rollover), and v0.4 (emergency self-heal) will get separate implementation plans after v0.1 is installed and observed for 24 hours. Do not add those actions in this plan.

## Global Constraints

- Package name: `@240xu/dsh-session-guard`; version `0.1.0`; license MIT.
- Node engine: `>=24`; ESM (`"type": "module"`).
- No new runtime dependencies. `@deepseek-ai/schemastery` is imported only by `lib/index.js` and resolved from the dsh profile tree at runtime, matching `@240xu/dsh-session-lazy-view`.
- The plugin must never retain `session`, `agent`, `event`, message, or Buffer objects. Only primitive counters/timestamps/strings may be stored.
- The plugin is read-only in v0.1: no deletion, no archive, no compact, no rollover, no restart, no writes under `~/.dsh/sessions`.
- HTTP panel is loopback-only: `Host` must be a loopback address; cross-site requests are rejected; state-changing methods are rejected in v0.1.
- All tests run with `node --test "test/*.test.js"`.
- Do not run installs or builds inside the `dsh-web` cgroup; use a separate shell/`systemd-run --scope` when installing on wuming.
- Default config values are exactly the spec defaults: `autoCompact=false`, `rolloverMode=suggest`, `emergency.enabled=false`, `archiveAfterRollover=true`, `restartAfterRollover=false`.

## Review Focus

These are the inputs/failure modes most likely to bite a user of v0.1, and each is pinned to a test below.

1. **Resumed sessions have `seq` but no published seed events.** A restored 63k-event session may show `turns=0` if the guard only counts `turn/start` events. The guard must use `session.seq` as the event-count source and must not treat a low turn count as safe. Test in Task 5.
2. **Cold sessions are invisible to `ctx.sessions.list()`.** An unopened 63k-event session must still appear via `sessionPersistence.list()` with its `sizeBytes`; otherwise the panel under-reports the danger. Test in Task 5.
3. **Services can mount late.** `webServer`/`sessionPersistence` may not exist at apply time; the plugin must recover on a later tick instead of disabling itself forever. Test in Task 5 and Task 7.
4. **cgroup `memory.current` includes page cache.** Using it would false-trigger on file cache; host stats must use `memory.stat` `anon` and V8 `old_space` instead. Test in Task 3 and Task 4.
5. **The panel is reachable through the public nginx `Host`.** A request with `Host: dsh.sepic.space` or a cross-site `Origin` must be rejected with 403, and the JSON response must never contain message text. Test in Task 6.

---

### Task 1: Scaffold the package and manifest

**Files:**
- Create: `package.json`
- Create: `cordis.patch.yml`
- Create: `.gitignore`
- Create: `lib/index.js`
- Create: `lib/plugin.js`
- Create: `test/manifest.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: package manifest fields (`name`, `version`, `type`, `main`, `exports`, `engines`, `dsh.bundle.patch`, `scripts.test`); `lib/plugin.js` exports `name`, `inject`, `createPlugin`; `lib/index.js` re-exports the same surface.

- [ ] **Step 1: Write the failing manifest test**

```js
// test/manifest.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);

test("package manifest is installable as a dsh bundle", async () => {
  const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  assert.equal(pkg.name, "@240xu/dsh-session-guard");
  assert.equal(pkg.version, "0.1.0");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.engines.node, ">=24");
  assert.equal(pkg.dsh.bundle.patch, "./cordis.patch.yml");
  assert.equal(pkg.scripts.test, 'node --test "test/*.test.js"');
});

test("plugin module exports the cordis surface without schemastery", async () => {
  const mod = await import(new URL("lib/plugin.js", root));
  assert.equal(mod.name, "dsh-session-guard");
  assert.deepEqual(mod.inject, []);
  assert.equal(typeof mod.createPlugin, "function");
});

test("bundle patch inserts the plugin entry", async () => {
  const patch = await readFile(new URL("cordis.patch.yml", root), "utf8");
  assert.match(patch, /id: dsh-session-guard/);
  assert.match(patch, /@240xu\/dsh-session-guard/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test test/manifest.test.js`
Expected: FAIL with `ENOENT` for `package.json` (or import failure for `lib/plugin.js`).

- [ ] **Step 3: Create the scaffold files**

`package.json`:

```json
{
  "name": "@240xu/dsh-session-guard",
  "version": "0.1.0",
  "description": "Read-only observability plugin for dsh-web session memory and host pressure.",
  "type": "module",
  "main": "lib/index.js",
  "exports": {
    ".": { "default": "./lib/index.js" },
    "./package.json": "./package.json"
  },
  "engines": { "node": ">=24" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "files": ["lib", "cordis.patch.yml", "README.md", "package.json"],
  "scripts": { "test": "node --test \"test/*.test.js\"" },
  "license": "MIT",
  "repository": { "type": "git", "url": "git+https://github.com/240xu/dsh-session-guard.git" }
}
```

`cordis.patch.yml`:

```yaml
- insert:
    - id: dsh-session-guard
      name: '@240xu/dsh-session-guard'
```

`lib/plugin.js` (placeholder; Task 7 replaces it with the real wiring):

```js
export const name = "dsh-session-guard";
export const inject = [];
export function createPlugin() {
  return { name, inject, apply() {} };
}
```

`lib/index.js` (placeholder; Task 7 adds the schemastery Config):

```js
export { name, inject } from "./plugin.js";
export function apply() {}
```

`.gitignore`:

```
node_modules/
*.tgz
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test test/manifest.test.js`
Expected: 3 tests pass.

- [ ] **Step 5: Commit**

```bash
git add package.json cordis.patch.yml .gitignore lib/index.js lib/plugin.js test/manifest.test.js
git commit -m "chore: scaffold dsh-session-guard package"
```

---

### Task 2: Session metrics with no event retention

**Files:**
- Create: `lib/metrics.js`
- Create: `test/metrics.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `createSessionMetrics({ now = Date.now } = {}) -> Metrics`
  - `Metrics.upsert(id, patch)` where `patch` may contain `{ seq, cwd, agentStatus, live }`
  - `Metrics.noteEvent(id, event)`
  - `Metrics.noteAgentStatus(id, status)`
  - `Metrics.noteSize(id, sizeBytes)`
  - `Metrics.remove(id)`
  - `Metrics.get(id) -> session | undefined`
  - `Metrics.snapshot() -> Array<{ id, seq, events, turns, lastEventAt, cwd, agentStatus, sizeBytes, live }>`

- [ ] **Step 1: Write the failing metrics test**

```js
// test/metrics.test.js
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test test/metrics.test.js`
Expected: FAIL with `Cannot find module '../lib/metrics.js'`.

- [ ] **Step 3: Implement `lib/metrics.js`**

```js
export function createSessionMetrics({ now = Date.now } = {}) {
  const sessions = new Map();

  function ensure(id) {
    let row = sessions.get(id);
    if (row === undefined) {
      row = { id, seq: -1, events: 0, turns: 0, lastEventAt: now(), cwd: undefined, agentStatus: "unknown", sizeBytes: 0, live: false };
      sessions.set(id, row);
    }
    return row;
  }

  return {
    upsert(id, patch = {}) {
      const row = ensure(id);
      if (typeof patch.seq === "number") { row.seq = patch.seq; row.events = patch.seq + 1; }
      if (typeof patch.cwd === "string") row.cwd = patch.cwd;
      if (typeof patch.agentStatus === "string") row.agentStatus = patch.agentStatus;
      if (typeof patch.live === "boolean") row.live = patch.live;
    },
    noteEvent(id, event) {
      const row = ensure(id);
      if (typeof event?.seq === "number") { row.seq = event.seq; row.events = event.seq + 1; }
      else row.events += 1;
      row.lastEventAt = now();
      if (event?.type === "turn/start") row.turns += 1;
    },
    noteAgentStatus(id, status) {
      ensure(id).agentStatus = String(status);
    },
    noteSize(id, sizeBytes) {
      if (Number.isFinite(sizeBytes)) ensure(id).sizeBytes = sizeBytes;
    },
    remove(id) { sessions.delete(id); },
    get(id) { return sessions.get(id); },
    snapshot() {
      return [...sessions.values()].map((row) => ({ ...row }));
    }
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test test/metrics.test.js`
Expected: 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add lib/metrics.js test/metrics.test.js
git commit -m "feat: add non-retaining session metrics"
```

---

### Task 3: Host stats from V8, cgroup anon, and PSI

**Files:**
- Create: `lib/host.js`
- Create: `test/host.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `parseMemoryStat(text) -> { anonBytes: number|null, fileBytes: number|null }`
  - `parsePsi(text) -> { someAvg10: number|null, someAvg60: number|null, someAvg300: number|null }`
  - `parseSelfCgroup(text) -> string|null` (for `0::/path` lines)
  - `collectHostStats(options = {}) -> Promise<{ oldSpaceBytes, heapUsedBytes, rssBytes, cgroupAnonBytes, psiSomeAvg10, errors }>`
  - Options: `readText(path)`, `heapSpaces()`, `memoryUsage()`, `cgroupPath`, `cgroupRoot`, `pressurePath`, `selfCgroupPath`.

- [ ] **Step 1: Write the failing host test**

```js
// test/host.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { parseMemoryStat, parsePsi, parseSelfCgroup, collectHostStats } from "../lib/host.js";

test("parses cgroup v2 memory.stat anon and file", () => {
  const value = parseMemoryStat("anon 3145728000\nfile 123456\ninactive_file 99\n");
  assert.equal(value.anonBytes, 3145728000);
  assert.equal(value.fileBytes, 123456);
});

test("parses PSI some averages", () => {
  const value = parsePsi("some avg10=12.34 avg60=5.00 avg300=1.25 total=999\nfull avg10=0.00\n");
  assert.equal(value.someAvg10, 12.34);
  assert.equal(value.someAvg60, 5);
  assert.equal(value.someAvg300, 1.25);
});

test("parses the current cgroup path from /proc/self/cgroup", () => {
  assert.equal(parseSelfCgroup("0::/system.slice/dsh-web.service\n"), "/system.slice/dsh-web.service");
  assert.equal(parseSelfCgroup("garbage\n"), null);
});

test("collects old_space, rss, anon and PSI without throwing", async () => {
  const files = {
    "/sys/fs/cgroup/system.slice/dsh-web.service/memory.stat": "anon 2415919104\nfile 10\n",
    "/proc/pressure/memory": "some avg10=3.50 avg60=2.00 avg300=1.00 total=1\n"
  };
  const value = await collectHostStats({
    readText: async (path) => files[path] ?? "",
    heapSpaces: () => [{ name: "old_space", used_size: 2300000000 }, { name: "new_space", used_size: 1 }],
    memoryUsage: () => ({ rss: 2500000000 }),
    cgroupPath: "/system.slice/dsh-web.service",
    cgroupRoot: "/sys/fs/cgroup",
    pressurePath: "/proc/pressure/memory"
  });
  assert.equal(value.oldSpaceBytes, 2300000000);
  assert.equal(value.rssBytes, 2500000000);
  assert.equal(value.cgroupAnonBytes, 2415919104);
  assert.equal(value.psiSomeAvg10, 3.5);
  assert.deepEqual(value.errors, []);
});

test("missing cgroup/PSI files are reported, not thrown", async () => {
  const value = await collectHostStats({
    readText: async () => { throw new Error("ENOENT"); },
    heapSpaces: () => [],
    memoryUsage: () => ({ rss: 1 }),
    cgroupPath: "/missing",
    cgroupRoot: "/sys/fs/cgroup",
    pressurePath: "/proc/pressure/memory"
  });
  assert.equal(value.cgroupAnonBytes, null);
  assert.equal(value.psiSomeAvg10, null);
  assert.equal(value.errors.length, 2);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test test/host.test.js`
Expected: FAIL with `Cannot find module '../lib/host.js'`.

- [ ] **Step 3: Implement `lib/host.js`**

Implementation notes:
- `parseMemoryStat` and `parsePsi` split lines on whitespace; first token is the key; second is the numeric value.
- `parseSelfCgroup` takes the last `0::` line and returns the path; otherwise `null`.
- `collectHostStats` reads `memory.stat` at `join(cgroupRoot, cgroupPath ?? parseSelfCgroup(await readText(selfCgroupPath)))`; catches each read separately and pushes a message into `errors`.
- `oldSpaceBytes` comes from the `old_space` entry of `heapSpaces()`; `rssBytes` from `memoryUsage().rss`; `heapUsedBytes` from `heapSpaces().reduce((sum, s) => sum + s.used_size, 0)` (or `memoryUsage().heapUsed` if you prefer; use the sum for testability).
- Never throw from `collectHostStats`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test test/host.test.js`
Expected: 5 tests pass.

- [ ] **Step 5: Commit**

```bash
git add lib/host.js test/host.test.js
git commit -m "feat: collect V8 old-space and cgroup anon host stats"
```

---

### Task 4: Threshold policy for session and host levels

**Files:**
- Create: `lib/policy.js`
- Create: `test/policy.test.js`

**Interfaces:**
- Consumes: session/host snapshots from Tasks 2–3.
- Produces:
  - `evaluateSession({ session, host, config, state = {}, now = Date.now() }) -> { level: "ok"|"warn"|"compact"|"rollover", canAct: boolean, reason: string }`
  - `evaluateHost({ host, config, state = {}, now = Date.now(), allIdle, lastEventAt, bootAt }) -> { level: "ok"|"high"|"emergency", reason: string }`

- [ ] **Step 1: Write the failing policy test**

```js
// test/policy.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSession, evaluateHost } from "../lib/policy.js";

const config = {
  warnAtEvents: 40000,
  compactAtEvents: 50000,
  compactHeapCeilingBytes: 2147483648,
  rolloverAtEvents: 60000,
  rolloverAtTurns: 250,
  emergency: { enabled: false, oldSpaceBytes: 2415919104, cgroupBytes: 3006477107, idleForMs: 300000, cooldownMs: 3600000, bootGraceMs: 900000 }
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
  assert.equal(evaluateHost({ host: base, config: enabled, now: 1_000_000, allIdle: true, lastEventAt: 600_000, bootAt: 0, state: { lastEmergencyAt: 0 } }).level, "emergency");
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test test/policy.test.js`
Expected: FAIL with `Cannot find module '../lib/policy.js'`.

- [ ] **Step 3: Implement `lib/policy.js`**

Rules:
- Session: `rollover` if `events >= rolloverAtEvents` or `turns >= rolloverAtTurns`; `canAct = agentStatus !== "running"`.
- `compact` if `events >= compactAtEvents` and `(host.oldSpaceBytes ?? 0) < compactHeapCeilingBytes`; not reached when the session is already at rollover.
- `warn` if `events >= warnAtEvents`.
- Host: if emergency disabled → `high` when over either threshold, else `ok`; when enabled, `emergency` only if `allIdle`, `now - lastEventAt >= idleForMs`, `now - bootAt >= bootGraceMs`, and `now - (state.lastEmergencyAt ?? -Infinity) >= cooldownMs`; else `high`/`ok`.
- Keep reasons short and stable strings (e.g. `"events 63240 >= rolloverAtEvents 60000"`).

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test test/policy.test.js`
Expected: 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add lib/policy.js test/policy.test.js
git commit -m "feat: add session and host threshold policy"
```

---

### Task 5: Guard tick orchestration (read-only)

**Files:**
- Create: `lib/guard.js`
- Create: `test/guard.test.js`

**Interfaces:**
- Consumes: `Metrics.snapshot`, `evaluateSession`, `evaluateHost`, `collectHostStats`.
- Produces:
  - `createGuard({ config, metrics, collectHost, services, now = Date.now, logger = console }) -> { tick(), snapshot() }`
  - `services` shape: `{ listLiveSessions(), listAgents(), listStoredSessions(), statSession(id) }`, each optional and feature-detected.
  - `snapshot()` -> `{ bootAt, lastTickAt, host, sessions, warnings }`.

- [ ] **Step 1: Write the failing guard test**

```js
// test/guard.test.js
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test test/guard.test.js`
Expected: FAIL with `Cannot find module '../lib/guard.js'`.

- [ ] **Step 3: Implement `lib/guard.js`**

Implementation notes:
- `tick()` awaits `collectHost()`, then calls each optional service inside `try/catch`; service failure becomes a warning, not a thrown tick.
- Seed live sessions with `metrics.upsert(id, { seq, cwd, live: true })`; note agent status; note sizes from `statSession(id)` or from a matching stored row.
- Add cold stored sessions with `metrics.upsert(id, { seq: 0, cwd, live: false })`; **do not** read their logs.
- Evaluate each session with `evaluateSession` and the host; store a copied plain row in `state.sessions`.
- `state.warnings` collects service errors and policy levels; never store payloads.
- `snapshot()` returns copies.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test test/guard.test.js`
Expected: 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add lib/guard.js test/guard.test.js
git commit -m "feat: orchestrate read-only guard ticks"
```

---

### Task 6: Loopback-only routes and minimal panel

**Files:**
- Create: `lib/routes.js`
- Create: `lib/panel.html`
- Create: `test/routes.test.js`

**Interfaces:**
- Produces:
  - `isTrustedApiRequest(headers) -> boolean`
  - `createSessionGuardHandler({ getState, readPanel }) -> (req, res) => Promise<void>`
  - `registerSessionGuardRoutes(webServer, { getState, readPanel }) -> () => void`
- `webServer.register` shape: `{ kind: "prefix", path: "/sessionguard", handler }`, returns an optional disposer.

- [ ] **Step 1: Write the failing routes test**

```js
// test/routes.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { isTrustedApiRequest, createSessionGuardHandler } from "../lib/routes.js";

test("trust gate rejects public Host and cross-site requests", () => {
  assert.equal(isTrustedApiRequest({ host: "dsh.sepic.space" }), false);
  assert.equal(isTrustedApiRequest({ host: "127.0.0.1:3080" }), true);
  assert.equal(isTrustedApiRequest({ host: "localhost:3080", "sec-fetch-site": "cross-site" }), false);
  assert.equal(isTrustedApiRequest({ host: "127.0.0.1:3080", origin: "https://dsh.sepic.space" }), false);
  assert.equal(isTrustedApiRequest({ host: "127.0.0.1:3080", origin: "http://127.0.0.1:3080" }), true);
});

function fakeRes() {
  return {
    status: 0, body: "", headers: {},
    writeHead(status, headers = {}) { this.status = status; this.headers = headers; },
    end(body = "") { this.body += body; }
  };
}

test("handler serves state JSON only for trusted loopback GET", async () => {
  const handler = createSessionGuardHandler({
    getState: () => ({ host: { oldSpaceBytes: 1 }, sessions: [], warnings: [] }),
    readPanel: async () => "<html>panel</html>"
  });
  const res = fakeRes();
  await handler({ method: "GET", url: "/sessionguard/api/state", headers: { host: "127.0.0.1:3080" } }, res);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).ok, true);
  assert.equal(res.body.includes("SECRET"), false);
});

test("handler rejects cross-site, POST, and unknown routes", async () => {
  const handler = createSessionGuardHandler({ getState: () => ({}), readPanel: async () => "x" });
  for (const [headers, method, url, status] of [
    [{ host: "dsh.sepic.space" }, "GET", "/sessionguard", 403],
    [{ host: "127.0.0.1:3080", "sec-fetch-site": "cross-site" }, "GET", "/sessionguard", 403],
    [{ host: "127.0.0.1:3080" }, "POST", "/sessionguard/api/state", 405],
    [{ host: "127.0.0.1:3080" }, "GET", "/sessionguard/nope", 404]
  ]) {
    const res = fakeRes();
    await handler({ method, url, headers }, res);
    assert.equal(res.status, status);
  }
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test test/routes.test.js`
Expected: FAIL with `Cannot find module '../lib/routes.js'`.

- [ ] **Step 3: Implement `lib/routes.js` and `lib/panel.html`**

Implementation notes:
- Mirror the lazy-view trust gate: parse `host` as an authority, require a loopback hostname (`localhost`, `[::1]`, or `127.x.x.x`), reject `sec-fetch-site: cross-site`, and when `origin` is present require it to equal the request host.
- `createSessionGuardHandler` writes JSON `{ok:true,value}` for `/sessionguard/api/state`; serves `readPanel()` for `/sessionguard` and `/sessionguard/`; returns 405 for non-GET; 404 otherwise; 403 when the trust gate fails.
- `registerSessionGuardRoutes` calls `webServer.register` and returns its disposer (if any); feature-detect `webServer`.
- `panel.html` is a minimal single-file HTML page fetching `/sessionguard/api/state` and rendering host old-space/anon/PSI plus a session table. It must not fetch or display message text.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test test/routes.test.js`
Expected: 3 tests pass.

- [ ] **Step 5: Commit**

```bash
git add lib/routes.js lib/panel.html test/routes.test.js
git commit -m "feat: add loopback-only session guard panel"
```

---

### Task 7: Cordis wiring, Config, listeners, and cleanup

**Files:**
- Modify: `lib/index.js`
- Modify: `lib/plugin.js`
- Create: `test/plugin.test.js`

**Interfaces:**
- Produces:
  - `createPlugin(deps = {}) -> { name, inject, apply(ctx, config) }`
  - `deps` may override `{ metrics, collectHost, setIntervalFn, clearIntervalFn, readPanel }`.
  - `lib/index.js` exports `Config` (schemastery) and delegates `apply` to the plugin.
- The plugin wires:
  - `ctx.on("session/event", (session, event) => metrics.noteEvent(session.id, event))`
  - `ctx.on("agent/status", ({ agent, status }) => metrics.noteAgentStatus(agent.id, status))`
  - `ctx.on("session/disposed", (session) => metrics.remove(session.id))`
  - interval calling `guard.tick()`
  - routes when `webServer` is available (use `ctx.inject(["webServer"], ...)`; re-check on tick if not).

- [ ] **Step 1: Write the failing plugin test**

```js
// test/plugin.test.js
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test test/plugin.test.js`
Expected: FAIL with `Cannot find module '../lib/plugin.js'`.

- [ ] **Step 3: Implement `lib/plugin.js` and replace `lib/index.js`**

`lib/plugin.js` notes:
- `createPlugin(deps = {})` returns `{ name: "dsh-session-guard", inject: [], apply }`.
- `apply` creates `metrics`, `guard` (with services built from `ctx.sessions`, `ctx.agents`, `ctx.sessionPersistence`), registers listeners, starts the interval, and registers routes.
- Build `services` lazily on each tick: `ctx.sessions?.list()`, `ctx.agents?.list()`, `ctx.sessionPersistence?.list()`, `ctx.sessionPersistence?.stat(id)`. If a service is missing, return an empty array/undefined; the guard handles it.
- Use `ctx.effect` for disposers and `clearInterval`.
- Use `ctx.inject(["webServer"], (webCtx) => { ... })` when `ctx.get("webServer")` is absent; do not disable permanently if it appears later.
- `lib/index.js` adds `Config` with schemastery and delegates to `createPlugin().apply(ctx, config)`; keep `name`/`inject` exports.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test test/plugin.test.js`
Expected: 1 test passes.

- [ ] **Step 5: Commit**

```bash
git add lib/index.js lib/plugin.js test/plugin.test.js
git commit -m "feat: wire session guard into cordis"
```

---

### Task 8: README, package smoke, and final test run

**Files:**
- Create: `README.md`
- Modify: `package.json` only if `npm pack --dry-run` reveals a missing file.

- [ ] **Step 1: Write the README**

Cover:
- What it is (read-only observability; not a core windowed-resume fix).
- Install: `dsh plugin --profile web add @240xu/dsh-session-guard`; restart; install outside the dsh cgroup.
- Panel: `/sessionguard` is loopback-only; use SSH port forwarding or `curl 127.0.0.1:3080/sessionguard/api/state`.
- Config defaults (copy the spec's YAML).
- Safety: no deletion, no writes, no message content, no public exposure.
- v0.1 scope: no compact/rollover/restart yet.
- Uninstall.

- [ ] **Step 2: Run the full test suite**

Run: `node --test "test/*.test.js"`
Expected: all tests pass across 7 test files.

- [ ] **Step 3: Run the package smoke**

Run: `npm pack --dry-run`
Expected: tarball lists `lib/index.js`, `lib/plugin.js`, `lib/metrics.js`, `lib/host.js`, `lib/policy.js`, `lib/guard.js`, `lib/routes.js`, `lib/panel.html`, `cordis.patch.yml`, `README.md`, `package.json`.

- [ ] **Step 4: Commit**

```bash
git add README.md package.json
git commit -m "docs: add install, config, and safety documentation"
```

---

## Self-Review

- **Spec coverage (v0.1):** §5.2 metrics → Tasks 2, 3, 5; §5.3 policy → Task 4; §5.6 panel/routes → Task 6; §6 safety → Tasks 2, 5, 6; §7 test matrix (observability rows) → Tasks 2–6; packaging → Tasks 1, 8. v0.2–v0.4 actions are intentionally out of scope and will be planned after v0.1 observation.
- **Step scan:** Each step is one action; tests pin exact values; code steps give signatures and only algorithm notes where the body is not determined.
- **Type consistency:** `createSessionMetrics`/`Metrics.snapshot`, `collectHostStats`, `evaluateSession`/`evaluateHost`, `createGuard`, `registerSessionGuardRoutes`, `createPlugin` are used with the same names and fields across tasks.
- **Review Focus:** Each of the five failure modes has a named test: Task 5 (seed events, cold sessions, late services), Task 3/4 (cgroup anon vs memory.current), Task 6 (public Host/cross-site).
