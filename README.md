# Codex Session Monitor

给 Linux 版 Codex Desktop 输入框加一行当前会话（task）的数据统计。
点击展开详情；窗口变窄时只保留状态灯和速度。无需 Codex++ 或 MCP。
当前方案是“用户级启动包装器 + 外置 monitor agent + CDP 运行时注入”：不修改 `app.asar`，官方更新后接口未变时无需重新打包 Codex。


## 给人看的快速说明

### 效果图

![Codex Session Monitor 效果图](docs/assets/effect-preview.png)

### 怎么装（直接项目地址发给你的agent）

项目地址：<https://github.com/Xeladoes/codex-session-monitor.git>

### 怎么更新（目前使用的接口大概率不会变，如果codex更新时用不了了就让他重新适配）

---

## 以下内容主要给 AI / 维护适配使用

**非官方、外置运行时监控工具**。当前候选基线为 Linux x86-64、Codex Desktop `26.1212.42035`；不要求 Codex++、MCP 或修改 `resources/app.asar`。主逻辑、UI、adapter、状态和注入代理都在项目/用户目录；官方客户端仅通过用户级启动包装器增加本机 CDP 参数。

## 先读架构与升级边界

本项目是版本锁定的运行时适配工具，不是 Codex 官方插件 API。首次接手时按顺序阅读 [文档总览](docs/ARCHITECTURE_AND_PITFALLS.md)、[早期调研与拍板结论](docs/01_RESEARCH_AND_DECISIONS.md)、[开发线路与踩坑](docs/02_DEVELOPMENT_TRACKS_AND_PITFALLS.md) 和 [当前方案与更新指南](docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md)。

## 当前方案：安装外置运行时代理

当前版本不再把完整 bundle 写入 `app.asar`。安装包只包含外置 UI、版本 adapter、CDP agent 和用户级启动集成脚本；启动集成只给官方 Codex 增加本机 `--remote-debugging-port` 参数，监控逻辑在运行时注入 renderer。

### 复制版验证

```bash
npm ci
npm test
# 有真实副本运行时，只对该副本使用下列只读探针，端口按启动参数填写
CODEX_MONITOR_CDP_PORT=19230 node runtime/verify-copy-business.mjs
node runtime/verify-lifecycle.mjs
```

**不要在有人使用副本时运行 `runtime/verify-copy.mjs`**：其退出清理范围包含同一 staging 下的其他进程。该脚本只启动 `staging/26.1212.42035-copy`，使用隔离 profile，不复制正式凭据，不写入 `/usr/lib/chatgpt`。它会记录 `staging/26.1212.42035-copy/runtime-evidence.json` 和 `runtime-agent.jsonl`，验证复制版启动、CDP 就绪和外置 bundle 注入；`runtime/verify-copy-business.mjs` 只读取正在运行的真实复制版 renderer，不创建 composer、surface 或 RPC；未发现真实 composer 时明确返回“未验收”，不会伪造 UI 效果。`runtime/verify-lifecycle.mjs` 只用临时假的 Codex 验收安装、原图标覆盖、参数传递、agent 退出清理和卸载。

### 用户级启动集成

复制版验证通过、用户确认后，在已构建的项目根目录用普通用户执行：

```bash
bash runtime/install-user-integration.sh
```

脚本会校验并复制外置监控文件，运行时不依赖源码目录。安装后完全退出一次正式版，再从应用菜单中原来的 **ChatGPT** 图标启动。打开一个本地 task，发送一条能产生连续文字回复的消息，检查权限按钮旁的 `tok/s` 与 TTFT。不需要 sudo，不改官方 ASAR 或 CC Switch 配置。

