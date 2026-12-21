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
FILES = ('README.md', 'THIRD_PARTY_NOTICES.md', 'monitor.py', 'asar.py', 'dist/codex-session-monitor.js')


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
                archive.addfile(member, io.BytesIO(content))
    checksum = f'{asar.sha256_file(output)}  {output.name}\n'
    output.with_name('SHA256SUMS').write_text(checksum)
    print(checksum, end='')


if __name__ == '__main__':
    main()
