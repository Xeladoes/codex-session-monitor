#!/usr/bin/env bash
# 仅安装用户级 chatgpt.desktop 和外置运行时；不启动或停止任何客户端。
set -euo pipefail
umask 077
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
exec /usr/bin/python3 -I - "$ROOT" <<'PY'
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile

root = Path(sys.argv[1])
env = os.environ
data = Path(env.get('XDG_DATA_HOME') or Path.home() / '.local/share')
dest = Path(env.get('CODEX_MONITOR_USER_DIR') or data / 'codex-session-monitor')
apps = Path(env.get('CODEX_MONITOR_DESKTOP_DIR') or data / 'applications')
desktop = apps / 'chatgpt.desktop'
launcher = dest / 'launch-codex-session-monitor'
receipt = dest / '.integration-v1.json'
source = Path(env.get('CODEX_MONITOR_OFFICIAL_DESKTOP') or '/usr/share/applications/chatgpt.desktop')
binary = Path(env.get('CODEX_MONITOR_CODEX_BIN') or '/usr/bin/chatgpt')
node = Path(env.get('CODEX_MONITOR_NODE') or shutil.which('node') or 'node')


def require(ok, message):
    if not ok:
        sys.exit('已停止：' + message)


require(os.geteuid() != 0, '请以普通用户运行。')
require(all(p.is_absolute() for p in (dest, apps, source, binary, node)), '需要绝对路径和可用的 Node.js。')
require(source.name == 'chatgpt.desktop' and source.is_file() and source.resolve() != desktop.resolve(),
        '找不到独立的官方 chatgpt.desktop。')
require(binary.is_file() and os.access(binary, os.X_OK), f'启动器不可用：{binary}')
if binary == Path('/usr/bin/chatgpt'):
    require(binary.resolve() == Path('/usr/lib/chatgpt/codex-launcher') and
            os.access('/usr/lib/chatgpt/ChatGPT', os.X_OK), '官方启动链不匹配，不能回退到旧客户端。')
require(node.is_file() and os.access(node, os.X_OK) and
        subprocess.run([node, '-e', 'process.exit(typeof fetch === "function" ? 0 : 1)']).returncode == 0,
        '请安装支持 fetch 的 Node.js（建议 Node 22）。')

# 只有通过复制版验收的三件套可以发布；先整体校验，再写用户目录。
hashes = {
    'dist/codex-session-monitor.js': '4760667009f6022a6b6ac4514c09f0d1d74a2b8fc6ff3773d566cd0079786838',
    'runtime/adapter-26.1212.42035.js': '1890238f891b16c1063d48fc3a23074319e806de059bfc778f2dca4621a218f7',
    'runtime/agent.mjs': '3e9e71ea9dc227a350ea0a2f9cc3eb4fc852c83b839bcbe4b69bb76c1bb972ad',
}
files = {}
for name, expected in hashes.items():
    src = root / name
    require(src.is_file() and not src.is_symlink(), f'缺少发布文件：{src}')
    content = src.read_bytes()
    require(hashlib.sha256(content).hexdigest() == expected, f'文件与验收版不一致：{src}')
    files[dest / name] = content
uninstaller = dest / 'uninstall-user-integration.sh'
files[uninstaller] = (root / 'runtime' / uninstaller.name).read_bytes()

# 固化绝对路径，不依赖图形桌面的 PATH、当前目录或开发仓库。
header = f'''#!/bin/bash
# Codex Session Monitor user launcher
set -euo pipefail
CODEX_BIN={shlex.quote(str(binary))}
NODE_BIN={shlex.quote(str(node))}
BASE={shlex.quote(str(dest))}
'''
files[launcher] = (header + r'''
# 允许隔离验收显式指定绝对路径替身，不从 PATH 查找客户端。
CODEX_BIN="${CODEX_MONITOR_CODEX_BIN:-$CODEX_BIN}"
[[ "$CODEX_BIN" == /* && -f "$CODEX_BIN" && -x "$CODEX_BIN" ]] || exit 2
AGENT="$BASE/runtime/agent.mjs"
ADAPTER="$BASE/runtime/adapter-26.1212.42035.js"
BUNDLE="$BASE/dist/codex-session-monitor.js"
plain() { echo '监控不可用，直接启动官方客户端。' >&2; exec "$CODEX_BIN" "$@"; }
[[ -x "$NODE_BIN" && -r "$AGENT" && -r "$ADAPTER" && -r "$BUNDLE" ]] || plain "$@"
for arg in "$@"; do
  case "$arg" in --remote-debugging-*) echo '请勿重复指定调试参数。' >&2; exit 2;; esac
done
LOG_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/codex-session-monitor"
(umask 077; mkdir -p -- "$LOG_DIR") || plain "$@"
# 绝不继承复制版的 CODEX_MONITOR_CDP_PORT，也不探测复制版端口。
PORT="$(/usr/bin/python3 -I - <<'PORT_PY'
import socket
for _ in range(32):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
        if not 19229 <= port <= 19239:
            print(port)
            break
else:
    raise SystemExit(1)
PORT_PY
)" || plain "$@"
LOG="$LOG_DIR/agent-$PORT.jsonl"
[[ ! -L "$LOG" && -w "$LOG_DIR" ]] || plain "$@"
"$NODE_BIN" "$AGENT" --port "$PORT" --adapter "$ADAPTER" --bundle "$BUNDLE" --log "$LOG" &
agent_pid=$!
cleanup() {
  kill "$agent_pid" 2>/dev/null || true
  wait "$agent_pid" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"$CODEX_BIN" --remote-debugging-address=127.0.0.1 --remote-debugging-port="$PORT" "$@"
''').encode()