本机官方 deb 的桌面 ID 是 `chatgpt.desktop`，不是旧 `/opt/codex-desktop` 使用的 `codex-desktop.desktop`。用户级同名入口只对按桌面 ID 启动的方式生效。调试端口仅绑定回环地址，但本机其他进程仍可能控制窗口；仅在可信机器上启用。详见[实装与回退](docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md#d-交付与卸载)。

## 旧版 `app.asar` 整包替换方案（历史）

早期 v9/v12 版本曾通过 `monitor.py`、`asar.py` 和 `install-formal.sh` 修改 `resources/app.asar`。这些文件和历史记录仍保留，便于回滚和追溯，但**不再作为当前安装、更新或正式实装路径**。当前方案不调用 `install-formal.sh`，不覆盖官方 ASAR。

## 验收与指标

- 新建本地会话并让它连续输出几段文字。确认原有按钮可用、精简栏不挤动按钮，展开浮窗位于输入框上方，不被侧栏遮挡。按 Esc 或点外部收起。精简栏保持固定字号，不会因为空间尚可就缩小 `tok/s`；只有实际空间不足时才逐级隐藏 `cost`、`context`、`TTFT`，最窄仍保留状态灯和 `tok/s`。
- 让本地 A、B 两个会话交错输出，切换窗口再回来，确认两者分别更新、状态不串。窗口失焦不退订；最小化时只延后绘制。仅统计当前客户端实际收到的本地事件，不追溯历史、远端或退出期间的数据。
- `tok/s` 是可见文本按本地分词估算的接收速度，不是计费速率。只统计连续实时文本增量之间的有效接收时长；TTFT、首包前等待、用户未发起新消息的等待时间及超过 2 秒的停顿都不计入 `tok/s` 或会话平均。停流保留最近值，首次样本不足显示 `—`。
- `TTFT` 为首字延迟，先基于接收事件估计，完成时优先使用宿主报告值；每个 task 保留最近一次有效 TTFT，切换 task 后恢复对应值，新 turn 首包到达前不清空旧值，尚无数值时精简栏显示 `TTFT —`。`context` 为最近一次请求用量与上限，不等于会话累计用量；压缩后按新报告更新。费用只有在宿主提供时才显示。

**隐私与边界**：监控 agent 只连接本机 `127.0.0.1` CDP，并将外置脚本注入当前 Codex renderer；不读取凭据、不上传聊天内容、不新增业务网络请求。监控代码本地处理文本增量，每个任务以 ID 为键维护状态，最多缓存 128 个任务。不要分享隔离 profile、客户端资源包、真实日志或账号数据。

## 卸载 / 回退

当前方案的卸载不接触 Codex 安装目录，也不删除 Codex 用户数据：

```bash
bash "${XDG_DATA_HOME:-$HOME/.local/share}/codex-session-monitor/uninstall-user-integration.sh"
```

随后从原官方图标启动 Codex 即可。外置 agent 的运行状态只在 Codex 进程退出时结束；如需清理项目生成的隔离验证 profile，请先确认不再需要其中的测试证据，再手动删除 `staging/26.1212.42035-copy/profile/`。

## 从源码构建 / 适配升级

使用完整源码仓库、Node.js 22、npm、Python 3.10+ 和 Chrome/Chromium。依赖由 `package-lock.json` 固定；不登录也可以运行静态/注入测试，但不能据此声称真实 composer UI 已验收。

```bash
npm ci
npm test
npm run package
# 有真实副本运行时，只对该副本使用下列只读探针，端口按启动参数填写
CODEX_MONITOR_CDP_PORT=19230 node runtime/verify-copy-business.mjs
node runtime/verify-lifecycle.mjs
```

官方更新后不再重打完整 `app.asar`。适配流程是：

1. 只读核对新版包版本和 SHA；复制到独立 `staging/<version>-copy/`，使用隔离 HOME/profile；
2. 优先确认 CDP 启动参数、目标 URL、renderer CSP 和本地 RPC 连接是否仍可用；
3. 如果接口未变，只更新 `runtime/adapter-<version>.js` 中的版本和桥定位，外置 UI bundle 不动；
4. 如果接口变化，只改 adapter 或 `runtime/agent.mjs` 的兼容层，先跑 `npm test`，再跑 `node runtime/verify-copy.mjs`；
5. 真实后端事件或真实 composer 不可用时，只能报告“未验收”；`tests/` 中的 DOM fixture 仅用于单元契约测试，禁止作为效果截图或真实业务验证；
6. 正式版不自动写入。只有复制版通过且用户明确授权后，才运行 `bash runtime/install-user-integration.sh` 安装用户级启动项；不需要修改官方 ASAR。

把下面内容直接发给 Codex Agent 可触发后续适配：

```text
请在 codex-session-monitor 源码根目录适配当前 Codex 新版本：使用最小启动参数 + 外置 runtime agent + CDP 运行时注入方案。先复制最新官方包到隔离 staging，禁止关闭或修改正式 Codex，禁止复制正式凭据，禁止修改 app.asar。优先只更新 runtime/adapter-<version>.js；接口变化时再更新 runtime/agent.mjs。先运行 npm test，再按更新指南第 3.10 节检查真实副本，报告版本、SHA、注入日志、真实/合成验证边界；未获明确授权不要安装用户级启动项。
```
