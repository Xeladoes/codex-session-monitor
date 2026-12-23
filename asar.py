"""功能：在本地官方 ASAR 副本中嵌入监控脚本，保留其余条目。
使用：由 monitor.py prepare 调用；输入原版副本及 bundle，输出新的 ASAR。
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import struct
import tempfile
from pathlib import Path
from typing import Any

HTML_REL = "webview/index.html"
BRIDGE_REL = "webview/assets/async/907538.ecc2548eda.js"
MONITOR_REL = "webview/assets/codex-session-monitor.js"
LOCKED_VERSION = "26.1111.71025"
LOCKED_SHA256 = "b5d8ab4658700ac232628b47c17e634bfc0162340698b7a4f04784cd699296a4"
BUNDLE_SHA256 = "3f0f7e1a57d3d467176c8a341cd6a09c787c8b3b3ba557a6f98fa40430c60c6a"
PATCHED_SHA256 = "5a5cfc06ff47bdf9c25be07654541c45bed441a78d6963a0c1e889fa6edd63d1"
BLOCK_SIZE = 4 * 1024 * 1024


class PatchError(RuntimeError):
    """Patch precondition or ASAR structure error."""


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def integrity(value: bytes) -> dict[str, Any]:
    return {
        "algorithm": "SHA256",
        "hash": sha256_bytes(value),
        "blockSize": BLOCK_SIZE,
        "blocks": [sha256_bytes(value[i:i + BLOCK_SIZE]) for i in range(0, len(value), BLOCK_SIZE)] or [sha256_bytes(b"")],
    }


def read_asar_header(path: Path) -> tuple[dict[str, Any], int]:
    with path.open("rb") as stream:
        prefix = stream.read(16)
        if len(prefix) != 16:
            raise PatchError("ASAR header is truncated")
        pickle_tag, header_size, _pickle_string_size, json_size = struct.unpack("<IIII", prefix)
        if pickle_tag != 4 or header_size < json_size:
            raise PatchError("unsupported ASAR header")
        payload_start = 8 + header_size
        raw = stream.read(json_size)
        if len(raw) != json_size:
            raise PatchError("ASAR JSON header is truncated")
        try:
            root = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise PatchError(f"invalid ASAR JSON header: {exc}") from exc
        if not isinstance(root, dict) or not isinstance(root.get("files"), dict):
            raise PatchError("ASAR header has no files object")
        return root, payload_start


def get_entry(root: dict[str, Any], rel: str) -> dict[str, Any] | None:
    node: dict[str, Any] = root
    for part in rel.split("/"):
        files = node.get("files")
        if not isinstance(files, dict) or not isinstance(files.get(part), dict):
            return None
        node = files[part]
    return node


def iter_files(node: dict[str, Any], prefix: str = ""):
    for name, entry in node.get("files", {}).items():
        rel = f"{prefix}/{name}" if prefix else name
        if isinstance(entry, dict) and isinstance(entry.get("files"), dict):
            yield from iter_files(entry, rel)
        elif isinstance(entry, dict):
            yield rel, entry


def read_entry(path: Path, payload_start: int, entry: dict[str, Any]) -> bytes:
    if entry.get("unpacked"):
        raise PatchError("cannot read an unpacked ASAR entry from app.asar")
    offset, size = int(entry["offset"]), int(entry["size"])
    with path.open("rb") as stream:
        stream.seek(payload_start + offset)
        data = stream.read(size)
    if len(data) != size:
        raise PatchError("ASAR entry is truncated")
    return data


def write_entry(root: dict[str, Any], rel: str, value: dict[str, Any]) -> None:
    parts = rel.split("/")
    node = root
    for part in parts[:-1]:
        files = node.setdefault("files", {})
        child = files.get(part)
        if not isinstance(child, dict):
            child = {"files": {}}
            files[part] = child
        node = child
    node.setdefault("files", {})[parts[-1]] = value


def patch_html(raw: bytes) -> bytes:
    if raw.count(b"</body>") != 1:
        raise PatchError("webview/index.html must have exactly one </body> anchor")
    tag = b'<script src="/assets/codex-session-monitor.js"></script>\n'
    if tag in raw:
        raise PatchError("monitor script is already present in renderer HTML")
    return raw.replace(b"</body>", tag + b"</body>", 1)


def patch_bridge(raw: bytes) -> bytes:
    old_a = b"if(null!=h)return h.rpc;"
    new_a = b"if(null!=h){try{globalThis.__codexMonitorRpc=h.rpc;globalThis.__codexMonitorRpcHost=t}catch{}return h.rpc;}"
    old_b = b"try{return p.forHost(t)}catch{}"
    new_b = b"try{let r=p.forHost(t);try{globalThis.__codexMonitorRpc=r;globalThis.__codexMonitorRpcHost=t}catch{}return r}catch{}"
    old_c = b"A.connection=x;let M=()=>A.connection===x;"
    new_c = b"A.connection=x;try{globalThis.__codexMonitorRpc=O;globalThis.__codexMonitorRpcHost=r}catch{}let M=()=>A.connection===x;"
    if raw.count(old_a) != 1 or raw.count(old_b) != 1 or raw.count(old_c) != 1:
        raise PatchError("version-locked RPC bridge anchors are not unique")
    patched = raw.replace(old_a, new_a, 1).replace(old_b, new_b, 1).replace(old_c, new_c, 1)
    if patched == raw:
        raise PatchError("RPC bridge patch made no change")
    return patched


def build_patched_asar(source: Path, destination: Path, bundle: Path) -> dict[str, Any]:
    root, payload_start = read_asar_header(source)
    package = get_entry(root, "package.json")
    if package is None:
        raise PatchError("package.json is missing")
    if json.loads(read_entry(source, payload_start, package)).get("version") != LOCKED_VERSION:
        raise PatchError("客户端版本与适配记录不匹配")
    if get_entry(root, MONITOR_REL) is not None:
        raise PatchError("副本中已有监控组件，不重复打补丁")
    html_entry = get_entry(root, HTML_REL)
    bridge_entry = get_entry(root, BRIDGE_REL)
    if html_entry is None or bridge_entry is None:
        raise PatchError("locked renderer entries are missing")
    monitor = bundle.read_bytes()
    changed: dict[str, bytes] = {
        HTML_REL: patch_html(read_entry(source, payload_start, html_entry)),
        BRIDGE_REL: patch_bridge(read_entry(source, payload_start, bridge_entry)),
        MONITOR_REL: monitor,
    }

    output_root = copy.deepcopy(root)
    for rel, content in changed.items():
        existing = get_entry(output_root, rel)
        if existing is not None and existing.get("unpacked"):
            raise PatchError(f"cannot replace unpacked entry: {rel}")
        entry = dict(existing or {})
        entry.pop("unpacked", None)
        entry["size"] = len(content)
        entry["integrity"] = integrity(content)
        write_entry(output_root, rel, entry)

    files = list(iter_files(output_root))
    changed_paths = set(changed)
    offset = 0
    with tempfile.NamedTemporaryFile(prefix=".patched-asar-", dir=destination.parent, delete=False) as tmp:
        temp_path = Path(tmp.name)
        try:
            for rel, entry in files:
                if entry.get("unpacked"):
                    continue
                entry["offset"] = str(offset)
                offset += len(changed[rel]) if rel in changed_paths else int(entry["size"])
            json_bytes = json.dumps(output_root, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            header_size = 8 + len(json_bytes) + 2
            tmp.write(struct.pack("<IIII", 4, header_size, header_size - 4, len(json_bytes)))
            tmp.write(json_bytes)
            tmp.write(b"\x00\x00")
            with source.open("rb") as src:
                for rel, entry in files:
                    if entry.get("unpacked"):
                        continue
                    if rel in changed_paths:
                        tmp.write(changed[rel])
                        continue
                    original = get_entry(root, rel)
                    if original is None or original.get("unpacked"):
                        raise PatchError(f"source entry disappeared: {rel}")
                    src.seek(payload_start + int(original["offset"]))
                    remaining = int(original["size"])
                    while remaining:
                        block = src.read(min(8 * 1024 * 1024, remaining))
                        if not block:
                            raise PatchError(f"source entry truncated: {rel}")
                        tmp.write(block)
                        remaining -= len(block)
            tmp.flush()
            os.fsync(tmp.fileno())
        except Exception:
            temp_path.unlink(missing_ok=True)
            raise
    if destination.exists():
        temp_path.unlink(missing_ok=True)
        raise PatchError(f"refusing to overwrite existing output: {destination}")
    try:
        os.link(temp_path, destination)
    finally:
        temp_path.unlink(missing_ok=True)
    return {
        "source": str(source.resolve()),
        "destination": str(destination.resolve()),
        "source_sha256": sha256_file(source),
        "patched_sha256": sha256_file(destination),
        "source_size_bytes": source.stat().st_size,
        "patched_size_bytes": destination.stat().st_size,
        "changed_entries": sorted(changed),
        "bundle_sha256": sha256_file(bundle),
    }
