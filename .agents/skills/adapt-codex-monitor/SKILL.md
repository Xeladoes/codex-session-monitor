---
name: adapt-codex-monitor
description: Use on explicit requests to develop, fix, validate, update, install or roll back Codex Session Monitor for Linux Codex Desktop.
---

# 开发与适配 Codex 会话监控

只在用户明确要求时执行。在源码根目录先读 [README](../../../README.md)、[更新指南 §3.8](../../../docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md#38-开发更新与验收流程) 和[版本基线](references/baseline.md)。§3.8 是唯一操作流程；历史 ASAR 方案不作为当前安装指令。此 Skill 需要完整源码仓库。

- **定位**：只读核对正式版与已装插件，保留工作树已有改动。同版优先复用已核验的隔离副本；官方升级需要适配时另建副本。连接前核对 PID、可执行文件、profile、回环端口和 renderer。不要操作正式窗口、截主屏、复制凭据或运行 `runtime/verify-copy.mjs`。
- **复现与验收**：按用户实际时机复现，最小改动后确认副本加载的是最终构建。后台问题必须在首字前切走，切回前检查后台记录，再验证重载。失败返回修改，真实验收与模拟分开报告，缺少真实事件时标明未验收。
- **默认交付**：按 §3.8 核对版本和摘要，运行全量测试及打包校验。保留运行中的副本，报告实测、限制和正式版状态，给出 `bash` 加现有 `runtime/install-user-integration.sh` 绝对路径的一条命令。不要让用户创建文件。
- **授权边界**：除非用户明确要求代装，否则到交付命令为止。安装后由用户完全退出正式版一次、从原图标启动。正式验证成功再更新基线状态。回退按 §3.8 D 操作。未经明确要求不推送或发布；不得提交本机配置、会话、日志或客户端资源。