# 保留本地化字段、图标、文件类型、动作和所有 Exec 参数；不执行或展开 desktop 内容。
require(not re.search(r'[\x00-\x1f"`$\\%]', str(launcher)), '启动器路径含不支持的 desktop 特殊字符。')
command = '"' + str(launcher) + '"'
entry = source.read_bytes().decode('utf-8')
marker = 'X-Codex-Session-Monitor=1'
require('X-Codex-Session-Monitor=' not in entry, '不能把已有监控入口作为官方模板。')
section = ''
main_exec = 0
lines = []
for line in entry.splitlines(keepends=True):
    if line.strip().startswith('['):
        section = line.strip()
    if re.match(r'^\s*Exec\s*=', line):
        line, matched = re.subn(r'^(\s*Exec\s*=\s*)("?)(?:chatgpt|/usr/bin/chatgpt|/usr/lib/chatgpt/(?:codex-launcher|ChatGPT))\2(?=\s|$)',
                                lambda m: m[1] + command, line, count=1)
        if section == '[Desktop Entry]':
            require(matched, '官方 Exec 不再指向 chatgpt，请先适配。')
            main_exec += 1
            lines.append(marker + ('\r\n' if line.endswith('\r\n') else '\n'))
    lines.append(line)
require(main_exec == 1, '需要唯一的官方主入口。')
files[desktop] = ''.join(lines).encode()

# 旧 ASAR 备份与用户文件可能同目录。仅管理清单内的固定路径，不接管既有文件或链接。
for directory in (dest, apps, dest / 'runtime', dest / 'dist'):
    require(not directory.is_symlink(), f'拒绝符号链接目录：{directory}')
dest.mkdir(parents=True, exist_ok=True)
lock = os.open(dest, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
fcntl.flock(lock, fcntl.LOCK_EX)
require(not receipt.is_symlink(), f'拒绝符号链接：{receipt}')
owned = {}
previous = {}
if receipt.exists():
    require(receipt.is_file(), f'安装记录冲突：{receipt}')
    previous[receipt] = receipt.read_bytes()
    record = json.loads(previous[receipt])
    owned = record.get('sha256', {})
    require(record.get('project') == 'codex-session-monitor/v1' and set(owned) == set(map(str, files)),
            '安装记录与当前路径不匹配，请先检查原安装。')
for path in files:
    require(not path.is_symlink(), f'拒绝符号链接：{path}')
    if path.exists():
        require(path.is_file() and str(path) in owned, f'已有非本项目文件，未覆盖：{path}')
        previous[path] = path.read_bytes()
        require(hashlib.sha256(previous[path]).hexdigest() == owned[str(path)], f'受管文件已修改，未覆盖：{path}')
files[receipt] = json.dumps({'project': 'codex-session-monitor/v1', 'sha256': {
    str(p): hashlib.sha256(b).hexdigest() for p, b in files.items()
}}, indent=2).encode()

# 同目录暂存；新文件用硬链接排他发布，旧文件保留回滚副本直到全部成功。
staged = {}
backups = {}
committed = []
try:
    for path, content in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            staged[path] = Path(tmp.name)
            tmp.write(content)
            os.fchmod(tmp.fileno(), 0o700 if path in (launcher, uninstaller) else 0o600)
    for path, tmp in staged.items():
        if path in previous:
            backup = tmp.with_suffix('.old')
            os.link(path, backup, follow_symlinks=False)
            backups[path] = backup
            require(not backup.is_symlink() and backup.is_file() and backup.read_bytes() == previous[path],
                    f'安装期间目标发生变化：{path}')
            os.replace(tmp, path)
        else:
            os.link(tmp, path)
        committed.append(path)
except BaseException:
    for path in reversed(committed):
        if path in backups:
            os.replace(backups[path], path)
        else:
            path.unlink()
    raise
finally:
    for tmp in (*staged.values(), *backups.values()):
        tmp.unlink(missing_ok=True)
print(f'已安装：{desktop}\n启动器：{launcher}\n卸载：bash {shlex.quote(str(uninstaller))}')
print('请自行完全退出正式客户端，再从原 ChatGPT 图标启动。未修改系统文件或启动应用。')
PY
