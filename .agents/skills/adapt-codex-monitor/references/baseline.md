# 已验收基线：v1.0.0（内部 v9）

2026-12-21，Ubuntu 22.04 x86-64，Linux Codex Desktop `26.1111.71025`。正式版用户确认运行正常；发布构建应与该版本逐字节一致。未验证其他发行版或不同架构。使用 Python 3.10+、Node.js 22 和 npm 锁文件。

| SHA-256 对象 | 值 |
|---|---|
| `/usr/lib/chatgpt/resources/app.asar` 官方原版 | `b5d8ab4658700ac232628b47c17e634bfc0162340698b7a4f04784cd699296a4` |
| `dist/codex-session-monitor.js` | `4e4ecb68e592144eee00a37b782278bd68f1874f0e823ef3df73878895349708` |
| 监控版 ASAR | `505838e569ab512ca69ed095d98f7623464d0bf58cc628ea43210f68024bcd46` |

## 重新定位方法

- 在 `asar.py` 使用 `read_asar_header`、`iter_files`、`get_entry`、`read_entry` 只读检查副本。检查 `package.json` 的 `version`；将入口 `webview/index.html` 中唯一的 `</body>` 前插入同源脚本，拒绝重复注入。新增文件 `webview/assets/codex-session-monitor.js`。
- 第三个变更条目是 `webview/assets/async/907538.ecc2548eda.js`。文件名和压缩变量会变，搜索 `forHost(`、`item/agentMessage/delta`、`subscribe` 和 `connection`，结合上下文确认客户端 RPC、管理器返回值和就绪连接三处。准确替换见 `patch_bridge()`。每个旧片段必须唯一；保留原返回值和控制流。查验 `__codexMonitorRpc` 及 `__codexMonitorRpcHost` 的来源，不能向其他主机订阅。其余条目只应重排偏移，未改动的文件内容必须相同。
- `src/placement.js` 用 `data-codex-composer-root`、`data-above-composer-conversation-id` 和本地活动行校验身份。权限按钮或左侧添加按钮做定位，误判时隐藏而非改原按钮。`src/standalone_renderer.js` 用独立 Shadow DOM、顶层 popover 及视口坐标。保持失焦可见；无布局时仍采集。
- 一个本机 RPC 订阅按任务分发至 `src/host-bridge.js`，分别处理开始、文本增量、用量、压缩、完成。`src/native-metrics.js` 只绘制当前任务，保留最近速度和按有效区间加权的平均值。验证 A/B 交错、迟到消息、最小化、断线重连、窄屏和收起无画布。

## 生成新版本候选（只用副本）

在独立工作区复制可信新版至 `staging/<新版本>/original.asar`，核对实际包版本、哈希后更新 `LOCKED_VERSION`、`LOCKED_SHA256` 和入口锚点。`npm run build` 后运行下例；它不写系统目录，不覆盖已有候选。先检查改动范围，再将本轮候选哈希写入 `BUNDLE_SHA256` 和 `PATCHED_SHA256`，按 Skill 完成验收。

```bash
python3 - <<'PY'
from pathlib import Path
import asar
source = Path('staging') / asar.LOCKED_VERSION / 'original.asar'
if asar.sha256_file(source) != asar.LOCKED_SHA256:
    raise SystemExit('原版 SHA 不匹配')
result = asar.build_patched_asar(source, source.with_name('candidate.asar'), Path('dist/codex-session-monitor.js'))
for key in ('changed_entries', 'source_sha256', 'bundle_sha256', 'patched_sha256'):
    print(key, result[key])
PY
```

若一次适配需要多轮迭代，使用新的候选文件名及独立暂存路径，不能覆盖之前的原件、备份或候选。新基线仅在正式验收通过后归档。完整监控版只在安装目标机器本地生成，绝不随 Release 分发。
