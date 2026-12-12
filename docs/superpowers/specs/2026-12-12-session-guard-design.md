# DSH Session Guard 设计文档

- 日期：2026-12-12
- 状态：已确认（Approved 2026-12-12；默认值：autoCompact=false、rolloverMode=suggest、emergency.enabled=false、面板仅 loopback）
- 目标插件：`@240xu/dsh-session-guard`
- 关联：上游讨论 #15405、`@240xu/dsh-session-lazy-view`、dsh `0.3.0-alpha.1`

## 1. 背景

`dsh-web` 在长会话下会出现 RSS 持续上涨并最终卡死。2026-12-12 的实测：

- 单个会话 `0b94385a…`：63,240 个事件、45.1MB `session.v4.jsonl.zstd`、0.13GB 解压文本、312 轮。
- 主 isolate：`heapUsed = 2.85GB`，`old_space used = 2.73GB`，上限 3.42GB。
- 进程 RSS 2.62GB、swap 1.07GB、cgroup 3.4GB；HTTP 超时，进程进入 `D` 状态。
- 另两个活跃会话 41,185 / 26,197 个事件。
- 重启只能暂时释放；浏览器重连时若恢复大会话，几十秒内又会涨回 2G 以上。

根因不是版本叠加，而是 dsh 的 append-only 事件日志在恢复时被完整物化：

- `PersistedSessionDataService.openWrite/openRead` 调用 `handle.read(0)`，读取完整事件序列。
- `Session` 构造函数执行 `replaySurfaceEvents(data.snapshotEvents())`，`log` 数组持有全部事件引用。
- `/compact` 只是追加 `compaction/summary` + `op: "replace"`，不缩减日志，也不释放堆。
- 官方 2026-09-09 架构决策已明确方向：停止在内存中长期保留完整事件序列；但当前实现仍保留，恢复和 fork 仍会加载完整日志。

因此，**纯插件无法消除活跃大会话的常驻堆**；插件能做的是：

1. 观测并暴露风险；
2. 在会话空闲时自动压缩模型上下文；
3. 在硬阈值时把会话交接/滚动到新会话，并阻止旧会话继续增长；
4. 在堆接近上限且所有 agent 空闲时，优雅退出让 systemd 重启，真正清空 `old_space`；
5. 防止服务在烂状态下继续被拖死。

## 2. 目标与非目标

### 目标

- 让 `dsh-web` 在存在 300+ 轮大会话时仍能保持可响应，避免周期性 OOM/超时。
- 给出每个会话的事件数、日志字节数、最后活动时间、agent 状态。
- 在安全条件下自动 compact；在硬阈值时提供可配置的交接/归档。
- 可选的紧急自愈：高堆 + 全空闲时 flush 后重启。
- 插件自身内存占用有界（目标 < 20MB），不持有事件内容/引用。
- 所有动作可审计、可配置、可停用。

### 非目标

- 不替代核心 windowed resume；不承诺在当前进程内释放活跃大会话的 2.7GB。
- 不修改/猴子补丁 dsh 核心包。
- 不删除任何会话；只允许归档（可撤销）。
- 不把会话内容暴露到公网；面板只监听 loopback。
- 不自动打断运行中的 turn；所有动作只对空闲 agent 执行。
- 不做跨机器调度、不做 LLM 摘要服务；交接摘要基于已有事件/compaction 结果。

### 失败定义（anti-goals）

- 插件自身造成内存增长或事件循环阻塞。
- 在 agent 运行中重启，导致 turn 丢失或日志半写。
- 误删会话或把归档做成不可恢复的删除。
- 面板泄漏完整消息内容或可被公网未授权访问。
- 阈值抖动导致反复 compact/restart（重启风暴）。

## 3. 方案比较与选择

| 方案 | 做法 | 结论 |
|---|---|---|
| A. 纯插件守卫 | 观测 + 自动 compact + 交接 + 紧急重启 | **采用**：可立即落地，解决“服务被拖死”和“继续增长” |
| B. 自定义持久化后端 | 换 `SessionPersistence` 实现，做分段/冷存 | 不单独采用：`openRead/openWrite` 仍全量，RSS 不降；可并入核心修复 |
| C. 核心 windowed resume | 快照/checkpoint + 窗口化加载 + 事件卸载 | 并行推进：这是内存不随历史增长的唯一根治路径 |

