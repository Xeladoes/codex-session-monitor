# Codex Session Monitor 文档总览

原来的《架构演进与关键踩坑记录》把早期调研、开发过程和当前接口混在一起，不利于后续接手和升级。现拆成三份，按“为什么选、怎么做、现在依赖什么”的顺序阅读：

1. [早期横向调研与用户拍板结论](01_RESEARCH_AND_DECISIONS.md)
   - 只讲最初需求、横向方案比较和用户最终拍板；
   - 不把后续实现细节混入调研结论。
2. [项目开发线路与关键踩坑](02_DEVELOPMENT_TRACKS_AND_PITFALLS.md)
   - 记录两条开发线路、Codex++/TokenPulse 调研、实际踩坑、问题复现和修复；
   - 明确哪些是已证实现象，哪些不能断言为根因。
3. [当前版本方案、接口与更新注意事项](03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md)
   - 只记录当前 v1.0.0 实现、Codex App 内部接口、版本基线、适配检查和回滚边界；
   - 官方更新时优先阅读这一份。

## 当前总原则

当前实现已从旧版 `app.asar` 整包替换迁移为“最小启动集成 + 运行时注入”：监控代码、UI、版本 adapter、状态和 CDP agent 全部外置；用户级启动包装器只给官方 Codex 增加绑定 `127.0.0.1` 的 CDP 端口，不修改 `app.asar`。不依赖 Codex++ 或 MCP Apps，但会在 Codex 运行期间启动一个受控的本地 monitor agent。

官方更新后的默认策略是：先复制版本并隔离验证；接口不变时继续使用现有 bundle，仅更新版本 adapter 或不做改动；接口变化时只修改外置兼容层。所有更新都不自动写入正式安装目录。
