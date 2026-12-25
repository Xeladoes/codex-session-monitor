# 3. 当前版本方案、接口与更新注意事项

本文是适配新版本时的技术基线。它只描述当前已经采用的实现，不重复早期方案比较和开发过程。方案演进见 [01_RESEARCH_AND_DECISIONS.md](01_RESEARCH_AND_DECISIONS.md)，踩坑和修复过程见 [02_DEVELOPMENT_TRACKS_AND_PITFALLS.md](02_DEVELOPMENT_TRACKS_AND_PITFALLS.md)。

## 3.1 当前运行方案

当前候选方案已从旧版 `app.asar` 整包替换迁移为“最小启动集成 + 运行时注入”：

```text
用户级 chatgpt.desktop / wrapper
    ├── 启动外置 monitor agent
    └── 启动官方 Codex + --remote-debugging-address=127.0.0.1
              ↓
        本机 CDP HTTP + WebSocket
              ↓
        外置 agent 注入 adapter + monitor bundle
              ↓
        当前 renderer 的输入框下方监控 UI
              ↓
        当前 task / 主会话 / subagent 各自隔离的指标状态
```

当前实现：

- 不依赖 Codex++；
- 不依赖 MCP Apps；
- 不把完整 bundle 写入 `app.asar`；当前候选对官方安装文件的持久修改为 **0 字节**；
- 用户级 wrapper 只增加 `--remote-debugging-address=127.0.0.1` 和动态 CDP 端口；
- `runtime/agent.mjs` 只监听本机 CDP，发现 Codex/ChatGPT renderer 后注入外置 adapter 和 `dist/codex-session-monitor.js`；
- `Page.addScriptToEvaluateOnNewDocument` 负责页面刷新后的自动恢复，`Runtime.evaluate` 负责当前页面立即挂载；
- 外置 agent 断线时轮询重连；注入失败只记录日志，不影响 Codex 本身；
- 以 `threadId` 为 task 身份，当前页面只显示当前 task，主会话和 subagent composer 分别挂载。

启动和生命周期：

- 复制版：`runtime/start-isolated.sh`（见 3.10.3）；不要在副本使用中运行 `verify-copy.mjs`，它会清理同一 staging 下的进程；
- 用户级集成：`bash runtime/install-user-integration.sh`；包装器在 Codex 退出后结束 agent；
- CDP 仅绑定 `127.0.0.1`，不暴露到局域网；
- 如果 Node、端口或 agent 不可用，wrapper 失败降级为直接启动官方 Codex，不修改官方启动文件。

旧版 ASAR 安装命令只供历史追溯，禁止用于当前交付。构建和打包仍复用 `asar.py` 与 `monitor.py` 的摘要校验，不会因此修改客户端。

## 3.2 当前基线

- 项目版本：`v1.2.1` 候选（复制版验证，未正式安装）；
- Codex Desktop：`26.1212.42035`；
- 平台：Ubuntu 22.04，Linux x86-64；
- 正式 `/usr/lib/chatgpt/resources/app.asar` SHA-256：
  `3c732c6c3c06a99f621e86d8700c2c44062ab2cfb47a8d1f33bd16941cbdfe05`；
- 复制版 `app.asar` SHA-256：同上；只读复制，未写回正式目录；
- 复制版 `webview.asar` SHA-256：
  `aaab86d3a0a19bd242dab60e2f7bb8ad132eeb3d2a9063550b96e084171747b1`；
- 外置 bundle SHA-256：
  `4760667009f6022a6b6ac4514c09f0d1d74a2b8fc6ff3773d566cd0079786838`；
- 版本 adapter：`runtime/adapter-26.1212.42035.js`。

这些 hash 只用于确认当前副本和正式文件边界，不代表其他 Codex 构建兼容。当前 v1.2.1 已在本机正式版安装，用户实际使用未发现问题。

## 3.3 Renderer 加载入口