选择 A 作为先落地的插件，C 作为并行的上游/实验分支；B 不作为独立插件。

## 4. 约束与已确认事实

- dsh 0.3.0 的 `sessionPersistence`、`sessionData`、`compaction`、`sessionController`、`agents`、`sessions`、`webServer` 都是可通过插件上下文访问的服务。
- `sessionPersistence.stat(id)` 返回 `sizeBytes`（已验证 jsonl 后端）。
- `ctx.sessions.list()/flush(session)`、`ctx.agents.list()/get(id)`、`agent.status`、`agent.whenIdle()` 存在。
- `ctx.compaction.compactNow(agent, signal, commandId)` 存在，要求 agent 空闲。
- `ctx.sessionController.create({ workspaceId | cwd, agentPreset })` 是 Web UI 同款建会话入口（服务名 `sessionController`）：`workspaceId` 与 `cwd` 二选一，返回 `{ sessionId, agentPreset }`，**不返回 agent**；`createSession` 是内部方法，不要直接用。
- 要保留旧会话的 workspace 归属，先通过 `workspaceRegistry` 确认旧会话属于哪个 workspace，创建新会话时传 `workspaceId`；不确定时退回 `cwd`（新会话不会自动挂到旧 workspace）。
- `agent.steer(createUserMessage(...))` 是向会话投递用户消息的现有路径（`session_send_message` 工具同款）；新 agent 通过 `ctx.agents.get(newSessionId)` 取。
- `workspaceRegistry.archiveSession(id)` 可归档（可撤销）。
- systemd `dsh-web.service` 为 `Restart=always`，`RestartUSec=5s`；`MemoryHigh=3G`、`MemoryMax=4.2G`。
- 会话文件是 zstd 多帧格式；`lazy-view` 的 `readTailFrames()` 已验证可在 131MB 文件上 51ms 读取尾部帧。
- 面板若经 nginx 公网访问，`Host` 为 `dsh.sepic.space`，loopback 信任门会 403；本插件面板只支持本机/SSH 转发。

## 5. 设计

### 5.1 包结构

```
dsh-session-guard/
├─ package.json              # dsh.bundle.patch
├─ cordis.patch.yml          # 挂载 + 默认 config
├─ lib/
│  ├─ index.js               # apply(ctx, config)
│  ├─ metrics.js             # 每会话计数器 + 宿主 heap/cgroup/PSI
│  ├─ policy.js              # 状态机
│  ├─ actions.js             # compact / rollover / archive / flush+exit
│  ├─ ledger.js              # 动作审计
│  ├─ routes.js              # /sessionguard/*
│  └─ panel.html             # 只读面板 + 手动动作
└─ test/
```

### 5.2 指标（metrics.js）

- 启动时用 `ctx.sessions.list()` 播种每会话 `seq`，只保存 `id / seq / lastEventAt / status`；**seed 事件不会触发 `session/event`**，所以恢复/热重载的会话 turn 计数会从 0 开始，不能把 turn 计数当作唯一硬阈值，必须同时用 `session.seq`。
- 监听 `session/event`（签名 `(session, event)`）：更新 `events = event.seq + 1`、`lastEventAt = Date.now()`；在 `turn/start` 计数。
- 监听 `agent/status`（payload `{ agent, status }`）、`agent/created`、`agent/disposed`：更新状态；不保存 agent/session 对象。
- 冷会话不可见：只跟踪 live sessions 会漏掉未打开的 63k 大会话。每 `sampleIntervalMs` 还要用 `ctx.sessionPersistence.list()` 读取 `sizeBytes`/header，提前告警和归档，**不要为了数事件而打开冷会话**。
- 每 `sampleIntervalMs`：
  - 对活跃或超阈值会话调用 `sessionPersistence.stat(id)` 取 `sizeBytes`（并发 ≤ 2，串行节流）。
  - 读 `v8.getHeapStatistics()`（重点 `old_space` used）、`process.memoryUsage()`、cgroup `memory.stat` 的 `anon`（不要用 `memory.current`，它含 page cache，会误触发）、`/proc/pressure/memory`。
