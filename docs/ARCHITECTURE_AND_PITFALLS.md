# 架构演进与关键踩坑记录

> 本文是 `codex-session-monitor` 的设计决策、失败尝试和适配依据。它不是普通使用说明，而是后续升级 Codex Desktop 时必须先阅读的“为什么这样改、哪些地方不能盲改”的记录。

## 1. 当前结论

本项目最终采用 **直接给官方 Codex Desktop 的 Renderer 注入独立监控组件** 的方案：

```text
官方 Codex Desktop
    ↓
Renderer 内部本地 RPC 事件桥
    ↓
独立 Shadow DOM 监控组件
    ↓
按 thread/task 分开的指标状态
    ↓
当前输入框下方的精简栏 + 按需展开的详情浮层
```

当前实现：

- 不依赖 Codex++。
- 不依赖 MCP Apps。
- 不依赖额外常驻服务、代理或独立窗口识别器。
- 仍由官方 Codex Desktop 的正常启动方式启动。
- 只在本机 `app.asar` 副本中加入监控脚本，并在正式安装前经过副本验证。
- 以 `threadId` 为任务身份；切换 task 后只渲染对应 task 的状态，后台仍继续接收并维护其他 task 的状态。

因此，Codex++ 可以卸载，当前已经发布的这个实现仍可工作。Codex++ 只是早期调研和验证阶段的候选宿主，不是最终运行时依赖。

## 2. 目标与不可妥协的约束

最初需求不是一个普通的悬浮计时器，而是：

1. 在当前 Codex 会话的输入框下方显示统计信息，靠近“完全访问”，不能改变原有按钮的位置。
2. 统计必须属于当前 task；切换 task 后显示立即跟随当前 task。
3. 窗口变窄时逐级减少信息，最小时只保留状态灯和 `tok/s`。
4. 展开详情时才创建详情内容和最近 60 秒曲线；收起时不提前渲染曲线。
5. 失焦、切换到其他窗口、最小化时监控仍然持续工作，不能因为 UI 不可见就停止订阅或暂停统计。
6. 需要支持当前上下文占用、会话总 token、累计输出、TTFT、可用时的会话费用，以及最近速度和 task 全局平均速度。
7. 不复制官方客户端到仓库或 Release，不泄露本机配置、凭据、聊天记录和真实 task 数据。
8. 官方更新后不能把旧版本的 hash 或压缩代码锚点强行套到新版本；必须先在复制版本中重新定位、验证和适配。

## 3. 方案演进与踩坑时间线

### 3.1 早期调研：TokenPulse / Codex++

早期选择 Codex++，主要因为：

- TokenPulse 展示了类似“在 Codex 上增加 Token 监控能力”的可借鉴方向。
- Codex++ 理论上提供扩展加载、事件订阅和 UI 挂载能力，可以少改官方客户端。
- 如果宿主接口稳定，可以复用它的会话、Token 和宿主通信能力。

这只是当时的架构假设，不代表 Codex++ 是 Codex 官方的插件标准，也不代表它和所有 Codex Desktop 版本兼容。

### 3.2 Codex++ 的实际问题

实际安装和适配过程中出现过以下问题：

- 预编译包与本机 Ubuntu 22.04 环境的依赖不完全匹配。
- 从源码编译需要 Rust 以及 `sherpa-onnx-sys` 等较重依赖，安装和构建成本明显超出“轻量监控插件”的目标。
- 构建期间曾出现：

  ```text
  Failed to download sherpa-onnx archive ... Connection Failed: SOCKS feature disabled
  ```

  这说明当时的下载链路和构建依赖不能直接按已有代理环境工作；它不是监控逻辑本身的证据。
- Codex++ 管理器运行期间曾出现无法创建新会话的现象；关闭 Codex++ 并重启官方 Codex 后，新会话创建恢复。

这里必须区分证据等级：

