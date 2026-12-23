# 已验收基线：v1.1.0（运行时注入）

2026-12-23，Ubuntu 22.04 x86-64，Linux Codex Desktop `26.1212.42035`。运行时注入方案已在独立复制版完成真实 renderer 验收，并已由用户实装到正式版。未验证其他发行版或不同架构。使用 Python 3.10+、Node.js 22 和 npm 锁文件。

| SHA-256 对象 | 值 |
|---|---|
| `/usr/lib/chatgpt/resources/app.asar` 官方原版 | `3c732c6c3c06a99f621e86d8700c2c44062ab2cfb47a8d1f33bd16941cbdfe05` |
| `dist/codex-session-monitor.js` | `3f0f7e1a57d3d467176c8a341cd6a09c787c8b3b3ba557a6f98fa40430c60c6a` |
| app.asar 持久修改 | `0 字节（当前方案不修改官方 ASAR）` |

## 当前适配边界

- 通过用户级 `chatgpt.desktop` 启动包装器增加回环 CDP 参数；不修改官方 `app.asar` 或 `webview.asar`。
- `runtime/agent.mjs` 通过 CDP 注入外置 adapter 和 bundle；`runtime/adapter-26.1212.42035.js` 在真实 React root 中定位 `hostId === "local"` 的官方 `RpcStub`。
- 只有真实 Codex renderer 的 composer 才算通过；禁止创建 synthetic surface、synthetic composer 或伪造 RPC 事件。
- `threadId` 是 task 身份；主会话和 subagent 各自挂载，切换 task 后恢复各自状态。
- `tok/s` 只统计连续实时 `item/agentMessage/delta` 的有效接收区间；TTFT、首包前等待和无新消息等待不计入速度。

## 官方更新后的适配步骤

1. 先读取 README、`docs/ARCHITECTURE_AND_PITFALLS.md`、`docs/02_DEVELOPMENT_TRACKS_AND_PITFALLS.md`、`docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md` 和本文件。
2. 只读确认新版本、`app.asar` SHA、CDP 参数、`/json/list`、renderer target、`Page.addScriptToEvaluateOnNewDocument`、`Runtime.evaluate` 和官方本地 RPC 结构；不修改正式安装目录。
3. 在 `staging/<version>/` 复制官方客户端，使用独立 `HOME`、`CODEX_HOME`、Electron profile 和 CDP 端口；如需 CC Switch，运行 `runtime/prepare-copy-cc-switch.sh`，禁止复制正式凭据、Cookie、密钥或历史会话。
4. 若接口未变，继续使用当前外置 bundle 和 adapter；若接口变化，只修改 `runtime/adapter-<version>.js` 或 `runtime/agent.mjs`，并在复制版重新验证。
5. 运行 `npm test`、`npm run package` 和真实复制版业务探针；必须验证真实 composer、主会话/subagent 同时显示、关闭/重新打开 subagent、task 切换后 TTFT 保留、tok/s、300 秒曲线、窄窗口、失焦后台采集和断线重连。
6. 只有复制版真实行为验收通过并获得用户明确授权后，才运行 `bash runtime/install-user-integration.sh` 更新用户级入口。失败时保留日志和 hash，不能跳过校验或覆盖正式 Codex。

## 关键文件

- `runtime/agent.mjs`：CDP agent 与注入生命周期。
- `runtime/adapter-26.1212.42035.js`：Codex 26.1212.42035 的内部 RPC 定位适配器。
- `runtime/install-user-integration.sh` / `runtime/uninstall-user-integration.sh`：用户级启动集成与卸载。
- `runtime/launch-copy.sh` / `runtime/start-isolated.sh`：隔离复制版启动。
- `runtime/verify-copy-business.mjs` / `runtime/verify-lifecycle.mjs`：真实业务探针与生命周期测试。
- `src/host-bridge.js`、`src/placement.js`、`src/native-metrics.js`、`src/standalone_renderer.js`：事件、定位、统计与 UI。

完整监控版只在本机生成和安装，不把官方客户端资源包、隔离 profile、真实日志、task ID、token、Cookie 或 provider 密钥随 Release 分发。
