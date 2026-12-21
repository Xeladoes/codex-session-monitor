# 3. 当前版本方案、接口与更新注意事项

本文是适配新版本时的技术基线。它只描述当前已经采用的实现，不重复早期方案比较和开发过程。方案演进见 [01_RESEARCH_AND_DECISIONS.md](01_RESEARCH_AND_DECISIONS.md)，踩坑和修复过程见 [02_DEVELOPMENT_TRACKS_AND_PITFALLS.md](02_DEVELOPMENT_TRACKS_AND_PITFALLS.md)。

## 3.1 当前运行方案

```text
官方 Codex Desktop
    ↓
Renderer 内部本地 RPC 事件桥
    ↓
独立 Shadow DOM 监控组件
    ↓
按 thread/task 分开的指标状态
    ↓
当前输入框下方精简栏 + 按需展开详情浮层
```

当前实现：

- 不依赖 Codex++；
- 不依赖 MCP Apps；
- 不依赖额外常驻服务、代理或独立桌面窗口；
- 仍使用官方 Codex Desktop 的正常启动方式；
- 通过版本锁定的 `app.asar` 补丁注入监控 bundle；
- 通过内部本地 RPC 持续订阅事件；
- 以 `threadId` 为 task 身份，当前页面只显示当前 task，其他 task 在后台分别维护状态。

## 3.2 当前基线

- 项目版本：`v1.0.0`，内部实现 v9；
- Codex Desktop：`26.1111.71025`；
- 平台：Ubuntu 22.04，Linux x86-64；
- 官方原始 `app.asar` SHA-256：
  `b5d8ab4658700ac232628b47c17e634bfc0162340698b7a4f04784cd699296a4`；
- 监控 bundle SHA-256：
  `4e4ecb68e592144eee00a37b782278bd68f1874f0e823ef3df73878895349708`；
- 监控版 `app.asar` SHA-256：
  `505838e569ab512ca69ed095d98f7623464d0bf58cc628ea43210f68024bcd46`。

这些 hash 只用于确认当前基线，不得复制到新版本作为“兼容证明”。

## 3.3 Renderer 加载入口

当前文件：

```text
webview/index.html
```

在唯一的 `</body>` 前加入：

```html
<script src="/assets/codex-session-monitor.js"></script>
```

bundle 位置：

```text
webview/assets/codex-session-monitor.js
```

适配检查：

- `webview/index.html` 仍存在；
- `</body>` 恰好出现一次；
- 同源 `/assets/` 脚本仍被 CSP 允许；
- 不存在重复监控脚本；
- 不通过关闭 CSP、完整性校验或其他安全保护来强行适配。

## 3.4 内部 RPC 桥与订阅

当前桥文件：

```text
webview/assets/async/907538.ecc2548eda.js
```

文件名含 hash，更新后不能硬编码复用。当前补丁依赖三个唯一压缩代码锚点：

```text
if(null!=h)return h.rpc;
try{return p.forHost(t)}catch{}
A.connection=x;let M=()=>A.connection===x;
```

补丁在保持原返回值和控制流不变的前提下设置：

```js
globalThis.__codexMonitorRpc = ...
globalThis.__codexMonitorRpcHost = ...
```

当前订阅形态：

```js
rpc.subscribe({
  type: 'notification',
  key: { hostId: 'local' },
  methods: METHODS,
  listener(event) { /* ... */ },
})
```

只接受以下 host：

```text
hostId 未提供
hostId === "local"
host_id 未提供
host_id === "local"
```

远程 host 事件必须丢弃。

适配时必须确认：

- 三个旧锚点各自恰好出现一次；
- 找到的确实是 RPC 管理/连接代码，而不是同名无关字符串；
- `subscribe` 仍可按 `local` host 过滤；
- 官方原函数返回值和控制流未被改变；
- 若锚点消失、重复或上下文语义变化，停止自动替换，先人工分析并记录。

## 3.5 事件和字段契约

当前订阅事件：

```text
turn/started
turn/completed
thread/tokenUsage/updated
item/agentMessage/delta
item/completed
thread/compacted
```

### `turn/started`

使用：

```text
params.threadId
params.turn.id
```

用途：创建当前 task 的新 turn，重置本轮增量统计并记录 TTFT 起始时间。

### `item/agentMessage/delta`

使用：

```text
params.threadId
params.turnId 或 params.turn.id
params.delta
```

用途：接收可见文本增量，使用本地 `js-tiktoken` 估算输出 token，计算最近 `tok/s` 和 task 平均速度。

边界：

- 是可见文本接收速度估算，不是计费速率；
- 只处理当前 task 和当前 turn；
- 只在收到实时增量时更新；
- 停流保留最后一次有效速度；
- 超过 2 秒的停顿不计入平均接收时长。

### `thread/tokenUsage/updated`

读取：

```text
params.tokenUsage.last.totalTokens
params.tokenUsage.total.outputTokens
params.tokenUsage.total.totalTokens
params.tokenUsage.cost
params.tokenUsage.modelContextWindow
```

兼容 snake_case：

```text
last.total_tokens
total.output_tokens
total.total_tokens
model_context_window
```

用途：更新最近上下文占用、会话总 token、累计输出 token、可用会话费用和上下文窗口上限。

边界：