- 所有 Map 只存原始值；不存事件、消息、Buffer。

### 5.3 状态机（policy.js）

每会话状态：

```
ok → warn → compact-needed → compacted → rollover-needed → rolled-over
                    ↘ failed（记录错误，等待冷却）
```

宿主状态：

```
normal → high → emergency-pending → restarting → cooldown → normal
```

规则：

- **不能只用 `agent.status !== "running"` 判断空闲**：`status` 为 `idle` 时仍可能有 maintenance（compaction/title）在跑；动作前必须 `await Promise.race([agent.whenIdle(), timeout])`，并在动作期间捕获 `busy` 错误。
- 同一会话一次只允许一个动作；全局 `acting` 串行。
- 每个动作有冷却（compact 10 分钟、rollover 30 分钟、emergency 1 小时）；冷却状态写入磁盘，不能只放内存（重启会重置）。
- `session/disposed` 清理状态；插件卸载清理定时器和监听。

### 5.4 动作（actions.js）

**compact**

- 条件：`events >= compactAtEvents`、`whenIdle()` 成功、`ctx.compaction` 存在、冷却已过。
- **再加两道闸**：`heapUsed < compactHeapCeiling`（建议 2.0 GiB，compaction 自己会临时抬堆）；且尚未达到 rollover 阈值（临近交接就不要先 compact）。
- 调用 `ctx.compaction.compactNow(agent, AbortSignal.timeout(120000), randomUUID())`；捕获 `busy`，只记录并冷却，不重试风暴。
- 记录 before/after seq、耗时、结果；明确它只压模型上下文，不释放 `old_space`。

**rollover（交接）**

- 条件：`events >= rolloverAtEvents` 或 `turns >= rolloverAtTurns`、`whenIdle()` 成功。
- 读取最近 **2 帧**（上限 8MB；不要用 10 帧/64MB 窗口，否则插件自身会爆内存）和 header（新增 `readHeadFrame`）。
- 生成交接文本：最后用户消息 + 最近 assistant 文本 + 可选 compaction summary + 明确“旧会话已归档，请从当前状态继续”。
- 调 `ctx.sessionController.create({ workspaceId | cwd, agentPreset })` 建新会话；若旧会话属于某个 workspace，传 `workspaceId`（`cwd` 不会自动挂到旧 workspace）。返回 `{ sessionId }`；用 `ctx.agents.get(sessionId)` 取新 agent，再 `steer(createUserMessage(...))`。
- **不要用内部 API 强制 dispose 旧 agent**；旧 agent 会继续持有旧堆，直到进程重启或自身结束。rollover 只能阻止旧会话继续增长，不能立即释放它。
- 归档放在新会话创建成功之后：`workspaceRegistry.archiveSession(oldId)`；它可能因 workspace activity 拒绝“active”会话，失败时保留交接文件/ledger，不删除、不回滚新会话。防止重复 rollover：每个旧会话只允许一次，状态落盘。
- 若 `create`/`steer` 不可用，降级为写 `~/.dsh/session-guard/handoffs/<id>.md`（0600，先 flush 旧会话）+ 面板提示，不自动归档。
- 可选 `restartAfterRollover`：交接完成后走 emergency 的 flush+exit 路径，**独立于 `emergency.enabled`**，但共用 idle+flush 闸；默认关。
- 已知风险：`create` 会启动一个 live agent；若浏览器随后又打开旧大会话，仍可能重新涨堆。rollover 后配合归档 + boot guard，或接受重启循环。

**emergency**

- 条件：`emergency.enabled`、`old_space used >= emergency.oldSpaceBytes`（建议 2.25 GiB）或 cgroup `memory.stat` 的 `anon >= emergency.cgroupBytes`（建议 2.8 GiB）、所有 agent `whenIdle()` 成功、最近 `idleForMs` 无 `session/event`、**落盘冷却**已过、**启动 grace** 已过。
- 不要用 `memory.current` 判断（含 page cache，会误触发）。
- 顺序：`acting` → `ctx.sessionPersistence.flushAll()`（存在时，服务级 durability barrier）+ 逐个 `ctx.sessions.flush(session)`（15s 超时）→ fsync ledger → 写 restart marker → `process.exit(0)`。
- flush 失败则**不退出**，记录错误并进入冷却，避免半写。
- 重启后持久化的 boot grace/cooldown 必须生效，否则浏览器重连会把大会话重新拉起来，形成重启循环；若无法在退出前 rollover/archive 超阈值会话，`emergency.enabled` 应保持关闭。
- 默认 `enabled=false`；开启后接受 WebSocket 断开、systemd 5 秒拉起。

