#!/usr/bin/env python3
"""功能：检查版本、准备客户端副本、隔离预览、实装与恢复。
使用：python3 monitor.py check；其他命令见 --help。不要使用 sudo 启动整个脚本。
输入：/usr/lib/chatgpt/resources/app.asar 和 dist/codex-session-monitor.js。
输出：用户数据目录下的备份和副本；仅 install / rollback / uninstall / restore-v9 替换正式文件。
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import asar

ROOT = Path('/usr/lib/chatgpt')
BUNDLE = Path(__file__).resolve().parent / 'dist/codex-session-monitor.js'
STATE = Path.home() / '.local/share/codex-session-monitor' / asar.LOCKED_VERSION
ORIGINAL, PATCHED = asar.LOCKED_SHA256, asar.PATCHED_SHA256
V9 = '505838e569ab512ca69ed095d98f7623464d0bf58cc628ea43210f68024bcd46'
V9_ORIGINAL = (Path(__file__).resolve().parent.parent / 'codex-monitor/copy-client/staging'
               / '26.1111.71025-b5d8ab465870/formal-app.asar.backup-20261221')
CANDIDATE = 'patched-v12.asar'


def require_hash(file, digest):
    if file.is_symlink() or not file.is_file() or asar.sha256_file(file) != digest:
        raise asar.PatchError(f'文件缺失、链接或 SHA-256 不匹配：{file}')


def status(target):
    if target.is_symlink() or not target.is_file():
        raise asar.PatchError(f'正式文件不存在或是链接：{target}')
    digest = asar.sha256_file(target)
    print(f'app.asar SHA-256: {digest}')
    labels = {ORIGINAL: '官方原版', V9: '已安装监控 v9，可升级到 v12', PATCHED: '已安装监控 v12'}
    if digest not in labels:
        raise asar.PatchError('不是已适配的官方原版或监控版。请先适配，不要覆盖。')
    print(asar.LOCKED_VERSION, labels[digest])
    return digest


def install_source(target):
    before = status(target)
    if before == PATCHED:
        raise asar.PatchError('已经安装监控 v12，无需重复实装。')
    return before


def backup_once(source, destination, digest, work):
    if not destination.exists():
        require_hash(source, digest)
        copied = work / destination.name
        shutil.copyfile(source, copied)
        require_hash(copied, digest)
        os.link(copied, destination)
    require_hash(destination, digest)


def prepare(target, state, original_backup=None):
    before = install_source(target)
    require_hash(BUNDLE, asar.BUNDLE_SHA256)
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    original, candidate = state / 'original.asar', state / CANDIDATE
    with tempfile.TemporaryDirectory(dir=state) as work:
        source = target if before == ORIGINAL else (original_backup or V9_ORIGINAL)
        if before == V9 and not original.exists() and not source.is_file():
            raise asar.PatchError('升级 v9 需要同构建的官方原版备份。请运行 python3 monitor.py prepare --original /路径/原版.asar')
        backup_once(source, original, ORIGINAL, Path(work))
        if before == V9:
            backup_once(target, state / 'previous-v9.asar', V9, Path(work))
        if not candidate.exists():
            output = Path(work) / 'candidate.asar'
            asar.build_patched_asar(original, output, BUNDLE)
            require_hash(output, PATCHED)
            os.link(output, candidate)
        require_hash(candidate, PATCHED)
    print(f'原版备份和候选包校验通过：{state}')


def preview(root, state):
    install_source(root / 'resources/app.asar')
    candidate = state / CANDIDATE
    require_hash(candidate, PATCHED)
    # 每次创建独立的可执行文件和用户目录。只链接只读资源，不触碰主程序实例。
    work = Path(tempfile.mkdtemp(prefix='preview-', dir=state))
    app, home = work / 'client', work / 'home'
    res = app / 'resources'
    res.mkdir(parents=True)
    home.mkdir(mode=0o700)
    shutil.copy2(root / 'ChatGPT', app / 'ChatGPT')
    for folder, dest in [(root, app), (root / 'resources', res)]:
        for item in folder.iterdir():
            if item.name not in {'ChatGPT', 'resources', 'app.asar', 'app.asar.unpacked'}:
                (dest / item.name).symlink_to(item)
    shutil.copytree(root / 'resources/app.asar.unpacked', res / 'app.asar.unpacked', symlinks=True)
    shutil.copyfile(candidate, res / 'app.asar')
    require_hash(res / 'app.asar', PATCHED)
    env = os.environ.copy()
    if (Path.home() / '.Xauthority').exists():
        env.setdefault('XAUTHORITY', str(Path.home() / '.Xauthority'))
    for key, sub in [('HOME','.'), ('CODEX_HOME','.codex'), ('XDG_CONFIG_HOME','.config'),
                     ('XDG_DATA_HOME','.local/share'), ('XDG_STATE_HOME','.local/state'), ('XDG_CACHE_HOME','.cache')]:
        env[key] = str(home / sub)
    print(f'仅启动副本：{work}。验证后请正常退出副本。', flush=True)
    subprocess.run([str(app / 'ChatGPT'), f'--user-data-dir={home / "profile"}'],
                   cwd=home, env=env, check=True)


def ensure_closed(executable):
    for proc in Path('/proc').glob('[0-9]*/exe'):
        try:
            running = proc.readlink()
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            continue
        if running == executable:
            raise asar.PatchError('正式客户端仍在运行，请正常退出后在外部终端重试。')


def replace(target, source, before, after):
    """只在固定系统目标需要 sudo；暂存文件与目标同目录，校验后原子替换。"""
    if target.parent.resolve() != target.parent:
        raise asar.PatchError('目标路径包含符号链接，拒绝替换。')
    exe = target.parent.parent / 'ChatGPT'
    ensure_closed(exe)
    require_hash(target, before)
    require_hash(source, after)
    system = target == ROOT / 'resources/app.asar'
    prefix = ['sudo'] if system else []
    owner = ['-o', 'root', '-g', 'root'] if system else []
    tmp = Path(subprocess.check_output([*prefix, 'mktemp', '--', f'{target}.monitor.XXXXXXXX'], text=True).strip())
    try:
        subprocess.run([*prefix, 'install', *owner, '-m', '0644', '--', source, tmp], check=True)
        require_hash(tmp, after)
        require_hash(target, before)
        ensure_closed(exe)
        subprocess.run([*prefix, 'mv', '-T', '--', tmp, target], check=True)
    finally:
        if tmp.exists():
            subprocess.run([*prefix, 'rm', '-f', '--', tmp], check=True)
    require_hash(target, after)
    print('已替换并校验。请用原图标启动。')


def install(target, state):
    before = install_source(target)
    require_hash(state / 'original.asar', ORIGINAL)
    if before == V9:
        require_hash(state / 'previous-v9.asar', V9)
    replace(target, state / CANDIDATE, before, PATCHED)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['check', 'prepare', 'preview', 'install', 'rollback', 'uninstall', 'restore-v9'])
    parser.add_argument('--original', type=Path, help='从 v9 升级时供 prepare 读取的官方原版 ASAR 备份')
    parser.add_argument('--verified', action='store_true', help='确认已经在副本完成验收')
    args = parser.parse_args()
    if os.geteuid() == 0:
        parser.error('请用普通用户运行，替换系统文件时会单独请求 sudo。')
    target = ROOT / 'resources/app.asar'
    if args.action == 'check':
        status(target)
        require_hash(BUNDLE, asar.BUNDLE_SHA256)
        print('插件校验通过；状态目录：', STATE)
    elif args.action == 'prepare':
        prepare(target, STATE, args.original)
    elif args.action == 'preview':
        preview(ROOT, STATE)
    elif args.action == 'install':
        if not args.verified:
            parser.error('必须先在副本验证，通过后才可指定 --verified。')
        install(target, STATE)
    elif args.action == 'restore-v9':
        replace(target, STATE / 'previous-v9.asar', PATCHED, V9)
    else:
        replace(target, STATE / 'original.asar', PATCHED, ORIGINAL)


if __name__ == '__main__':
    try:
        main()
    except (OSError, asar.PatchError, subprocess.CalledProcessError, ValueError) as error:
        sys.exit(f'已停止：{error}')
