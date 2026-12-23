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

- 复制版：`runtime/start-isolated.sh`（见 3.10）；不要在副本使用中运行 `verify-copy.mjs`，它会清理同一 staging 下的进程；
- 用户级集成：`bash runtime/install-user-integration.sh`；包装器在 Codex 退出后结束 agent；
- CDP 仅绑定 `127.0.0.1`，不暴露到局域网；
- 如果 Node、端口或 agent 不可用，wrapper 失败降级为直接启动官方 Codex，不修改官方启动文件。

旧版 `monitor.py`、`asar.py` 和 `install-formal.sh` 保留作历史回滚/追溯工具，不属于当前方案的安装路径。

## 3.2 当前基线

- 项目版本：`v1.1.0`，当前正式采用运行时注入方案；
- Codex Desktop：`26.1212.42035`；
- 平台：Ubuntu 22.04，Linux x86-64；
- 正式 `/usr/lib/chatgpt/resources/app.asar` SHA-256：
  `3c732c6c3c06a99f621e86d8700c2c44062ab2cfb47a8d1f33bd16941cbdfe05`；
- 复制版 `app.asar` SHA-256：同上；只读复制，未写回正式目录；
- 复制版 `webview.asar` SHA-256：
  `aaab86d3a0a19bd242dab60e2f7bb8ad132eeb3d2a9063550b96e084171747b1`；
- 外置 bundle SHA-256：
  `3f0f7e1a57d3d467176c8a341cd6a09c787c8b3b3ba557a6f98fa40430c60c6a`；
- 版本 adapter：`runtime/adapter-26.1212.42035.js`。

这些 hash 只用于确认当前副本和正式文件边界，不代表其他 Codex 构建兼容。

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
- `tok/s` 和 task 平均只累计连续实时文本增量之间的有效接收时长；
- TTFT、首包前等待、用户未发起新消息的等待时间不计入速度；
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

### 精简栏布局规则（当前版本）

- 监控节点使用绝对定位覆盖官方 leading-controls 后面的既有空白区，不进入 Codex 原有 flex 流，因此不能推动模型选择、发送等原有控件。
- `tok/s` 使用固定字号；不再按剩余宽度缩小字体。
- 精简栏先按实际文本宽度测量完整内容，再依次隐藏 `cost`、`context`、`TTFT`；状态灯和 `tok/s` 始终保留（若连最小状态条都无法容纳，仍以 placement 几何门禁为准）。
- TTFT 字段固定存在，尚无值时显示 `TTFT —`；task 切换不会因为首包尚未到达而移除该字段。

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
- 本地存储只保存 task 速度的三个数值：最近速度、有效 token 数、有效毫秒数；
- 不保存聊天内容、凭据或完整事件时间线。

## 3.8 官方更新后的适配流程

### A. 只读复制和基线记录

- 不关闭或修改正在运行的正式 Codex；若需要读取安装文件，只读复制到独立 `staging/<版本>-copy/`；
- 使用隔离 `HOME`、`--user-data-dir` 和 profile；禁止复制正式凭据；
- 记录新版本、正式 `app.asar` SHA、复制版 `app.asar` SHA、CDP 端口和 adapter 版本；
- 版本或 hash 未确认时停止，不修改校验值放行。

### B. 先检查稳定接口，再最小更新外置适配器

依次检查：

1. Codex 是否接受 `--remote-debugging-address=127.0.0.1` 与动态 `--remote-debugging-port`；
2. `/json/list` 是否返回 Codex renderer target，WebSocket 是否支持 `Page.addScriptToEvaluateOnNewDocument` 与 `Runtime.evaluate`；
3. 页面刷新后 new-document script 是否恢复注入；
4. 真实 React root 中是否仍能定位 `hostId === "local"` 的官方 `RpcStub`，以及它的 `subscribe`、host 过滤和事件字段是否兼容；
5. Composer、task、主会话和 subagent 的 DOM 语义标识是否仍可定位。

接口未变时不重打 Codex、不写入 `app.asar`，可以继续使用外置 bundle 和 adapter；仅版本变化时新增/更新 `runtime/adapter-<version>.js`。接口变化时只修改 `runtime/agent.mjs` 或 adapter/DOM 兼容层。

### C. 复制版启动、测试和证据

```bash
npm ci
npm test
# 有真实副本运行时，只对该副本使用下列只读探针，端口按启动参数填写
CODEX_MONITOR_CDP_PORT=19230 node runtime/verify-copy-business.mjs
node runtime/verify-lifecycle.mjs
```

必须保留 `staging/<版本>-copy/runtime-evidence.json`、`runtime-agent.jsonl` 和 `real-renderer-evidence.json`，并区分：

- **真实验证**：复制版启动、隔离 profile、CDP 就绪、target 发现、脚本注入日志、正式 `app.asar` SHA 未变化；如果复制版有真实 composer，还要检查监控 host 直接位于官方 `[data-composer-leading-controls]` 内；
- **单元契约验证**：`tests/` 中的 DOM fixture/stub 只验证纯函数、状态机和注入代理，不是 Codex 效果截图，不得冒充真实业务验收；
- **未验证项**：若未登录或没有真实 composer/后端事件，必须明确写“未验收”，不能声称真实输入框 UI、真实 task 事件或真实 subagent 页面已经通过。

### D. 交付与卸载

当前方案不需要正式 `app.asar` 实装。复制版通过后，用户明确要求时才执行：

```bash
bash runtime/install-user-integration.sh
```