当前版本不再修改 `webview/index.html` 或任何 ASAR 条目。最新版 `26.1212.42035` 的 renderer 位于独立 `resources/webview.asar`，但监控不写入该文件；外置 agent 通过 CDP 的 `Runtime.evaluate` 和 `Page.addScriptToEvaluateOnNewDocument` 注入。

适配检查：

- Codex 是否接受 `--remote-debugging-address=127.0.0.1` 与 `--remote-debugging-port`；
- `http://127.0.0.1:<port>/json/list` 是否返回 renderer target；
- target URL/title 是否能安全识别 Codex 页面；
- CDP WebSocket 是否支持 `Page.enable`、`Page.addScriptToEvaluateOnNewDocument`、`Runtime.evaluate`；
- renderer 内部本地 RPC 连接是否仍由 adapter 以 fail-closed 方式定位；
- 页面刷新后注册的 new-document script 是否仍执行。

如果上述接口未变，不需要重打 bundle，也不需要重新写入官方安装文件；只需保留当前 adapter。接口变化时只更新 `runtime/adapter-<version>.js` 或外置 agent。

## 3.4 运行时 adapter 与内部 RPC 桥

当前运行时方案不修改 `webview.asar`，也不在 renderer chunk 中插入 RPC 暴露代码。
`runtime/adapter-26.1212.42035.js` 只读取真实 renderer 已经存在的本地连接对象：

```js
globalThis.__codexRoot?._internalRoot?.current
// React fiber 中的对象：{ hostId: "local", rpc: RpcStub }
```

26.1212.42035 不再提供历史版本的 `window.__codexMonitorRpc` 全局。适配器会在官方 React root 的 props/state/dependency 对象中定位已有的本地 host，且只接受 `hostId === "local"`。该版本同时可能短暂出现一个未解析的 `RpcPromise`，适配器必须继续遍历并选择真正可调用的 `[object RpcStub]`，不能把 `RpcPromise` 当作通知桥缓存。

adapter 采用 fail-closed 策略：只有真实本地 `RpcStub` 具有 `subscribe` 方法时才订阅；不会创建 RPC、扫描 webpack 模块、猜测远程 host、读取凭据或自行发起业务网络请求。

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

兼容性边界：

- 复制版 CDP 注入证据只证明 adapter 和 bundle 已进入 renderer；业务验收还必须确认 `CodexMonitorBridge.getState().subscribed === true`；
- 若新版仍能从真实 React root 找到本地 `RpcStub`，只需更新版本 adapter 的版本标识或定位规则；
- 若 React root 暴露位置、`RpcStub` 的 `toString` 标识、`subscribe` 契约、host 过滤或事件字段变化，只改外置 adapter/兼容层并在复制版重测；
- 早期 `app.asar` 方案使用的压缩锚点仅保留在历史文档和旧脚本中，不是当前运行时方案的安装步骤。

## 3.5 事件和字段契约

当前订阅事件：

```text
turn/started
turn/completed
thread/tokenUsage/updated
item/agentMessage/delta
item/started
item/completed
thread/compacted
```

### `turn/started`

使用：

```text
params.threadId
params.turn.id
```

用途：创建当前 task 的新 turn，重置本轮增量统计并记录第一步的估算起点。

### `item/agentMessage/delta`

使用：

```text
params.threadId
params.turnId 或 params.turn.id
params.itemId（可用时）
params.delta
```

用途：接收可见文本增量，使用本地 `js-tiktoken` 估算输出 token，计算最近 `tok/s` 和 task 平均速度。

**速度分子和分母必须来自同一段可见正文。** 只对 `item/agentMessage/delta` 分词，使用 `performance.now()` 计算间隔。首包建立时间和 token 基线，接收它之前的时间未知，不将首包计入速率分子。后续短分片合并分词以减小拆词误差，内存尾段在 1024 字符、切段或结束时清空，不持久化正文。

