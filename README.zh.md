---
description: "面向 dsh-web 的只读可观测性组合包：显示每个会话的事件数、日志大小、agent 状态，以及宿主 old-space、cgroup 与 PSI 压力，供运维在 OOM 前诊断内存增长。"
kind: "package-bundle"
---

# @240xu/dsh-session-guard

[English](README.md) | 中文

## 概述

`@240xu/dsh-session-guard` 为 dsh web profile 增加一个只读可观测面板。它显示哪些会话正在接近事件数或轮数预算、日志有多大，以及宿主使用了多少 V8 old-space、cgroup 匿名内存和内存压力。当长 agent 会话让 Web UI 变慢或变得不稳定时安装它。v0.1 只观察：不压缩、不滚动、不归档、不删除、不重启。面板仅监听 loopback，绝不返回消息或工具文本。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

把组合包安装到已经在运行会话的 web profile。插件增加一个 bundle 层并随 profile 启动；它不是供导入的库，也不是需要手工挂载的 row。

### 安装到 profile

本包尚未发布到 npm；以下命令是预期的 profile 安装路径。请在 `dsh-web` cgroup 之外运行，然后重启服务：

```text
dsh plugin --profile web add @240xu/dsh-session-guard
dsh plugin --profile web remove @240xu/dsh-session-guard
```

add 命令会激活 `dsh.bundle.patch` 层。如果 manifest 丢失该声明，profile reconcile 不会把包当作 bundle，面板也不会加载。

### 你会得到什么

profile 获得一个仅 loopback 的 `/sessionguard` 面板，以及 `/sessionguard/api/state` JSON 端点。面板列出 live 与 cold 会话的事件数、轮数、日志字节数、agent 状态、阈值级别和原因；宿主卡片显示 V8 `old_space`、cgroup v2 `anon`、PSI 和 RSS。Cold 会话来自 `sessionPersistence.list()`，绝不会为了数事件而打开。

请使用 SSH 转发或本地请求，因为公网 nginx 的 `Host` 不是 loopback 地址：

```sh
ssh -L 3080:127.0.0.1:3080 wuming
curl http://127.0.0.1:3080/sessionguard/api/state
```

默认配置只观察。动作字段会被接受，但在 v0.1 不执行任何动作：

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
## 理解实现

<details>
<summary>实现内部 — 点击展开</summary>

bundle patch 插入一个插件 row。插件采样 dsh 已经暴露的服务；它不增加工具、模型调用或会话事件。每次采样只读计数器和文件元数据，然后仅把普通值写入进程内 Map。

### 采样

插件监听 `session/event`、`agent/status` 和 `session/disposed`。它用 `session.seq` 作为事件数，因此恢复的会话不会因为 seed 事件未重新发布而显示零事件。cold row 保持 `events: null`，因为计数需要打开日志。

### 宿主测量

V8 `old_space` 来自 `v8.getHeapSpaceStatistics()`。cgroup 计数器来自 `memory.stat` 的 `anon`，而不是 `memory.current`，因为 `memory.current` 包含 page cache。PSI 来自 `/proc/pressure/memory` 的 `some avg10`。

### 安全边界

v0.1 没有动作路径：不压缩、不滚动、不归档、不删除、不重启。面板拒绝公网 `Host`、跨站请求和非 GET 方法，动态字段用 `textContent` 渲染。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | 插入 `dsh-session-guard` row |
| [`lib/plugin.js`](lib/plugin.js) | Cordis 接线、监听、定时器、路由注册 |
| [`lib/metrics.js`](lib/metrics.js) | 不保留事件内容的会话计数器 |
| [`lib/host.js`](lib/host.js) | V8、cgroup 和 PSI 读取 |
| [`lib/policy.js`](lib/policy.js) | 会话与宿主阈值级别 |
| [`lib/guard.js`](lib/guard.js) | 只读 tick 编排 |
| [`lib/routes.js`](lib/routes.js) | 仅 loopback 的 HTTP 路由 |
| [`lib/panel.html`](lib/panel.html) | 单文件面板 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

需要设计理由、计划中的动作阶段，或安全查看大会话文件时，读这些页面。

- [设计文档](docs/superpowers/specs/2026-12-12-session-guard-design.md) — 目标、非目标、动作阶段、安全不变量。
- [v0.1 实现计划](docs/superpowers/plans/2026-12-12-session-guard-v0.1.md) — 产出本版本的测试优先任务分解。
- [@240xu/dsh-session-lazy-view](https://github.com/240xu/dsh-session-lazy-view) — 只读 zstd 尾部查看器，无需全量解压即可检查大会话。
- [DeepSeek Harness 讨论 #15405](https://github.com/deepseek-ai/deepseek-harness/discussions/15405) — 推动核心 windowed-resume 修复的上游内存报告。

<a id="model-experience"></a>
## 模型体验

无。组合包插入一个可观测 row，不包含面向模型的工具、prompt 或 profile 指令，因此不改变模型行为或请求前缀。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

这些限制说明 v0.1 做什么，以及为什么它不能替代核心修复。

- **v0.1 只读** — 不压缩、不滚动、不归档、不删除、不重启。自动压缩、预算滚动和紧急自愈延期到 v0.2–v0.4。
- **活跃的长会话仍然占用堆** — 插件能显示风险，但无法卸载已加载的事件图；这需要讨论 #15405 跟踪的核心 windowed-resume 改动。
- **面板仅 loopback** — 公网 nginx 访问按设计返回 403；使用 SSH 转发或本地请求。
- **Cold 会话显示 `events: null`** — 插件不打开 cold 日志数事件，因此会话变为 live 前只知道文件大小。
- **采样是周期性的** — 默认间隔 30 秒，因此两次采样之间的突发可能短暂超过阈值，面板随后才报告。
- **服务错误只记录为警告，不重试** — guard 用当前可用服务继续运行；晚挂载的服务会在下一个 tick 被拾取。
- **真实服务形态集成待完成** — 单元测试使用 fake services，包在真实 dsh profile 树上有 import smoke；在声称已验证安装路径前，先装到 scratch profile。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

v0.1 在 `feat/v0.1` 上实现，27/27 测试通过，并有 tarball smoke。独立 reviewer 因 subagent provider 余额耗尽不可用，因此分支接受了 self-review；应用了三个 Important 修复（tick 重叠、cold 事件数、面板 HTML 注入）。npm 安装路径尚未对已发布包执行；先用 tarball 在 scratch profile 验证并观察一个真实采样周期，再发布。

</details>
