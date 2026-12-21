# Codex Session Monitor

给 Linux 版 Codex Desktop 输入框加一行当前会话统计。点击展开详情和最近 60 秒的速度曲线；窗口变窄时只保留状态灯和速度。无需 Codex++、MCP 或额外常驻服务。

## 给人看的快速说明

### 效果图

![输入框下方的会话监控效果](docs/assets/effect-preview.png)

监控显示在 Codex 输入框下方，不移动原有按钮。图中可见状态灯、`tok/s` 和当前上下文占用；点击监控栏可展开更多详情。

### 安装：直接把下面这段发给 Codex Agent

```text
请在当前源码仓库根目录安装 Codex Session Monitor：
1. 先阅读 README.md、docs/ARCHITECTURE_AND_PITFALLS.md 和 docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md。
2. 从 GitHub Releases 下载与当前项目匹配的安装包和 SHA256SUMS，校验通过后解压。
3. 执行 `python3 monitor.py check`、`python3 monitor.py prepare`、`python3 monitor.py preview`。
4. 只在独立副本中验证新建 task、切换 task、连续输出、失焦、窄屏和展开/收起；不要关闭或修改正式 Codex，不要复制正式版凭据。
5. 副本验证通过后先停下来，等待我明确授权，再执行 `python3 monitor.py install --verified` 实装正式版。
6. 失败时不要修改 hash 或跳过校验，报告版本、SHA-256、错误和副本路径。
```

### 更新：Codex 升级后不可用时，直接把下面这段发给 Codex Agent

当前版本使用的 Renderer/RPC/DOM 接口预计短期内不会变化，但它们不是 Codex 官方稳定插件 API。若 Codex 更新后监控不显示、数据不更新或启动异常，不要直接改正式版，发送：

```text
请使用 $adapt-codex-monitor 适配当前 Codex 新版本：
1. 先阅读 README.md、docs/ARCHITECTURE_AND_PITFALLS.md、docs/02_DEVELOPMENT_TRACKS_AND_PITFALLS.md、docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md 和 .agents/skills/adapt-codex-monitor/references/baseline.md。
2. 先只读检查版本、原版 app.asar、RPC 桥、事件字段和 DOM 标识；如果接口发生变化，记录新旧锚点和上下文，不要盲目替换。
3. 复制最新正式版到独立副本，在副本中重新适配和验证；不要关闭、覆盖或绕过正式版安全校验。
4. 验证通过后告诉我版本、三个 SHA-256、变化的接口、验证结果和回滚方式；等待我明确授权后再正式实装。
```

---

## 以下内容主要给 AI / 维护适配使用

**非官方、版本锁定的客户端补丁**。v1.0.0 对应已验证的 v9 实现，仅支持 Linux x86-64、`/usr/lib/chatgpt` 布局、客户端 `26.1111.71025` 的指定原版文件。不要在其他构建上强装。它修改 `resources/app.asar`，不改启动器、不自动结束进程。需要先安装官方客户端。

## 先读架构与升级边界

本项目是版本锁定的官方客户端补丁，不是 Codex 官方插件 API。首次接手时按顺序阅读 [文档总览](docs/ARCHITECTURE_AND_PITFALLS.md)、[早期调研与拍板结论](docs/01_RESEARCH_AND_DECISIONS.md)、[开发线路与踩坑](docs/02_DEVELOPMENT_TRACKS_AND_PITFALLS.md) 和 [当前方案与更新指南](docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md)。

## 在新机器安装

1. 从本项目 **Releases → v1.0.0 → Assets** 下载 `codex-session-monitor-1.0.0-linux-x64.tar.gz` 和 `SHA256SUMS` 到同一空目录。不要下载 GitHub 自动生成的 Source code 当安装包。运行时只需 Python 3.10+ 标准库、GNU coreutils、sudo 和正常的 Linux 图形桌面。用户目录建议留 4 GB，系统分区另留 1 GB。
2. 在系统终端用普通用户执行下列命令。文件校验失败、版本不符或中途报错时停止，不要跳过检查。

```bash
sha256sum -c SHA256SUMS && tar -xzf codex-session-monitor-1.0.0-linux-x64.tar.gz
cd codex-session-monitor-1.0.0-linux-x64
python3 monitor.py check
python3 monitor.py prepare
python3 monitor.py preview
```