### 5.5 配置（默认值）

```yaml
- insert:
    - id: dsh-session-guard
      name: '@240xu/dsh-session-guard'
      config:
        enabled: true
        sampleIntervalMs: 30000
        warnAtEvents: 40000
        compactAtEvents: 50000
        autoCompact: false          # 先观察，确认后再开
        compactHeapCeilingBytes: 2147483648  # 2.0 GiB；超过就不 compact
        rolloverAtEvents: 60000
        rolloverAtTurns: 250
        rolloverMode: suggest       # suggest | auto | off
        archiveAfterRollover: true
        restartAfterRollover: false
        emergency:
          enabled: false
          oldSpaceBytes: 2415919104  # 2.25 GiB
          cgroupBytes: 3006477107    # ~2.8 GiB（memory.stat anon）
          idleForMs: 300000
          cooldownMs: 3600000
          bootGraceMs: 900000        # 重启后 15 分钟内不再触发
```

所有阈值可配置；配置用 schemastery 校验范围。

### 5.6 面板与 API（routes.js）

- 仅 `GET /sessionguard`、`GET /sessionguard/api/state`、`GET /sessionguard/api/ledger`；状态变更一律 `POST /sessionguard/api/action`，单独校验 same-origin + loopback，并拒绝无 Origin/跨站请求。
- `state` 返回：host old_space/anon/PSI；sessions（id、cwd、events、bytes、lastEventAt、status、flags）；最近动作。冷会话也在列表中，标注“未打开”。
- 不返回消息文本、工具输出、事件内容。
- 面板动作按钮：Compact、Rollover、Archive、Restart（Restart 需二次确认）。
- **默认只支持本机/SSH 转发**（loopback Host + same-origin）。如果确实需要公网访问，另做 token-auth 方案（携带 dsh 登录 cookie 或一次性 token），不要直接放宽 loopback 门。

### 5.7 审计（ledger.js）

- `~/.dsh/session-guard/ledger.jsonl`，append-only，10MB 轮转。
- 字段：`ts, action, sessionId, beforeSeq, afterSeq, result, durationMs, error`。
- 不记录消息内容；用于事后解释“为什么重启/为什么交接”。

### 5.8 兼容与降级

- 所有服务 `ctx.get(...)` + 能力检测；服务可能晚挂载，不能一次性 `ctx.get` 失败就永久禁用——在采样 tick 中持续重试/重查。
- 缺 `compaction` 只告警；缺 `sessionController` 降级为 HANDOFF.md；缺 `webServer` 只记录日志。
- 适配 0.2.3 / 0.3.0；版本差异用能力检测，不硬编码内部方法。
- 插件不 import 核心内部路径；仅使用公开服务/对象字段；`createUserMessage` 用 `@deepseek-ai/dsh-llm` 的公开导出。

## 6. 安全红线

- 不删除会话；只 archive（可撤销）。
- 不缓存事件内容；只保留计数/时间/字节。
- 所有动作只对空闲 agent 执行；一次一个动作。
- 紧急重启前必须 flush；flush 失败不退出。
- 面板只监听 loopback；不把会话内容暴露到公网。
- 提供 `~/.dsh/session-guard/DISABLED` 文件作为硬停用开关。
- 日志/ledger 不写敏感内容。

## 7. 测试矩阵

