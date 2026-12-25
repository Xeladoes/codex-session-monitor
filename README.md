# Codex Session Monitor

给 Linux 版 Codex Desktop 输入框加一行当前会话（task）的数据统计。
点击展开详情；窗口变窄时只保留状态灯和速度。无需 Codex++ 或 MCP。
当前方案是“用户级启动包装器 + 外置 monitor agent + CDP 运行时注入”：不修改 `app.asar`，官方更新后接口未变时无需重新打包 Codex。统计数据按 task 独立写入 IndexedDB，不受 Codex localStorage 配额影响。


## 给人看的快速说明

### 效果图

![Codex Session Monitor 效果图](docs/assets/effect-preview.png)

### 怎么装（直接项目地址发给你的agent）

项目地址：<https://github.com/Xeladoes/codex-session-monitor.git>

### 怎么更新（目前使用的接口大概率不会变，如果codex更新时用不了了就让他重新适配）

---

## 以下内容主要给 AI / 维护适配使用

**非官方、外置运行时监控工具**。当前正式基线为 Linux x86-64、Codex Desktop `26.1212.42035`，v1.2.1 已在本机正式版安装并由用户实际使用验证；不要求 Codex++、MCP 或修改 `resources/app.asar`。主逻辑、UI、adapter、状态和注入代理都在项目/用户目录；官方客户端仅通过用户级启动包装器增加本机 CDP 参数。

## 开发、修复与官方升级适配

按[更新指南 §3.8](docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md#38-开发更新与验收流程) 执行。日常修复复用同版本隔离副本，官方升级需要适配时另建新版副本。先复现，再修改外置代码，确认副本已加载最终构建，按原场景复测。**保留副本给用户看，交付一条安装命令，不自动改正式版。**

源码开发需要 Node.js 22、npm、Python 3.10+ 和 Chrome/Chromium。[副本启动与识别](docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md#3103-启动与识别真实副本) · [接口与指标](docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md#35-事件和字段契约) · [调研与踩坑索引](docs/ARCHITECTURE_AND_PITFALLS.md)

可直接发给 Agent：

```text
请按更新指南 §3.8，在真实隔离副本复现并修复我描述的问题。不要关闭正式 Codex，不要重做界面。确认最终构建已加载，按原场景验收，区分实测与模拟。通过后保留副本，给我一条可直接执行的绝对路径安装命令。不要代装、推送或发布。
```

## 用户级启动集成

复制版验证通过、用户确认后，在已构建的项目根目录或 Release 解压目录用普通用户执行：

```bash
bash runtime/install-user-integration.sh
```

脚本会校验并复制外置监控文件，运行时不依赖源码目录。安装后完全退出一次正式版，再从应用菜单中原来的 **ChatGPT** 图标启动。打开一个本地 task，发送一条能产生连续文字回复的消息，检查权限按钮旁的 `tok/s` 与最近/平均首字延迟。不需要 sudo，不改官方 ASAR 或 CC Switch 配置。

本机官方 deb 的桌面 ID 是 `chatgpt.desktop`，不是旧 `/opt/codex-desktop` 使用的 `codex-desktop.desktop`。用户级同名入口只对按桌面 ID 启动的方式生效。调试端口仅绑定回环地址，但本机其他进程仍可能控制窗口；仅在可信机器上启用。详见[实装与回退](docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md#d-交付与卸载)。

## 旧版 `app.asar` 整包替换方案（历史）

早期 v9/v12 版本曾通过 `monitor.py`、`asar.py` 和 `install-formal.sh` 修改 `resources/app.asar`。这些文件和历史记录仍保留，便于回滚和追溯，但**不再作为当前安装、更新或正式实装路径**。当前方案不调用 `install-formal.sh`，不覆盖官方 ASAR。

## 验收与指标

- 新建本地会话并让它连续输出几段文字。确认原有按钮可用、精简栏不挤动按钮，展开浮窗位于输入框上方，不被侧栏遮挡。按 Esc 或点外部收起。精简栏保持固定字号，不会因为空间尚可就缩小 `tok/s`；只有实际空间不足时才逐级隐藏 `cost`、`context`、最近/平均延迟，最窄仍保留状态灯和 `tok/s`。
- A 发消息后在首字前切到 B，确认 A 在后台更新，再切回并重载验证两者各自恢复。窗口失焦不退订；最小化时只延后绘制。仅统计当前客户端实际收到的本地事件，不追溯历史、远端或退出期间的数据。
- `tok/s` 只统计同一段可见回复文字的接收速度。首包为基线，最近 2 秒至少 3 个接收时刻且跨度至少 0.5 秒才更新；会话平均按有效接收时长加权。跨消息、跨工具和超过 2 秒的停顿不计。停流保留最近有效值，尚未测到显示 `—`。
- `TTFT` 和 `AVG` 分别为最近及当前 task 平均首字延迟。以任务开始或并行工具全部返回近似请求发出时间，计到首个非空白正文；只调用工具、没回复文字的步骤跳过。可能包含首字前的思考和调度。旧速度和旧延迟不混入新统计。[计算口径与参考实现](docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md#35-事件和字段契约)。
- `context` 为最近一次请求用量与上限，不等于会话累计用量；压缩后按新报告更新。费用只有在宿主提供时才显示。

**隐私与边界**：监控 agent 只连接本机 `127.0.0.1` CDP，并将外置脚本注入当前 Codex renderer；不读取凭据、不上传聊天内容、不新增业务网络请求。监控代码本地处理文本增量，每个任务以 ID 为键维护状态，最多缓存 128 个任务。不要分享隔离 profile、客户端资源包、真实日志或账号数据。

## 卸载 / 回退

当前方案的卸载不接触 Codex 安装目录，也不删除 Codex 用户数据：

```bash
bash "${XDG_DATA_HOME:-$HOME/.local/share}/codex-session-monitor/uninstall-user-integration.sh"
```

随后从原官方图标启动 Codex 即可。外置 agent 的运行状态只在 Codex 进程退出时结束；如需清理项目生成的隔离验证 profile，请先确认不再需要其中的测试证据，再手动删除 `staging/26.1212.42035-copy/profile/`。