| 结论 | 状态 | 说明 |
|---|---|---|
| Codex++ 在本机安装/编译成本较重 | 已证实 | 有实际构建失败和依赖下载记录 |
| 当时的 `SOCKS feature disabled` 与代理/下载链路有关 | 已证实为构建错误现象 | 不能外推为 Codex++ 运行时逻辑问题 |
| Codex++ 管理器运行时出现过新会话创建异常 | 已证实为现象 | 有操作复现记录 |
| 新会话异常一定由 Codex++ 单独造成 | 未证实 | 没有足够隔离实验把根因唯一归因给 Codex++ |
| Codex++ 不适合本项目的最终轻量部署 | 架构决策 | 即使可修复，也会引入不必要的管理器和接管逻辑 |

因此，文档不能把“关闭 Codex++ 后恢复”写成“已证明 Codex++ 是唯一根因”。正确结论是：**该组合存在兼容性风险，且无法满足本项目希望的轻量、可控、可回退部署方式。**

### 3.3 中途方案：MCP Apps 与传统吸附浮窗

MCP Apps 的主要限制是：组件较稳定的展示位置在对话区域，无法可靠地嵌入到 Codex 输入框下方的原生空白区域，也不能天然保证每次都与当前 task 的 UI 身份同步。

传统独立浮窗虽然可以通过桌面窗口置顶，但需要额外解决：

- 当前 Codex 窗口和当前 task 的识别；
- 切换 task、窗口失焦、最小化后的持续采集；
- 浮窗与输入框的几何吸附；
- 多显示器、缩放、窗口移动和 Codex UI 变化。

最终它既不是真正原生，也不能稳定满足“当前 task + 输入框下方 + 原按钮位置不变”的要求，因此放弃。

### 3.4 最终方案：直接修改官方 Renderer

最后选择直接修改官方 `app.asar`，原因是：

- 可以在同一个 Renderer 中访问当前输入框附近的 DOM。
- 可以通过官方 Renderer 内部已经存在的本地 RPC 订阅事件，而不是轮询或猜测桌面窗口。
- 可以把 `threadId` 作为一等身份，天然实现 task 切换和后台多 task 状态隔离。
- 监控 UI 可以使用独立 Shadow DOM，不包裹、不移动、不替换官方按钮。
- 只需要向官方 HTML 加一个同源脚本，并在 RPC 桥处加最小暴露代码，改动范围可审计、可回滚。

代价是：这不是官方插件 API，而是**版本锁定的客户端补丁**。官方更新后，文件名、压缩变量、事件字段、DOM 标识甚至 RPC 机制都可能变化，必须重新适配。

### 3.5 副本验证到正式实装

实际流程固定为：

1. 复制可信的官方 Codex Desktop 版本到独立 `staging/<版本>/` 目录。
2. 只读检查版本、原版 ASAR SHA-256、目标入口和桥文件。
3. 在副本中生成候选 `app.asar`，使用独立用户目录和独立 Codex 配置启动。
4. 在副本中验证新建会话、task 切换、交错输出、失焦、最小化、窄屏、收起/展开和断线重连。
5. 只有副本真实验证通过，并且用户明确授权，才把候选包原子替换到正式安装目录。
6. 正式版重新验收；失败时用原版备份回退。

曾经出现“以为在副本验证，实际关闭了主程序”的操作教训，因此 `preview` 必须使用单独可执行文件、独立用户目录，并在日志中明确副本路径；不要通过截图主屏幕来判断副本是否正确启动。

## 4. 当前版本基线与改动边界

当前发布基线：

- 项目版本：`v1.0.0`，内部实现 v9。
- Codex Desktop：`26.1111.71025`。
- 平台：Ubuntu 22.04，Linux x86-64。
- 官方原始 `app.asar` SHA-256：
  `b5d8ab4658700ac232628b47c17e634bfc0162340698b7a4f04784cd699296a4`
- 监控 bundle SHA-256：
  `4e4ecb68e592144eee00a37b782278bd68f1874f0e823ef3df73878895349708`
