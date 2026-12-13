---
description: "Read-only observability bundle for dsh-web that shows per-session event counts, log sizes, agent status, and host old-space/cgroup/PSI pressure, for operators diagnosing memory growth before OOM."
kind: "package-bundle"
---

# @240xu/dsh-session-guard

English | [中文](README.zh.md)

## Summary

`@240xu/dsh-session-guard` adds a read-only observability panel to a dsh web profile. It shows which sessions are approaching event or turn budgets, how large their logs are, and how much V8 old-space, cgroup anonymous memory, and memory pressure the host uses. Install it when long agent sessions make the web UI slow or unstable. v0.1 only observes: it does not compact, roll over, archive, delete, or restart anything. The panel is loopback-only and never returns message or tool text.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Install the bundle into the web profile that already runs your sessions. The plugin adds one bundle layer and starts with the profile; it is not a library to import and not a row you mount by hand.

### Install into a profile

The package is not published to npm yet; the commands below are the intended profile path. Run them outside the `dsh-web` cgroup, then restart the service:

```text
dsh plugin --profile web add @240xu/dsh-session-guard
dsh plugin --profile web remove @240xu/dsh-session-guard
```

The add command activates the `dsh.bundle.patch` layer. If the manifest loses that declaration, the profile reconcile does not treat the package as a bundle and the panel never loads.

### What you get

The profile gains a loopback-only panel at `/sessionguard` and a JSON state endpoint at `/sessionguard/api/state`. The panel lists live and cold sessions with event count, turn count, log bytes, agent status, threshold level, and reason; the host cards show V8 `old_space`, cgroup v2 `anon`, PSI, and RSS. Cold sessions come from `sessionPersistence.list()` and are never opened just to count events.

Use an SSH tunnel or a local request because the public nginx `Host` is not a loopback address:

```sh
ssh -L 3080:127.0.0.1:3080 wuming
curl http://127.0.0.1:3080/sessionguard/api/state
```

The default configuration is observation-only. The action fields are accepted but do nothing in v0.1:

```yaml
- insert:
    - id: dsh-session-guard
      name: '@240xu/dsh-session-guard'
      config:
        enabled: true
        sampleIntervalMs: 30000
        warnAtEvents: 40000
        compactAtEvents: 50000
        autoCompact: false
        rolloverMode: suggest
        emergency:
          enabled: false
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The bundle patch inserts one plugin row. The plugin samples services that dsh already exposes; it does not add a tool, a model call, or a session event. Every sample reads counters and file metadata, then writes only plain values into an in-process Map.

### Sampling

The plugin listens to `session/event`, `agent/status`, and `session/disposed`. It uses `session.seq` as the event count so a resumed session does not report zero events when its seed events are not republished. A cold row keeps `events: null` because counting would require opening the log.

### Host measurements

V8 `old_space` comes from `v8.getHeapSpaceStatistics()`. The cgroup counter comes from `memory.stat` `anon`, not `memory.current`, because `memory.current` includes page cache. PSI comes from `/proc/pressure/memory` `some avg10`.

### Safety boundary

v0.1 has no action path: no compaction, rollover, archive, deletion, or restart. The panel rejects public `Host`, cross-site requests, non-GET methods, and dynamic fields are rendered with `textContent`.

### Source map

| File | Role |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | Inserts the `dsh-session-guard` row |
| [`lib/plugin.js`](lib/plugin.js) | Cordis wiring, listeners, timer, route registration |
| [`lib/metrics.js`](lib/metrics.js) | Non-retaining session counters |
| [`lib/host.js`](lib/host.js) | V8, cgroup, and PSI readers |
| [`lib/policy.js`](lib/policy.js) | Session and host threshold levels |
| [`lib/guard.js`](lib/guard.js) | Read-only tick orchestration |
| [`lib/routes.js`](lib/routes.js) | Loopback-only HTTP routes |
| [`lib/panel.html`](lib/panel.html) | Single-file panel |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when you want the design rationale, the planned action phases, or a safe way to inspect large session files.

- [Design document](docs/superpowers/specs/2026-12-12-session-guard-design.md) — goals, non-goals, action phases, safety invariants.
- [v0.1 implementation plan](docs/superpowers/plans/2026-12-12-session-guard-v0.1.md) — the test-first task breakdown that produced this release.
- [@240xu/dsh-session-lazy-view](https://github.com/240xu/dsh-session-lazy-view) — read-only zstd tail viewer for inspecting a large session without full decompression.
- [DeepSeek Harness discussion #15405](https://github.com/deepseek-ai/deepseek-harness/discussions/15405) — the upstream memory report that motivates the core windowed-resume fix.

<a id="model-experience"></a>
## Model Experience

None. The bundle inserts an observability row with no model-facing tool, prompt, or profile instructions, so it does not change model behavior or the request prefix.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These limits describe what v0.1 does and why it cannot replace the core fix.

- **v0.1 is read-only** — it does not compact, roll over, archive, delete, or restart. Auto-compact, budget rollover, and emergency self-heal are deferred to v0.2–v0.4.
- **An active long session still holds its heap** — the plugin can show the risk but cannot evict the loaded event graph; that requires the core windowed-resume change tracked in discussion #15405.
- **The panel is loopback-only** — public nginx access returns 403 by design; use an SSH tunnel or a local request.
- **Cold sessions show `events: null`** — the plugin does not open a cold log to count events, so only the file size is known until the session becomes live.
- **Sampling is periodic** — the default interval is 30 seconds, so a burst between samples can briefly exceed a threshold before the panel reports it.
- **Service errors are logged as warnings, not retried** — the guard keeps running with whatever services are available; a late-mounted service is picked up by the next tick.
- **Real service-shape integration is pending** — unit tests use fake services and the package has an import smoke on a real dsh profile tree; install it into a scratch profile before claiming the verified install path.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

v0.1 was implemented on `feat/v0.1` with 27/27 tests passing and a tarball smoke. A fresh reviewer was unavailable because the subagent provider balance was exhausted, so the branch received a self-review; three Important fixes were applied (overlapping ticks, cold event count, panel HTML injection). The npm install path is not yet executed against a published package; install the tarball into a scratch profile and watch one real sampling cycle before publishing.

</details>
