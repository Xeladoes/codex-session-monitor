# 候选基线：v1.2.1（分步首字延迟 + 后台独立存储）

2026-12-24，Ubuntu 22.04 x86-64，Linux Codex Desktop `26.1212.42035`。真实隔离副本已验证首字前切走、后台写入、切回和重载恢复；正式版已安装 v1.2.1，用户实际使用未发现问题。未验证其他发行版或架构。使用 Python 3.10+、Node.js 22 和 npm 锁文件。

| SHA-256 对象 | 值 |
|---|---|
| `/usr/lib/chatgpt/resources/app.asar` 官方原版 | `3c732c6c3c06a99f621e86d8700c2c44062ab2cfb47a8d1f33bd16941cbdfe05` |
| `dist/codex-session-monitor.js` | `4760667009f6022a6b6ac4514c09f0d1d74a2b8fc6ff3773d566cd0079786838` |
| app.asar 持久修改 | `0 字节（当前方案不修改官方 ASAR）` |

## 当前适配边界

- 通过用户级 `chatgpt.desktop` 启动包装器增加回环 CDP 参数；不修改官方 `app.asar` 或 `webview.asar`。
- `runtime/agent.mjs` 通过 CDP 注入外置 adapter 和 bundle；`runtime/adapter-26.1212.42035.js` 在真实 React root 中定位 `hostId === "local"` 的官方 `RpcStub`。
- 只有真实 Codex renderer 的 composer 才算通过；禁止创建 synthetic surface、synthetic composer 或伪造 RPC 事件。
- `threadId` 是 task 身份；主会话和 subagent 各自挂载，切换 task 后恢复各自状态。
- `TTFT` / `AVG`：每个 task 按有可见回复的步骤统计最近首字与算术平均；任务开始或最后一个并行工具返回为估算起点。排除推理、stdout 和纯工具步骤；整轮完成值不覆盖。
- `tok/s`：只认同一消息连续正文，首包为基线，2 秒窗口至少 3 个接收时刻、跨度至少 0.5 秒。不得跨工具、消息、断线和长停顿测速；全会话平均按有效接收时长加权。

## 如何使用基线

开发与适配统一执行[更新指南 §3.8](../../../../docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md#38-开发更新与验收流程)。以上摘要对应副本验收文件，当前基线已由正式进程实际加载并使用；后续新候选仍必须先经过副本验证。每次注明客户端版本、插件版本、实测范围和正式验收状态，不用新候选覆盖尚未确认的正式结论。

## 关键文件

- `runtime/agent.mjs`：CDP agent 与注入生命周期。
- `runtime/adapter-26.1212.42035.js`：Codex 26.1212.42035 的内部 RPC 定位适配器。
- `runtime/install-user-integration.sh` / `runtime/uninstall-user-integration.sh`：用户级启动集成与卸载。
- `runtime/launch-copy.sh` / `runtime/start-isolated.sh`：隔离复制版启动。
- `runtime/verify-copy-business.mjs` / `runtime/verify-lifecycle.mjs`：真实业务探针与生命周期测试。
- `src/task-store.js`、`src/host-bridge.js`、`src/placement.js`、`src/native-metrics.js`、`src/standalone_renderer.js`：事件、定位、统计与 UI。

完整监控版只在本机生成和安装，不把官方客户端资源包、隔离 profile、真实日志、task ID、token、Cookie 或 provider 密钥随 Release 分发。
