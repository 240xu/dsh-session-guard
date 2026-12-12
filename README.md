# @240xu/dsh-session-guard

Read-only observability plugin for **dsh-web** session memory and host pressure.
It shows which sessions are approaching the danger thresholds and how much
V8 `old_space` / cgroup `anon` / PSI the host is using.

> **v0.1 scope:** observation only. It does **not** compact, roll over, archive,
> delete, or restart anything. Those actions are planned for later releases.
>
> This is not a replacement for the core windowed-resume fix. A plugin cannot
> free the heap of an already-loaded long session; it can only show the risk.

## Install

Install with the dsh plugin command (outside the `dsh-web` cgroup):

```sh
dsh plugin --profile web add @240xu/dsh-session-guard
```

Restart `dsh-web` after installation.

## Panel

The panel is **loopback-only** by design. Through the public nginx host it
returns 403 because `Host` is not a loopback address. Use an SSH tunnel or
curl on the machine running dsh-web:

```sh
ssh -L 3080:127.0.0.1:3080 wuming
# then open http://127.0.0.1:3080/sessionguard
```

or:

```sh
curl http://127.0.0.1:3080/sessionguard/api/state
```

The JSON state contains host counters and session metadata only — no message
text, tool output, or event payloads.

## What it measures

- Per session: id, cwd, event count (`seq + 1`), turn count, log `sizeBytes`,
  agent status, live vs cold, threshold level, reason.
- Host: V8 `old_space` used, cgroup v2 `memory.stat` `anon`, PSI `some avg10`,
  RSS.
- Cold sessions are discovered through `sessionPersistence.list()` and are
  **not opened** just to count events.

## Configuration

Defaults are safe: observation only.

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
        compactHeapCeilingBytes: 2147483648
        rolloverAtEvents: 60000
        rolloverAtTurns: 250
        rolloverMode: suggest
        archiveAfterRollover: true
        restartAfterRollover: false
        emergency:
          enabled: false
          oldSpaceBytes: 2415919104
          cgroupBytes: 3006477107
          idleForMs: 300000
          cooldownMs: 3600000
          bootGraceMs: 900000
```

In v0.1, the action-related fields are accepted but not acted on.

## Safety

- No deletion; no writes under `~/.dsh/sessions`.
- No message/tool/event content is stored or returned.
- Actions, when later added, will only run on idle agents with an explicit
  safety gate.
- The panel rejects public `Host` headers, cross-site requests, and
  non-GET state changes.
- A `~/.dsh/session-guard/DISABLED` file will be the hard kill switch in later
  releases.

## Uninstall

```sh
dsh plugin --profile web remove @240xu/dsh-session-guard
```

Restart `dsh-web` afterwards.

## Development

```sh
node --test "test/*.test.js"
npm pack --dry-run
```
