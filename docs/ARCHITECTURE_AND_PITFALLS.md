# Codex Session Monitor 文档总览

**修复插件或适配官方升级，直接从[更新指南 §3.8](03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md#38-开发更新与验收流程) 开始。** 前两份是历史记录，不是安装说明。

1. [早期横向调研与用户拍板结论](01_RESEARCH_AND_DECISIONS.md)
   - 只讲最初需求、横向方案比较和用户最终拍板；
   - 不把后续实现细节混入调研结论。
2. [项目开发线路与关键踩坑](02_DEVELOPMENT_TRACKS_AND_PITFALLS.md)
   - 记录两条开发线路、Codex++/TokenPulse 调研、实际踩坑、问题复现和修复；
   - 明确哪些是已证实现象，哪些不能断言为根因。
3. [当前版本方案、接口与更新注意事项](03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md)
   - 记录当前实现、内部接口、版本基线、开发验收和回滚边界；
   - 官方更新时优先阅读这一份。

## 当前总原则

当前实现已从旧版 `app.asar` 整包替换迁移为“最小启动集成 + 运行时注入”：监控代码、UI、版本 adapter、状态和 CDP agent 全部外置；用户级启动包装器只给官方 Codex 增加绑定 `127.0.0.1` 的 CDP 端口，不修改 `app.asar`。不依赖 Codex++ 或 MCP Apps，但会在 Codex 运行期间启动一个受控的本地 monitor agent。

同版本复用已核验副本，新版需要适配时另建副本。确认最终构建的真实效果后保留副本，交付已有安装脚本。正式安装、推送和发布由用户决定。