- 更换 turn、消息结束或切换、工具开始/结束、断线、压缩或文字间隔超过 2 秒都切断接收区间。思考、工具输出、TTFT、等用户输入和最后一字后的等待均不进入速度。
- 最近速度取当前段最近 2 秒内的 token 差 / 首末文字时间差。至少 3 个不同时刻、跨度至少 500 ms、token 差为正才更新；这些是本项目的抗合包阈值，并非模型限速。短回复只更新首字延迟，不猜速度，停流保留上次有效读数。曲线使用同一速度值，不再对每对毫秒级回调单独求商。
- 会话平均速度 = 所有已达采样要求的段的有效 token 增量之和 / 对应秒数之和。滚动窗口不重复计数。批量传输或渲染延迟仍可影响测量，不能把本地接收速度当成后端生成速度。

### 分步首字延迟：`turn/started`、`item/started`、`item/completed`

精简栏 `TTFT` 为最近一次，`AVG` 为当前 task 已测到的全部有效首字延迟的算术平均；展开显示中文、估算标记和样本数。每个 `threadId` 独立保存 `latestMs / totalMs / count`，新一轮有结果前保留上次读数。不使用整轮 `turn.timeToFirstTokenMs` 覆盖分步结果。

1. 第一段从 `turn/started` 起算；只在本段第一条包含非空白文字的 `item/agentMessage/delta` 结算一次。推理事件、计划、空消息、工具启动和 stdout 都不是回复首字。
2. 以 `threadId + turnId + item.id` 配对 `commandExecution`、`mcpToolCall`、`dynamicToolCall`、`collabAgentToolCall`、`fileChange`、`webSearch`、`imageGeneration`、`imageView`。进入工具时放弃尚无正文的等待；并行工具全部完成时，才开始下一次等待。纯工具步骤无可见首字，不记零、不跨段累加。中断、重连和缺失配对不补造样本。
3. 例：工具执行 14 分钟，返回后 300 ms 首次收到正文，这次记 **300 ms**。若下一条纯文字请求耗时 100 ms，最近为 100 ms，平均为 200 ms。工具执行耗时既不是 TTFT，也不是 tok/s 的分母。
4. 当前 renderer 没有逐次 HTTP 发出时间。任务开始和最后一个工具返回是请求起点的近似值；仍可能包含调度、排队、推理和事件转发。未来如果宿主提供与步骤严格关联的发送时间，优先替换起点；不能按到达顺序跨 task 匹配代理日志。