| 层级 | 用例 |
|---|---|
| 单元 | 阈值/冷却/状态机；emergency 条件；配置校验；无事件引用；事件形状（`session/event` 两参数、`agent/status` payload） |
| 集成（fake services） | 模拟 1k 事件 + idle agent → compact；模拟硬阈值 → rollover；模拟旧_space 高 + 全空闲 → emergency 决策；服务晚挂载后恢复 |
| 真机（测试 profile） | 低阈值安装，创建会话，验证 compact/rollover/archive；检查 ledger；确认新会话留在同一 workspace |
| 紧急演练 | 一次性 `dsh-web-test` + 低阈值，验证 flush/exit/systemd 拉起/会话完整；**重启后浏览器重连不再二次退出** |
| 重启循环 | 退出后 15 分钟 boot grace 生效；15 分钟后仍高且空闲才允许第二次退出；ledger fsync；无半帧 |
| 空闲竞态 | maintenance/subagent 正在跑、status 翻转、`compactNow` 返回 busy 时不重试风暴 |
| rollover 安全 | 归档失败保留 handoff；旧 agent 仍被计数；新会话只注入一次；重复 rollover 被阻止 |
| 尾部读取 | 并发写、半帧/超大帧、131MB 文件、峰值内存 ≤ 8MB、不保留 Buffer |
| 冷会话 | `persistence.list()` 能看到未打开的会话并告警，不打开、不读全量 |
| 内存浸泡 | 24h，插件 heap < 20MB，RSS 平稳，无定时器泄漏 |
| 安全 | 公网 Host 403；cross-site 403；POST 无 Origin/无 same-origin 403；状态变更不走 GET；DNS rebinding；Restart 二次确认 |
| 故障注入 | 无 compaction / 无 sessionController / stat 失败 / session disposed / flush 失败 / cgroup 文件缺失 / DISABLED 文件 / 插件卸载 |

## 8. 发布与运维

- 先发 v0.1 观测版（`autoCompact=false`、`emergency.enabled=false`），观察 24h。
- 再开 `autoCompact`；确认无抖动后开 `rolloverMode=auto`；最后评估 `emergency.enabled`。
- 安装：`dsh plugin --profile web add @240xu/dsh-session-guard`；安装/更新在 dsh cgroup 外执行。
- 升级：版本号 + README 的兼容表；卸载即移除 bundle，不删除 ledger（手动清理）。
- 保留 lazy-view 作为只读查看器；guard 与它解耦，可单独安装。

## 9. 核心修复并行计划（非插件）

- 跟踪 #15405；在 fork 中做 windowed resume 原型。
- 关键改动：`PersistedSessionDataService.openRead/openWrite` 不再 `read(0)` 全量；`Session` 支持“checkpoint/seed + 最近窗口”；从 `session-projection-cache` 恢复状态；fork 保留显式全量读路径。
- 目标：内存 ∝ 活跃窗口，而不是总事件数；这是唯一根治路径。
- 本插件不等待核心修复，可独立交付。

## 10. 开放决策（需要你拍板）

1. **紧急重启 vs 浏览器自动恢复**：当前 §5.4 的 emergency 在重启后，浏览器可能重新打开大会话，导致再次涨堆/重启循环。可选：
   - 推荐：`emergency.enabled=false`，先完成 rollover/archive + 落盘 boot grace，再考虑开启；
   - 或接受重启循环，靠 systemd 5 秒拉起；
   - 或另做 boot guard（启动后延迟/拒绝超阈值会话的自动激活）——需要核心/UI 配合。
2. **面板暴露范围**：推荐仅本机/SSH 转发（loopback）；若要公网访问，加 token-auth/登录 cookie 校验，不做裸奔。
3. **自动 rollover 的副作用**：`create` 会启动新 agent，`steer` 会触发一次 turn，archive 会隐藏旧会话。推荐先 `suggest`（只提示+生成 handoff），确认后再 `auto`；是否允许无人值守自动建会话/归档？
4. **自动 compact 的边界**：compaction 可能临时抬堆/增加成本。推荐仅在 `old_space < 2.0 GiB` 且未达 rollover 阈值时执行；是否允许在更高堆位执行？

已确定的默认（可在评审时改）：`autoCompact=false`、`rolloverMode=suggest`、`emergency.enabled=false`、`archiveAfterRollover=true`、`restartAfterRollover=false`。

## 11. 留给实现者的判断

- Map 数据结构、采样并发、面板样式、ledger 轮转实现。
- 阈值默认值的微调（基于上线后 24h 数据）。
- 是否复用 lazy-view 的 frames.js 还是内联一份（建议依赖它，避免重复维护）。
- 测试 harness 的具体形态（fake ctx vs 真 profile）。