`prepare` 复制原版、保留备份并在本机生成候选包。`preview` 用单独的程序副本、用户目录和 Codex 配置启动，可能需要重新登录；不要复制正式版的凭据。部分只读资源链接到本机安装。若只唤起了主窗口、没有出现独立副本，或副本无法启动，**不要实装**。预览期间不要更新官方客户端。

3. 在副本完成下面的验收。通过后正常退出副本和正式版，在外部终端执行：

```bash
python3 monitor.py install --verified
python3 monitor.py check
```

只在系统写入时按提示输入 sudo 密码。`--verified` 是你对副本验收的确认，不是自动测试。安装前检查正式进程、原件、备份和候选包，校验同目录暂存文件后原子替换。用原图标启动正式版，再做一次验收。保留解压目录和原版备份以便恢复。

## 验收与指标

- 新建本地会话并让它连续输出几段文字。确认原有按钮可用、精简栏不挤动按钮，展开浮窗位于输入框上方，不被侧栏遮挡。按 Esc 或点外部收起。窄屏仅显示状态灯和速度；空间不足时隐藏。
- 让本地 A、B 两个会话交错输出，切换窗口再回来，确认两者分别更新、状态不串。窗口失焦不退订；最小化时只延后绘制。仅统计当前客户端实际收到的本地事件，不追溯历史、远端或退出期间的数据。
- `tok/s` 是可见文本按本地分词估算的接收速度，不是计费速率。连续样本在 2 秒窗口内计算，停流保留最近值，首次样本不足显示 `—`。会话平均按有效接收时长加权，不计跨轮间隔及超过 2 秒的停顿。
- `TTFT` 为首字延迟，先基于接收事件估计，完成时优先使用宿主报告值。`context` 为最近一次请求用量与上限，不等于会话累计用量；压缩后按新报告更新。费用只有在宿主提供时才显示。首次打开旧任务可能要等新事件到达。

**隐私与边界**：补丁将客户端内部 RPC 引用暴露在本窗口渲染环境中，仅在可信客户端上使用。监控代码本地处理文本增量，不新增网络上传；每个任务以 ID 为键在本地存储最近速度、区间 token 数、有效毫秒数。运行时最多缓存 128 个任务。不要分享预览目录、客户端资源包、真实日志或账号数据。

## 回退 / 卸载

正常退出正式版，在解压目录执行 `python3 monitor.py rollback` 或 `python3 monitor.py uninstall`，二者都用原始备份恢复本版官方文件。随后 `python3 monitor.py check` 应显示「官方原版」。不会删除任何个人资料或本地缓存。

备份位于 `~/.local/share/codex-session-monitor/26.1111.71025/original.asar`。同目录的 `preview-*` 是预览副本，可能含登录数据，确认退出和不再需要后自行清理。若备份缺失、正式版已经更新或哈希不同，请用官方安装渠道恢复对应版本，不能拿其他版本的 ASAR 覆盖。已通过旧开发脚本安装 v9 的机器可以直接继续使用；旧备份不会自动迁移到此目录。

## 从源码构建 / 适配升级

使用完整源码仓库、Node.js 22、npm、Python 3.10+、Chrome 或 Chromium。依赖由 `package-lock.json` 固定，Chrome 不在默认路径时设置 `CHROME_BIN`。不需要客户端即可运行模拟测试。

```bash
npm ci
npm test
npm run package
```

`dist/` 中生成离线安装包和校验文件。发布包只含两份 Python 脚本、构建好的监控 JS、本文和第三方声明；不含官方程序、原版或修改后的 ASAR。源码中 `src/` 为采集与界面，`asar.py` 为适配锚点和版本锁，`monitor.py` 为部署入口，`tests/` 为回归用例。

官方更新后不会自动重打补丁。用 Codex 打开**源码仓库根目录**，明确要求：

> 使用 $adapt-codex-monitor 适配本机新版，先在副本完成测试，不要关闭正式版；等我确认后再实装并更新适配记录。

如果未发现 Skill，直接让它阅读 `.agents/skills/adapt-codex-monitor/SKILL.md` 及其 `references/baseline.md`。不需要以前的对话记录。