**实现对照**（2026-12-24 查阅源码）：[Token Pulse](https://github.com/caprimoon/codexpp-token-pulse/blob/main/tokenlens.js) 的 `codexPlusUsageSettledSpeed` 过滤短采样，按总量和总时长计算；[DeepSeek Harness 的 stepMetrics](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/client-ui-stats/src/client/stats-fold.ts#L630-L646) 分开首 token 前等待和解码，[汇总](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/experimental/client-ui-stats/src/client/stats-totals.ts#L29-L33) 对有效时间加权。其 `isTokenDelta` 也接受推理和工具分片，本插件按用户要求仅认正文。[vLLM 的 compute_tpot](https://github.com/vllm-project/vllm/blob/main/vllm/benchmarks/lib/utils.py) 扣除首 token 和 TTFT；本插件看到的是文字包，基线相应改为首包。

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

### 精简栏布局规则（当前版本）

- 监控节点使用绝对定位覆盖官方 leading-controls 后面的既有空白区，不进入 Codex 原有 flex 流，因此不能推动模型选择、发送等原有控件。
- `tok/s` 使用固定字号；不再按剩余宽度缩小字体。
- 精简栏先按实际文本宽度测量完整内容，再依次隐藏 `cost`、`context`、`TTFT/AVG` 延迟；状态灯和 `tok/s` 始终保留（若连最小状态条都无法容纳，仍以 placement 几何门禁为准）。
- `TTFT` / `AVG` 首字延迟在有空间时同时显示；窗口最窄时两者一起隐藏，仅保留状态灯和 tok/s。

### `turn/completed`

读取：

```text
params.turn.status
```

用途：标记完成、中断或失败；丢弃未结算等待，不重写首字延迟，保留最近速度。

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
3. 远程 host、身份不可靠或单个 composer 无法确认 task 时隐藏该 composer 的 UI；多个可见本地 composer（主会话和 subagent）分别显示各自 task 的 UI；
4. 有“完全访问”按钮时以它定位，没有时退化到“添加文件和更多”按钮；
5. 不移动、包裹、替换或改变官方按钮；
6. 失焦时不停止后台采集，没有可靠输入框时只隐藏 UI。

## 3.7 UI 和状态行为

- UI 使用独立 Shadow DOM；每个可见 composer（主会话或 subagent）各有一个独立监控 view；
- 详情使用顶层 Popover；
- 曲线展示当前 task 最后一次有效样本往前的最近 300 秒；停流后重新展开仍保留上次曲线，新 turn 不清空历史；
- 详情 DOM、曲线 `canvas` 和 `ResizeObserver` 只在展开时创建；曲线调度不会因连续 observer 回调反复取消首个待绘制帧；
- 收起时销毁详情节点和绘图资源；
- 每个 task 独立维护状态，最多缓存 128 个 task；
- 失焦、切换应用、最小化不退订；
- RPC 连接变化时自动重订阅；
- 按 task 将数值快照、速度累计及最近 300 秒的曲线一起保存至 IndexedDB（每个 task 上限 8192 个样本）；旧版 `state:v2` 只沿用用量等信息，不继承旧速度和旧 TTFT；
- 不保存聊天内容、凭据或完整事件时间线。

## 3.8 开发、更新与验收流程

**默认交付到“副本可看、脚本可装”为止；用户确认后再实装，实装后需记录正式版实际使用结果。** 先在同版本的真实副本复现，再修改外置代码，用最终构建重测。保留副本给用户确认，不关闭正式 Codex，不自动安装、推送或发布。下列步骤同时适用于日常修复和官方升级适配。

### A. 确认基线，选对副本

1. 在源码根目录检查 `git status --short`，保留已有改动。记录 `dpkg-query -W chatgpt`、官方 `resources/app.asar` 和 `resources/webview.asar` 的 SHA-256；核对原图标启动链、用户级 `.integration-v1.json` 和已安装脚本摘要。区分**已安装、当前进程实际加载、仓库待测**三个版本，不能凭 `dist/` 推断正在运行的版本。
2. **插件功能或故障**：优先复用同版本、两个 ASAR 摘要均相同的隔离副本和测试会话。**官方升级**：入口和接口仍正常时无需重装；需要适配时，从当前官方安装目录新建 `staging/<版本>-copy/`，不覆盖旧副本。启动与身份核验见 [3.10.3](#3103-启动与识别真实副本)。
3. 每次操作前核对副本路径、PID、独立 profile、回环端口和目标页面。身份不明就停，不用主屏截图、窗口标题或端口号代替核验。测试请求只发到副本专用 task，不改正式配置，不复制账号、凭据或会话。

### B. 先复现，再做最小修改

- 先用已安装版本对应的代码跑一遍用户操作，记录预期、实际和对照组。采集问题分四处检查：宿主有没有通知 → 是否归入正确的 `threadId/turnId` → 数值是否落盘 → 切回后界面是否读到。只记录事件类型、相对时间、次数和数值，不保存正文。未复现时说明证据缺口，不把猜测写成根因。
- 日常修复只改对应模块，并补能让旧版失败、新版通过的定向测试。官方升级按 [3.9](#39-触发重新适配的变化) 检查启动、CDP、RPC、事件与 DOM；接口没变就复用，变化时只改受影响的外置层。不要改官方 ASAR 或重做界面。
- 首次检出或锁文件变化运行 `npm ci`。改完执行 `npm run build` 和相关测试，记录 bundle、adapter、agent 的 SHA-256。**构建不等于加载**：`runtime/agent.mjs` 在启动时读取脚本。调试时可只在已核验的空闲副本销毁旧订阅、重载候选；最终验收必须让副本 agent 加载最终文件，并确认页面重载后仍使用它们。不要重复注入、批量杀进程或中断在途请求。

### C. 在真实副本验收最终构建

先用 3.10.3 的探针确认原生输入框、挂载位置和订阅。探针成功不代表指标正确。**按用户实际出错的时机操作**；失败就回到 B，修复后重跑，不拿另一个构建的结果交付。

| 验收项 | 操作与通过条件 |
|---|---|
| 后台采集 | 记录 A、B 的初值。A 发请求，**首字前**切到 B，B 也发请求。留在 B，检查 IndexedDB `codex-session-monitor` 的 `tasks` 中 A 已更新，再切回核对最近值、平均值与次数。只在完成后切换不能证明后台采集。 |
| 流式与恢复 | 正文输出中切走，核对后台增量仍增长；待任务完成后重载副本，再打开 A、B，数值应分别恢复且不重复计数。单包只验证首字和保留旧速度，另用连续多包验证新速度。 |
| 相关功能 | 改动涉及工具、主会话和 subagent、窗口失焦、窄屏或详情时，复测对应场景。检查原控件位置不动、展开才绘图、收起不停止采集。 |

明确区分**真实副本实测、自动化模拟、未验收**。没拿到真实通知或原生输入框时不能宣称业务通过。故障对照、聚合读数和结果留在本地；不要把探针原始输出、profile、真实任务 ID 或日志放入发布包。

#### 锁定验收文件，交付安装命令

1. 真实验收通过后，按实际变更同步 `package.json` / `package-lock.json`、`asar.py` 的 `BUNDLE_SHA256`、`runtime/install-user-integration.sh` 的三项 `hashes`、3.2 和 Skill 的 `references/baseline.md`。分别标记副本候选和正式验收状态。不能只改校验值来绕过失败。
2. 在源码根目录完成全量检查。`npm test` 已包含临时环境安装、重装和卸载测试；它与打包都会重新构建，最后须比对三项摘要与实测文件一致。若不一致，回到 B、C 重新加载和验收。

```bash
npm test && npm run package && (cd dist && sha256sum -c SHA256SUMS) && git diff --check
sha256sum dist/codex-session-monitor.js runtime/adapter-26.1212.42035.js runtime/agent.mjs
```

3. 向用户简述原因、修复、实测数据和限制，说明副本是否保留、正式版是否变化。**直接给一条带本机绝对路径的安装命令**，不要让用户建脚本或切目录。下列命令只打印交付文本，不执行安装：

```bash
printf 'bash %q\n' "$PWD/runtime/install-user-integration.sh"
```

### D. 交付与卸载

由用户执行交付命令，或在用户明确授权代装后执行。已构建的源码目录和已校验的 Release 解压目录都可直接安装。脚本不会启动或关闭 Codex；安装后由用户完全退出正式版一次，再从原图标启动。确认正式版功能后才把候选标为正式通过。GitHub 推送和 Release 发布另需用户要求。

默认安装位置为 `~/.local/share/codex-session-monitor/`（若设置 `XDG_DATA_HOME`，使用该目录下的 `codex-session-monitor/`）。运行时和卸载脚本会复制过去，不依赖原仓库。`.integration-v1.json` 记录受管文件摘要，旧备份不会被接管。正式启动不调用 `prepare-copy-cc-switch.sh`。每次启动动态选择本机端口，避免与调试副本共用。默认日志目录为 `~/.local/state/codex-session-monitor/`。

1. 安装范围仅为当前用户。`~/.local/share/applications/chatgpt.desktop` 对应官方 deb 的 `/usr/share/applications/chatgpt.desktop`，不是另一套 `/opt/codex-desktop` 的 `codex-desktop.desktop`。不运行旧 `install-formal.sh`，不改 ASAR、正式 profile 或 CC Switch 配置，不需要 sudo。若已有同名自定义用户入口，先核实归属，不要覆盖。
2. 安装后正常完全退出正式客户端一次，再从系统应用菜单点原图标；只关窗口可能仍有后台进程。不要直接运行 `/usr/bin/chatgpt` 或双击系统目录的 `.desktop` 文件，这两种方式绕过用户级入口。若收藏栏仍关联旧客户端，从应用菜单重新固定正确的图标。
3. 打开本地任务并接收连续文字，检查权限按钮右侧的监控条、最近/平均首字延迟和速度；切换任务后再切回，确认最近/平均首字延迟独立。安装成功不等于已订阅真实消息。CDP 仅绑定 `127.0.0.1`，但本机其他进程可能控制窗口，只在可信机器使用。
4. 官方升级后若桌面 ID、启动路径及内部接口未变，用户级文件通常仍有效。插件自身更新后需重跑安装脚本再重启。若无显示，先核对入口、版本及两个 ASAR 的 SHA，再按 3.4 和 3.6 复查内部接口；不要用旧 ASAR 覆盖新版。

回退：由用户执行下列命令，完全退出后从原图标重启。保留用户数据和旧版备份。

```bash
bash "${XDG_DATA_HOME:-$HOME/.local/share}/codex-session-monitor/uninstall-user-integration.sh"
```

## 3.9 触发重新适配的变化

以下变化不能直接沿用旧版本：

- CDP 启动参数、端口生命周期、`/json/list` 或 WebSocket 协议行为变化；
- renderer target 的 URL/title 识别条件变化；
- `Page.addScriptToEvaluateOnNewDocument` 或 `Runtime.evaluate` 被 CSP/权限阻断；
- 本地 RPC 桥名称、`subscribe` 契约、host 过滤语义变化；
- 事件名、字段名、字段大小写或 usage 报告时机变化；
- 上下文压缩事件或新 usage 报告变化；
- Composer/侧栏 DOM 标识变化；
- Popover、Shadow DOM、ResizeObserver 或 WebView 能力变化；
- 官方启动器参数或 desktop entry 行为变化。

发现变化时返回 [3.8 开发、更新与验收流程](#38-开发更新与验收流程)。版本号变化本身不要求用户重装。


## 3.10 复制版调试与 CC Switch 配置

当前操作直接看 [3.10.3](#3103-启动与识别真实副本)。3.10.1 仅供历史追溯，不执行旧版 ASAR 补丁。

### 3.10.1 v9 的复制方式

历史 v9 不是直接在正式进程上调试，而是按下面方式建立独立副本：

1. 读取正式 `/usr/lib/chatgpt/resources/app.asar`，先校验版本和 SHA-256；当时版本为 `26.1111.71025`。
2. 在项目内 `codex-monitor/copy-client/staging/<版本>-<原版 SHA 前缀>/` 保存候选 `app.patched-v9.asar`，不覆盖正式 `app.asar`。
3. 复制 `/usr/lib/chatgpt/ChatGPT` 到 `runtime-v9/ChatGPT`；运行时资源目录从正式安装目录以只读符号链接复用，`resources/app.asar` 单独替换为候选包，`app.asar.unpacked` 复制到副本。
4. 使用独立 `isolated-home-v9/` 作为 `HOME`，并把 Codex 配置放在 `isolated-home-v9/.codex/`；Chromium 用户数据另放在独立 `--user-data-dir`。正式账号目录不作为副本用户目录直接使用。
5. 通过副本的日志目录和 renderer 调试工具观察启动、app-server、RPC 与 UI；失败时保留副本日志，不修改正式文件。

历史实现和证据位置：

- 复制来源：[`codex-monitor/copy-client/stage_copy.py`](../../codex-monitor/copy-client/stage_copy.py)
- 隔离运行时：[`codex-monitor/copy-client/prepare_runtime.py`](../../codex-monitor/copy-client/prepare_runtime.py)
- 历史副本配置：`codex-monitor/copy-client/staging/26.1111.71025-b5d8ab465870/isolated-home-v3/.codex/config.toml`
- 历史运行日志：`codex-monitor/copy-client/staging/26.1111.71025-b5d8ab465870/isolated-runtime-live*.log`

### 3.10.2 CC Switch 为什么不需要登录

本机 CC Switch 已经提供本地 OpenAI Responses 兼容代理，因此复制版不需要复用正式 Codex 登录凭据。历史副本的 `.codex/config.toml` 使用的是以下**非敏感配置结构**：

```toml
model_provider = "custom"
model = "<当前可用模型>"
model_catalog_json = "/home/<用户>/.codex/cc-switch-model-catalog.json"

[model_providers.custom]
name = "custom"
base_url = "http://127.0.0.1:15721/v1"
wire_api = "responses"
experimental_bearer_token = "PROXY_MANAGED"
requires_openai_auth = false
```

其中：

- `base_url` 指向 CC Switch 本机代理，不是远端 API 地址；
- `requires_openai_auth = false` 表示 Codex 不应要求 OpenAI 登录；
- `PROXY_MANAGED` 是本机代理管理的占位值，不是要提交到仓库的密钥；
- `cc-switch-model-catalog.json` 可以只读引用本机已有的模型目录，但不能把真实密钥、Cookie 或正式用户数据复制到 staging；
- 启动复制版前应先检查 `127.0.0.1:15721` 代理确实可用，并使用一个最小请求确认 CC Switch 返回；请求日志不得打印密钥。

如果复制版仍显示登录页，优先检查：

1. 副本的 `HOME`/`CODEX_HOME` 是否真的指向隔离目录；
2. 隔离 `.codex/config.toml` 是否包含 `custom` provider、正确 `base_url` 和 `requires_openai_auth = false`；
3. `model_catalog_json` 是否可读，且当前模型确实在 CC Switch 目录中；
4. 本机 CC Switch 代理是否监听 `127.0.0.1:15721`；
5. Codex app-server 是否读取了副本的配置，而不是因为环境变量或启动器回退到正式配置。

### 3.10.3 启动与识别真实副本

下面以 `26.1212.42035` 为例，在源码根目录执行。换官方版本时，先核对 `start-isolated.sh` 的 adapter 路径、`verify-copy-business.mjs` 的副本目录、版本和预期 SHA，以及安装、打包和测试中的版本引用。**只改端口不会改变探针校验的文件。**

**有副本先核对，不重复启动。** 检查两个摘要与正式安装一致；若目录不存在才复制。遇到同名但内容不同的目录，先查明来源，不覆盖、不混用。新建副本只复制程序文件，不复制正式用户目录。

```bash
stage="$PWD/staging/26.1212.42035-copy"
profile="$stage/profile-cc-switch"
port=19236  # 示例；已有副本使用其实际端口，新启动选空闲端口
if [ ! -e "$stage" ] && [ ! -L "$stage" ]; then
  mkdir -p "$PWD/staging" && cp -a /usr/lib/chatgpt "$stage"
fi
sha256sum /usr/lib/chatgpt/resources/{app,webview}.asar "$stage"/resources/{app,webview}.asar
ss -Hlntp "sport = :$port"
```

**仅在没有同 profile 运行进程、端口空闲且候选已构建时启动**。本机已配置 CC Switch，先检查代理和模型目录。若环境不同，先解决测试后端，不借用正式登录信息。启动脚本自动准备隔离 `HOME`、`CODEX_HOME`、`--user-data-dir` 和非敏感 provider 配置。需要指定模型时再设置 `CODEX_MONITOR_COPY_MODEL`。

```bash
test -r "$HOME/.codex/cc-switch-model-catalog.json" &&
curl --noproxy '*' --max-time 5 -fsS -o /dev/null http://127.0.0.1:15721/v1/models &&
CODEX_MONITOR_COPY_STAGE="$stage" CODEX_MONITOR_COPY_PROFILE="$profile" \
CODEX_MONITOR_CDP_PORT="$port" bash runtime/start-isolated.sh
```

**连接前再核验**：在另一终端设置同样的 `stage`、`profile` 和 `port`，用 `ss -Hlntp "sport = :$port"` 找到监听 PID。确认只监听 `127.0.0.1`、`/proc/<PID>/exe` 指向 `$stage/ChatGPT`、命令行的 `--user-data-dir` 为 `$profile/user-data`，并核对 `/json/list` 中的副本 renderer。核对完再打开副本测试 task，等原生输入框就绪后执行：

```bash
CODEX_MONITOR_CDP_PORT="$port" node runtime/verify-copy-business.mjs
```

核对 `realComposerAvailable`、`monitorMountedInRealLeadingControls`、`monitorSubscribed` 均为 `true`。副本日志默认在 `$profile/monitor-agent.jsonl`，探针写入 `$stage/real-renderer-evidence.json`，仅供本机排查。**不要运行 `runtime/verify-copy.mjs`**：它可能清理同一 staging 的其他进程。验收结束撤销临时诊断订阅，保留副本和正常监控，供用户查看。

## 3.11 相关文件

- 外置 CDP agent：[`runtime/agent.mjs`](../runtime/agent.mjs)
- 版本适配器：[`runtime/adapter-26.1212.42035.js`](../runtime/adapter-26.1212.42035.js)
- 复制版启动/验证：[`runtime/launch-copy.sh`](../runtime/launch-copy.sh)、[`runtime/verify-copy-business.mjs`](../runtime/verify-copy-business.mjs)
- 用户级安装/卸载：[`runtime/install-user-integration.sh`](../runtime/install-user-integration.sh)、[`runtime/uninstall-user-integration.sh`](../runtime/uninstall-user-integration.sh)
- 生命周期验收：[`runtime/verify-lifecycle.mjs`](../runtime/verify-lifecycle.mjs)
- 本地 RPC 订阅：[`src/standalone_renderer.js`](../src/standalone_renderer.js)、[`src/host-bridge.js`](../src/host-bridge.js)
- task/输入框定位：[`src/placement.js`](../src/placement.js)
- UI 和统计：[`src/native-metrics.js`](../src/native-metrics.js)
- 历史 ASAR 工具（当前不调用）：[`asar.py`](../asar.py)、[`monitor.py`](../monitor.py)、[`install-formal.sh`](../install-formal.sh)
- 版本锁和适配 Skill：[`../.agents/skills/adapt-codex-monitor/references/baseline.md`](../.agents/skills/adapt-codex-monitor/references/baseline.md)、[`../.agents/skills/adapt-codex-monitor/SKILL.md`](../.agents/skills/adapt-codex-monitor/SKILL.md)

## 3.12 后台持久记录与 task 切换修复（v1.2.1）

- 统计订阅在 renderer 生命周期内始终独立于当前 composer；切换 task、失焦、最小化或没有输入框不会停止接收。
- 每个 task 的数值快照和最近 300 秒曲线写入独立 IndexedDB `codex-session-monitor/tasks`，不再依赖宿主 localStorage 的剩余配额；没有新记录时只读兼容旧 `state:v4` / `speed:v2`。数据库失败时仍退回当前 renderer 内存，不能伪造历史数值。
- task 尚未加载完数据库时先缓存已到达的通知，按原始到达的 `performance.now()` 继续处理，避免切换瞬间漏掉 TTFT 或正文增量。
- 容忍部分事件乱序：用量或正文先于 `turn/started` 时按较新的 UUIDv7 turn 接续；旧 turn 不得覆盖新 turn。无法确认请求起点时不补造 TTFT。
- 速度仍只认连续可见正文；单包/合包只更新 TTFT，不猜 tok/s。精简栏悬停提示会说明“本轮仅收到一个正文包”或采样不足。
- 新增 `tests/background-store.cjs` 覆盖 localStorage 写满、首字前切换、后台工具/正文、重载恢复和 task 隔离。
- 首次收到新轮、首字、首个有效速度和收到终态时立即提交；连续正文期间约每秒保存，切换或隐藏时刷新未提交记录。验收时应在 A 首字前切到 B，在 B 中核对 A 已落盘，最后切回并重载确认。没有订阅时漏掉的历史包与缺失的起点不回填。