- 监控版 `app.asar` SHA-256：
  `505838e569ab512ca69ed095d98f7623464d0bf58cc628ea43210f68024bcd46`

发布包只包含构建脚本、监控 bundle、安装说明和第三方声明，不包含：

- 官方 `app.asar`；
- 修改后的完整客户端；
- 用户的 Codex 配置、凭据、会话历史或日志；
- 任何真实 task ID 或 Token 内容。

## 5. 当前使用的 Codex App 接口契约

下面这些不是官方稳定 API，而是当前基线中实际依赖的内部实现。适配新版本时必须逐项复核。

### 5.1 Renderer 脚本加载入口

当前入口：

```text
webview/index.html
```

当前注入：在唯一的 `</body>` 前加入：

```html
<script src="/assets/codex-session-monitor.js"></script>
```

bundle 文件：

```text
webview/assets/codex-session-monitor.js
```

适配要求：

- `webview/index.html` 必须仍存在；
- `</body>` 必须恰好出现一次；
- 同源 `/assets/` 脚本必须仍能被 CSP 允许；
- 文件中不能已经存在监控脚本；
- 不得重复注入，不得通过关闭 CSP 或完整性保护绕过问题。

### 5.2 内部 RPC 桥

当前桥文件：

```text
webview/assets/async/907538.ecc2548eda.js
```

该文件名带 hash，官方更新后很可能变化，不能永久硬编码。当前版本通过三个**唯一且版本锁定的压缩代码锚点**暴露 RPC：

```text
if(null!=h)return h.rpc;
```

```text
try{return p.forHost(t)}catch{}
```

```text
A.connection=x;let M=()=>A.connection===x;
```

补丁的语义是：在官方原有返回值和控制流不变的前提下设置：

```js
globalThis.__codexMonitorRpc = ...
globalThis.__codexMonitorRpcHost = ...
```

适配时必须确认：

- 每个旧锚点恰好出现一次；
- 替换后官方函数仍返回原来的 RPC/连接对象；
- 暴露的 host 仍为 `local`；
- RPC 仍有可用的 `subscribe` 接口；
- 如果锚点消失、出现多次或上下文语义改变，必须停止自动替换并人工分析。

不能只在新 bundle 中搜索一段相似字符串后盲改，也不能为了适配而关闭安全检查、完整性校验或宿主保护。

### 5.3 订阅接口与 host 过滤

当前订阅形态：

```js
rpc.subscribe({
  type: 'notification',
  key: { hostId: 'local' },
  methods: METHODS,
  listener(event) { /* ... */ },
})
```

监控只接受：

```text
hostId 未提供
hostId === "local"
host_id 未提供
host_id === "local"
```

远程 host 事件必须丢弃。这里的 `local` 是当前本机 Codex host，不应把 SSH/远程会话误计入当前本地 task。

### 5.4 当前订阅事件与字段

当前订阅的事件集合：

```text
turn/started
turn/completed
thread/tokenUsage/updated
item/agentMessage/delta
item/completed
thread/compacted
```

#### `turn/started`

使用：

```text
params.threadId
params.turn.id
```

作用：创建当前 task 的新 turn、重置本轮增量统计、记录 TTFT 起始时间。

#### `item/agentMessage/delta`

使用：

```text
params.threadId
params.turnId 或 params.turn.id
params.delta
```

作用：接收可见文本增量，使用本地 `js-tiktoken` 估算输出 token，计算最近 `tok/s` 和 task 平均速度。

重要边界：

- 这是“可见文本接收速度估算”，不是官方账单 Token，也不是模型端真实生成速率；
- 只处理当前 task 和当前 turn，迟到或其他 turn 的消息不能污染当前统计；
- 停流时保留最后一次有效速度，不伪造新的速度；
- 超过 2 秒的停顿不计入平均接收时长；
- 没有足够实时增量时显示 `-` 或暂无值。

#### `thread/tokenUsage/updated`

