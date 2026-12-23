#!/usr/bin/env python3
"""功能：按固定白名单生成可复现的离线插件包和 SHA256SUMS。使用：npm run package。"""
import gzip
import io
import json
from pathlib import Path
import tarfile

import asar
from monitor import BUNDLE, require_hash

ROOT = Path(__file__).resolve().parent
FILES = (
    'README.md',
    'docs/assets/effect-preview.png',
    'THIRD_PARTY_NOTICES.md',
    'docs/ARCHITECTURE_AND_PITFALLS.md',
    'docs/01_RESEARCH_AND_DECISIONS.md',
    'docs/02_DEVELOPMENT_TRACKS_AND_PITFALLS.md',
    'docs/03_CURRENT_IMPLEMENTATION_AND_UPDATE_GUIDE.md',
    'dist/codex-session-monitor.js',
    'runtime/adapter-26.1212.42035.js',
    'runtime/agent.mjs',
    'runtime/launch-copy.sh',
    'runtime/start-isolated.sh',
    'runtime/prepare-copy-cc-switch.sh',
    'runtime/verify-copy.mjs',
    'runtime/verify-copy-business.mjs',
    'runtime/install-user-integration.sh',
    'runtime/uninstall-user-integration.sh',
    'runtime/verify-lifecycle.mjs',
)


def main():
    require_hash(BUNDLE, asar.BUNDLE_SHA256)
    version = json.loads((ROOT / 'package.json').read_text())['version']
    name = f'codex-session-monitor-{version}-linux-x64'
    output = ROOT / 'dist' / (name + '.tar.gz')
    with output.open('wb') as out, gzip.GzipFile(filename='', fileobj=out, mode='wb', mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode='w') as archive:
            for rel in FILES:
                path = ROOT / rel
                if not path.is_file() or path.is_symlink():
                    raise ValueError(f'不允许的打包输入：{rel}')
                content = path.read_bytes()
                member = tarfile.TarInfo(f'{name}/{rel}')
                member.size = len(content)
                member.mode = path.stat().st_mode & 0o777
                archive.addfile(member, io.BytesIO(content))
    checksum = f'{asar.sha256_file(output)}  {output.name}\n'
    output.with_name('SHA256SUMS').write_text(checksum)
    print(checksum, end='')


if __name__ == '__main__':
    main()