- `cost` 可能缺失，缺失时显示“未提供”，不能自行推断；
- 压缩后上下文可能下降，必须接受新的官方报告；
- 不展示模型名，因为 Codex 已有模型选择栏；
- 本地 tok/s 估算不能替代官方 usage 报告。

### `turn/completed`

读取：

```text
params.turn.status
params.turn.timeToFirstTokenMs
params.turn.time_to_first_token_ms
```

用途：标记完成、中断或失败；完成时优先用官方 TTFT 覆盖本地估算，保留最后有效速度。

### `item/completed` 与 `thread/compacted`

当：

```text
params.item.type === "contextCompaction"
```

或收到 `thread/compacted` 时，清除旧的上下文占用，等待新的 usage 报告，避免继续显示压缩前的 context。

## 3.6 当前 DOM 定位契约

当前依赖的语义标识：

```text
[data-codex-composer-root]
[data-composer-placement="thread"]
[data-above-composer-conversation-id]
[data-above-composer-portal]
[data-app-action-sidebar-thread-active="true"]
[data-app-action-sidebar-thread-id]
[data-app-action-sidebar-thread-kind]
[data-app-action-sidebar-thread-host-id]
[data-composer-navigation-target="permissions"]
[data-composer-navigation-target="add-context"]
```

定位规则：

1. 优先从当前输入框内部 portal 取得 task ID；
2. 用侧栏 active 行校验 task、`kind=local` 和 `host-id=local`；
3. 远程 host、多 task 冲突、多输入框或身份不可靠时隐藏 UI；
4. 有“完全访问”按钮时以它定位，没有时退化到“添加文件和更多”按钮；
5. 不移动、包裹、替换或改变官方按钮；
6. 失焦时不停止后台采集，没有可靠输入框时只隐藏 UI。

## 3.7 UI 和状态行为

- UI 使用独立 Shadow DOM；
- 详情使用顶层 Popover；
- 详情 DOM、曲线 `canvas` 和 `ResizeObserver` 只在展开时创建；
- 收起时销毁详情节点和绘图资源；
- 每个 task 独立维护状态，最多缓存 128 个 task；
- 失焦、切换应用、最小化不退订；
- RPC 连接变化时自动重订阅；
- 本地存储只保存 task 速度的三个数值：最近速度、有效 token 数、有效毫秒数；
- 不保存聊天内容、凭据或完整事件时间线。

## 3.8 官方更新后的适配流程

### A. 只读识别

- 正常退出正式 Codex；
- 复制可信官方安装目录到独立 `staging/<版本>/`；
- 读取包内版本和原版 `app.asar` SHA-256；
- 版本或 hash 未确认时停止，不修改校验值放行。

### B. 重新定位并记录变化

- 找到新的 `webview/index.html`；
- 找到包含 `forHost(`、`subscribe`、`connection` 的新 Renderer chunk；
- 记录旧/新文件名、锚点、代码上下文和失败原因；
- 重新确认 RPC、host、事件、字段和 DOM 标识；
- 锚点不是唯一匹配时停止自动补丁。

### C. 副本构建和真实验收

- 只在副本生成候选 ASAR；
- 用独立程序和独立用户目录启动；
- 验证新建 task、A/B 交错输出、task 切换、失焦、最小化、窄屏、展开/收起、上下文压缩、断线重连；
- 确认原有按钮位置和功能未改变；
- 不截图主屏幕、不复制正式凭据、不终止正式进程。

### D. 正式实装和基线更新

只有副本真实通过且用户明确授权后：

1. 正常退出正式版；
2. 使用 `python3 monitor.py install --verified` 原子替换；
3. 记录原版、bundle、候选 ASAR 三个 hash、备份位置和回滚方式；
4. 正式版重新验收；
5. 只有正式验收成功，才更新 `references/baseline.md` 和本文件的当前基线。

## 3.9 触发重新适配的变化

以下变化不能直接沿用旧版本：

- `app.asar` 路径、Electron 资源布局或 ASAR 结构变化；
- `webview/index.html`、CSP 或脚本加载方式变化；
- RPC chunk 文件名、压缩变量、`forHost`、`connection` 或 `subscribe` 实现变化；
- host 过滤语义变化；
- 事件名、字段名、字段大小写或 usage 报告时机变化；
- 上下文压缩事件或新 usage 报告变化；
- Composer/侧栏 DOM 标识变化；
- Popover、Shadow DOM、ResizeObserver 或 WebView 能力变化；
- 官方增加签名、完整性校验或阻止 ASAR 修改的机制。

更新原则：**先记录变化，再适配；先副本通过，再正式写入；旧 hash 不能证明新版本兼容。**

## 3.10 相关文件

- ASAR 读取和补丁：[`asar.py`](../asar.py)
- 部署入口：[`monitor.py`](../monitor.py)
- 本地 RPC 订阅：[`src/standalone_renderer.js`](../src/standalone_renderer.js)、[`src/host-bridge.js`](../src/host-bridge.js)
- task/输入框定位：[`src/placement.js`](../src/placement.js)
- UI 和统计：[`src/native-metrics.js`](../src/native-metrics.js)
- 版本锁和适配 Skill：[`../.agents/skills/adapt-codex-monitor/references/baseline.md`](../.agents/skills/adapt-codex-monitor/references/baseline.md)、[`../.agents/skills/adapt-codex-monitor/SKILL.md`](../.agents/skills/adapt-codex-monitor/SKILL.md)