使用的字段：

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

作用：更新最近一次上下文占用、会话总 token、累计输出 token、可用的会话费用和上下文窗口上限。

重要边界：

- `cost` 可能不存在，缺失时显示“未提供”，不能根据模型名或 Token 数自行猜费用；
- 上下文压缩后上下文占用可能下降，必须等待并接受官方新的用量报告；
- 当前 UI 不展示模型名，因为 Codex 自己已有模型选择栏；
- 上下文数字的准确性依赖宿主报告，不能把本地可见文本估算当作上下文账单。

#### `turn/completed`

使用：

```text
params.turn.status
params.turn.timeToFirstTokenMs
params.turn.time_to_first_token_ms
```

作用：标记完成、中断或失败，并优先用官方 TTFT 字段覆盖基于事件时间的本地估算。停流后保留最后一次有效 `tok/s`。

#### `item/completed` 与 `thread/compacted`

只关心：

```text
params.item.type === "contextCompaction"
```

二者均表示上下文压缩相关状态。发生后清除旧的上下文占用，等待新的 `thread/tokenUsage/updated` 报告，避免把压缩前的数字继续显示成当前上下文。

## 6. 当前 DOM 定位契约

UI 只依赖当前版本中这些语义标识：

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

1. 优先从当前输入框内部的 portal 取得 task ID。
2. 用侧栏 active 行校验 task ID、`kind=local` 和 `host-id=local`。
3. 远程 host、多个冲突 task ID、多个可见输入框或不可靠身份时隐藏监控 UI。
4. 有“完全访问”按钮时以它作为几何锚点；没有时退化到左侧“添加文件和更多”按钮。
5. 只计算要插入的区域，不移动、包裹、替换或改变官方原按钮。
6. 失焦时不停止后台采集；当前视图没有可靠 task 或输入框时只隐藏 UI。

官方更新如果删除或改变这些标识，最危险的结果不是报错，而是把数据展示到错误 task。因此适配时应优先选择“无法定位就隐藏”，而不是猜测。

## 7. 当前组件与状态行为

- UI 放在独立 Shadow DOM 中，降低样式污染和官方 CSS 互相影响。
- 详情浮层使用顶层 Popover；详情内容和 `canvas` 仅在展开时创建。
- 收起时销毁详情节点、停止曲线绘制和 `ResizeObserver`，避免提前渲染和后台绘图。
- 所有事件都先按 `threadId` 分发到独立状态；当前页面只绘制当前 task。
- 最多缓存 128 个 task。
- 失焦、切换应用、最小化不退订；RPC 连接变化时自动重订阅。
- 本地存储只保存 task 速度的三个数值：最近速度、有效 token 数、有效毫秒数。
- 不保存聊天内容、凭据或完整事件时间线。

这部分是后续修复“切换 task 后全空”和“切换到其他窗口后暂停”的直接经验：**UI 可见性和后台采集生命周期必须分离。**

## 8. 官方更新后的适配检查清单

发现 Codex Desktop 新版本后，按下面顺序执行：

### A. 先确认版本和原件

- [ ] 正常退出正式 Codex，不强杀进程。
- [ ] 复制可信官方安装目录到独立副本。
- [ ] 读取 `package.json` 版本并记录。
- [ ] 计算原版 `app.asar` SHA-256。
- [ ] 不修改正式版，不覆盖旧原件和旧候选。

### B. 重新定位入口和桥

- [ ] `webview/index.html` 仍存在。
- [ ] 唯一 `</body>` 锚点仍存在。
- [ ] 重新找到包含 `forHost(`、`subscribe`、`connection` 的 Renderer 异步 chunk。
- [ ] 结合上下文确认找到的是本地 RPC 管理/连接代码，不是无关字符串。
- [ ] 3 个锚点各自恰好出现一次，且替换保持原返回值和控制流。
- [ ] 新版本没有重复注入或额外安全校验阻止同源脚本。

### C. 重新确认契约

