#!/usr/bin/env bash
# 只移除当前用户的受管文件。无须原仓库、Node.js 或正在运行的客户端。
set -euo pipefail
exec /usr/bin/python3 -I - <<'PY'
import fcntl
import hashlib
import json
import os
from pathlib import Path
import sys

if os.geteuid() == 0:
    sys.exit('请以普通用户运行。')
data = Path(os.getenv('XDG_DATA_HOME') or Path.home() / '.local/share')
dest = Path(os.getenv('CODEX_MONITOR_USER_DIR') or data / 'codex-session-monitor')
apps = Path(os.getenv('CODEX_MONITOR_DESKTOP_DIR') or data / 'applications')
desktop = apps / 'chatgpt.desktop'
receipt = dest / '.integration-v1.json'
for directory in (dest, apps, dest / 'runtime', dest / 'dist'):
    if not directory.is_absolute() or directory.is_symlink():
        sys.exit(f'拒绝非绝对路径或符号链接目录：{directory}')
if not dest.exists():
    print('未安装用户级集成。')
    sys.exit(0)
lock = os.open(dest, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
fcntl.flock(lock, fcntl.LOCK_EX)
if receipt.is_symlink() or (receipt.exists() and not receipt.is_file()):
    sys.exit(f'安装记录异常：{receipt}')
if not receipt.exists():
    print('无本项目安装记录，未删除任何文件。')
    sys.exit(0)

# 不把清单中的任意字符串当作可删除路径。先完整检查，遇到改动时保留整套集成。
files = [desktop, dest / 'launch-codex-session-monitor', dest / 'runtime/agent.mjs',
         dest / 'runtime/adapter-26.1212.42035.js', dest / 'dist/codex-session-monitor.js',
         dest / 'uninstall-user-integration.sh']
record = json.loads(receipt.read_bytes())
owned = record.get('sha256', {})
if record.get('project') != 'codex-session-monitor/v1' or set(owned) != set(map(str, files)):
    sys.exit('安装记录或路径不匹配，未执行卸载。')
for path in files:
    if path.is_symlink() or (path.exists() and (not path.is_file() or
            hashlib.sha256(path.read_bytes()).hexdigest() != owned[str(path)])):
        sys.exit(f'受管文件已变更，未执行卸载：{path}')
if desktop.exists() and 'X-Codex-Session-Monitor=1' not in desktop.read_text().splitlines():
    sys.exit('桌面项缺少项目标识，未执行卸载。')
for path in files:
    path.unlink(missing_ok=True)
receipt.unlink()
print('已移除用户级 chatgpt.desktop 和监控运行时；保留用户数据、历史备份和日志。')
print('请自行完全退出正式客户端，再从原 ChatGPT 图标启动。')
PY
