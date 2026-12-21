---
name: adapt-codex-monitor
description: Use when the user explicitly requests adapting Codex Session Monitor to a new Linux Codex Desktop build, testing a copy, installing a verified patch, or reverting it.
---

# 适配 Codex 会话监控

只在用户明确要求时执行。以包含 `monitor.py` 和 `package.json` 的源码根目录为工作目录，先读 `README.md` 和 [已验收基线](references/baseline.md)。本 Skill 依赖仓库源码，不能只复制本目录。

1. **只读识别**：执行 `python3 monitor.py check`（未构建时先 `npm ci && npm run build`）。已安装且匹配则不重复改动；原版匹配则走现有流程。未知哈希是停止正式写入的条件，不是改掉校验就能兼容。先确认来自可信官方安装且未经修改，必要时请用户恢复原版。
2. **只改副本**：把新 `app.asar` 复制到不进 Git 的 `staging/` 独立版本目录，记录原版哈希与包内版本。参照基线定位入口、桥、DOM 和事件；根据实际构建更新 `asar.py` 与必要源码。不要复制整个官方代码块。修改前核对每个锚点恰好匹配一次。若签名、完整性保护或宿主策略不允许，停止，不禁用保护。
3. **构建和验收**：仅在副本生成候选，检查变更条目、字节与哈希，在候选版本锁下运行 `npm test`、`npm run package`、`prepare` 和 `preview`。按 README 逐项验收。不要截图主屏幕、用正式版发测试消息、复制用户配置或终止任何原有进程。没有真实行为证据时明确列出未验项，不把模拟回放当成实机通过。
4. **正式写入**：报告版本、校验值、备份位置及回滚方式。副本通过且用户明确授权后，由用户正常退出正式版并从系统终端执行 `python3 monitor.py install --verified`。不索取密码。用原图标启动，检查新建会话和监控功能；失败时按 README 回退。
5. **更新记录**：仅在正式验收成功后，把本次版本、三个 SHA-256、变化的锚点、依赖、验证证据和限制更新到基线，同时同步 README、包版本和锁文件。保留上个可回退版本的记录。发布前逐项检查 Git 暂存区及解压后的安装包；不得提交个人路径、真实任务 ID、密钥、客户端文件和日志。未经要求不推送或发布。