- [ ] `rpc.subscribe` 仍可按 `hostId: local` 过滤。
- [ ] 六个事件仍存在，或已记录清楚的替代事件。
- [ ] `threadId`、`turnId`、`delta`、用量和 TTFT 字段语义未变。
- [ ] camelCase / snake_case 兼容策略仍覆盖新版本。
- [ ] 上下文压缩事件仍可清除旧上下文状态。
- [ ] DOM task 标识、输入框根节点和权限/添加按钮锚点仍存在。

### D. 副本真实验收

- [ ] 新建本地 task 能显示统计。
- [ ] A/B task 交错输出时不串数据。
- [ ] 切换 task 后显示对应 task，而不是清空或沿用旧 task。
- [ ] 切换到其他窗口、最小化后，回到 Codex 统计仍在更新。
- [ ] tok/s 只在收到实时增量时更新，停流保留最后有效值。
- [ ] task 平均速度、TTFT、context、会话总 token、费用（若宿主提供）符合预期。
- [ ] 上下文压缩后不继续显示压缩前的 context。
- [ ] 窄屏逐级隐藏信息，最小宽度只保留状态灯和速度。
- [ ] 收起时没有创建曲线 canvas；展开后曲线正常绘制。
- [ ] 原有按钮位置和功能没有改变。
- [ ] 关闭副本后，正式版仍可独立启动。

### E. 记录和决策

如果任一检查失败：

1. 先在适配记录中记下官方版本、原版 hash、失败锚点、实际代码上下文和错误现象。
2. 不修改校验值来“放行”，不把旧版本 hash 复制给新版本。
3. 不把相似字符串自动替换当作完成适配。
4. 只有接口契约重新确认、候选副本真实验证通过后，才更新 `references/baseline.md`。
5. 正式实装时记录原版、bundle、候选 ASAR 三个 SHA-256，以及备份和回滚路径。

## 9. 未来最可能触发重新适配的变化

以下任一项发生变化，都不能假设旧版本继续可用：

- Codex Desktop 的安装路径、Electron 资源布局或 `app.asar` 结构变化；
- `webview/index.html` 被拆分、改名或 CSP 改变；
- RPC 管理器所在 chunk 的 hash、压缩变量或函数控制流变化；
- `forHost`、`connection`、`subscribe` 的实现变化；
- `hostId` 过滤语义变化，或 local host 不再用 `local` 表示；
- 事件名、字段名、camelCase/snake_case 结构或 token usage 的报告时机变化；
- 上下文压缩事件改名或不再发送新的用量报告；
- Composer 和侧栏 DOM 标识变化；
- Popover、Shadow DOM、ResizeObserver 或相关 Electron/WebView 能力变化；
- 官方加入签名、完整性校验或其他阻止修改 ASAR 的机制。

官方更新后，先把变化当作“需要适配的新基线”，而不是普通软件升级。只有副本验证成功后才允许正式写入。

## 10. 相关文件

- 安装、验收、回退：[`README.md`](../README.md)
- 适配 Skill：[`../.agents/skills/adapt-codex-monitor/SKILL.md`](../.agents/skills/adapt-codex-monitor/SKILL.md)
- 当前版本基线：[`../.agents/skills/adapt-codex-monitor/references/baseline.md`](../.agents/skills/adapt-codex-monitor/references/baseline.md)
- ASAR 读取和补丁：[`../asar.py`](../asar.py)
- 本地 RPC 订阅：[`../src/standalone_renderer.js`](../src/standalone_renderer.js)、[`../src/host-bridge.js`](../src/host-bridge.js)
- task/输入框定位：[`../src/placement.js`](../src/placement.js)
- UI 和统计：[`../src/native-metrics.js`](../src/native-metrics.js)

本文件描述的是当前 `v1.0.0` 基线。任何新版本适配都应把“版本、哈希、接口变化、验证证据和限制”追加到新的基线或适配记录中，而不是覆盖历史事实。
