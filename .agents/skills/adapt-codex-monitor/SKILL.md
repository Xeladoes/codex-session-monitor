---
name: adapt-codex-monitor
description: Use when the user explicitly requests adapting Codex Session Monitor to a new Linux Codex Desktop build, testing a copy, installing the verified runtime integration, or reverting it.
---

# 适配 Codex 会话监控

只在用户明确要求时执行。以包含 `package.json` 的源码根目录为工作目录，先读 `README.md`、[文档总览](../../../docs/ARCHITECTURE_AND_PITFALLS.md)、[项目开发线路与关键踩坑](../../../docs/02_DEVELOPMENT_TRACKS_AND_PITFALLS.md)、[当前版本方案与更新指南](../../../docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md) 和 [已验收基线](references/baseline.md)。本 Skill 依赖仓库源码，不能只复制本目录。

1. **只读识别**：确认正式 Codex 版本、`/usr/lib/chatgpt/resources/app.asar` SHA、官方 `chatgpt.desktop`、`/usr/bin/chatgpt` 启动链和当前用户级 monitor receipt。当前方案不修改 `app.asar`；未知版本或不匹配的启动链是停止适配的条件，不得用旧版 `install-formal.sh` 强装。
2. **先做适配诊断，再改副本**：检查 CDP 参数、`/json/list` renderer target、CDP WebSocket、React root 中 `hostId === "local"` 的官方 `RpcStub`、事件名/字段、真实 composer DOM 标识和页面刷新后的 new-document script。若变化，记录新旧接口和上下文；不要盲目替换，也不要修改正式安装目录。
3. **只改复制版**：把新版本复制到不进 Git 的 `staging/<version>/`，使用独立 `HOME`、`CODEX_HOME`、Electron `--user-data-dir`、CDP 端口和日志目录。需要 CC Switch 时仅运行 `runtime/prepare-copy-cc-switch.sh` 生成非敏感 custom provider 配置，禁止复制正式凭据、Cookie、密钥或历史会话。
4. **最小外置适配**：如果接口未变，复用现有 bundle 和 adapter；如果变化，只新增或更新 `runtime/adapter-<version>.js`，必要时修改 `runtime/agent.mjs`。不得创建 synthetic surface、synthetic composer、伪造 RPC 或重新合成 Codex 界面。
5. **构建和验收**：运行 `npm ci`、`npm test`、`npm run package`。在真实复制版使用 `CODEX_MONITOR_CDP_PORT=<port> node runtime/verify-copy-business.mjs`，逐项验证主会话/subagent 同时显示、关闭/重新打开 subagent、task 切换后 TTFT 保留、tok/s、task 平均速度、300 秒曲线、窄窗口、失焦后台采集和 CDP 断线重连。没有真实 composer 时只能报告未验收。
6. **正式安装**：复制版真实行为验收通过且用户明确授权后，先确保正式 Codex 完全退出，再由用户在源码或 Release 解压目录运行 `bash runtime/install-user-integration.sh`。脚本只写用户级 `chatgpt.desktop` 和外置运行时目录，不接触 `/usr/lib/chatgpt/resources/app.asar`；不索取或代填 sudo 密码。用原图标启动并复核功能。
7. **更新记录**：正式验收成功后同步 README、`docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md`、本基线、版本号和发布包；发布前检查 Git 暂存区、压缩包白名单和 SHA256SUMS。不得提交个人路径、真实 task ID、密钥、客户端资源包、profile、真实日志或截图中的账号信息。未经用户要求不推送或发布。