脚本以本机 `chatgpt` deb 为目标，使用 `/usr/bin/python3` 和支持 `fetch` 的 Node.js（本机验证为 22）。从源码新建工作区时先执行 `npm ci && npm run build`；本机已验收的目录直接用上面的安装命令，不需要再次构建。脚本会校验 bundle、adapter、agent 三个文件的 SHA-256。重新开发需先在副本验收再更新脚本中的 `hashes`，不能通过跳过校验安装。

默认安装位置为 `~/.local/share/codex-session-monitor/`（若设置 `XDG_DATA_HOME`，使用该目录下的 `codex-session-monitor/`）。运行时和卸载脚本会复制过去，不依赖原仓库。`.integration-v1.json` 记录受管文件摘要，旧备份不会被接管。正式启动不调用 `prepare-copy-cc-switch.sh`。每次启动动态选择本机端口，避免与调试副本共用。默认日志目录为 `~/.local/state/codex-session-monitor/`。

1. 安装范围仅为当前用户。`~/.local/share/applications/chatgpt.desktop` 对应官方 deb 的 `/usr/share/applications/chatgpt.desktop`，不是另一套 `/opt/codex-desktop` 的 `codex-desktop.desktop`。不运行旧 `install-formal.sh`，不改 ASAR、正式 profile 或 CC Switch 配置，不需要 sudo。若已有同名自定义用户入口，先核实归属，不要覆盖。
2. 安装后正常完全退出正式客户端一次，再从系统应用菜单点原图标；只关窗口可能仍有后台进程。不要直接运行 `/usr/bin/chatgpt` 或双击系统目录的 `.desktop` 文件，这两种方式绕过用户级入口。若收藏栏仍关联旧客户端，从应用菜单重新固定正确的图标。
3. 打开本地任务并接收连续文字，检查权限按钮右侧的监控条、TTFT 和速度；切换任务后再切回，确认数值独立。安装成功不等于已订阅真实消息。CDP 仅绑定 `127.0.0.1`，但本机其他进程可能控制窗口，只在可信机器使用。
4. 官方升级后若桌面 ID、启动路径及内部接口未变，用户级文件通常仍有效。插件自身更新后需重跑安装脚本再重启。若无显示，先核对入口、版本及两个 ASAR 的 SHA，再按 3.4 和 3.6 复查内部接口；不要用旧 ASAR 覆盖新版。

回退：在同一项目目录执行下列命令，完全退出后从原图标重启。保留用户数据和旧版备份。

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

更新原则：**先只读复制，再最小更新外置 adapter；先复制版通过，再考虑用户级启动集成；旧 hash 不能证明新版本兼容。**


## 3.10 旧 v9 复制版调试方法与 CC Switch 无登录配置

这一节记录历史 v9 实装时已经实际使用过的复制和调试方法，作为后续复制版验收的参考；它不表示当前方案要恢复修改 `app.asar`。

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

### 3.10.3 当前复制版继续开发的标准命令

当前外置运行时方案仍然禁止合成界面。复制版启动脚本现在会自动完成以下隔离工作：

- `HOME` 指向复制版专用目录；
- `CODEX_HOME=$HOME/.codex`，不读取或复制正式 `~/.codex`；
- Electron 使用独立 `--user-data-dir`；
- 只生成包含 `custom` provider 的非敏感 `config.toml`；
- `model_catalog_json` 只读引用宿主机的 `cc-switch-model-catalog.json`；
- `experimental_bearer_token = "PROXY_MANAGED"` 只是占位值，不是密钥。

已有副本时不要重复启动，直接用该副本的端口执行第 4 步。以下示例要求 `staging/26.1212.42035-copy/` 已准备好，且第 3 步所用 profile 与端口未占用：

```bash
# 1. 检查 CC Switch 本地代理；不要输出响应正文、token 或 Cookie
ss -ltn | grep ':15721'
curl --noproxy '*' --max-time 5 -sS -D - -o /dev/null http://127.0.0.1:15721/v1/models

# 2. 如需指定模型，显式传入非敏感模型 slug；不传则从本机模型目录选第一个 slug
export CODEX_MONITOR_COPY_MODEL='gpt-6-astra'

# 3. 启动外置 agent 和真实 Codex 副本（可与旧复制版并行，使用不同 profile/端口）
CODEX_MONITOR_COPY_STAGE="$PWD/staging/26.1212.42035-copy" \
CODEX_MONITOR_COPY_PROFILE="$PWD/staging/26.1212.42035-copy/profile-cc-switch" \
CODEX_MONITOR_CDP_PORT=19230 \
bash runtime/start-isolated.sh

# 4. 在另一个终端的同一项目目录执行；没有真实 composer 就记录“未验收”
CODEX_MONITOR_CDP_PORT=19230 node runtime/verify-copy-business.mjs
```

也可以只生成隔离配置而不启动客户端：

```bash
CODEX_MONITOR_HOST_HOME="$HOME" \
CODEX_MONITOR_COPY_MODEL='gpt-6-astra' \
bash runtime/prepare-copy-cc-switch.sh \
  "$PWD/staging/26.1212.42035-copy/profile-cc-switch"
```

`runtime/prepare-copy-cc-switch.sh` 是本次新增的安全配置生成脚本：它只从模型目录读取模型 slug，不复制正式配置、账号、密钥、Cookie 或历史会话。验收脚本不得创建 `synthetic surface`、`synthetic composer` 或伪造 RPC 事件来冒充真实业务效果。只有真实复制版出现官方 composer，并且监控节点直接位于该 composer 的 `[data-composer-leading-controls]` 内时，才可以报告“原生界面已验收”。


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
