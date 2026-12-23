#!/usr/bin/env bash
# 功能：从已适配的官方原版或监控 v9 安装 v12。使用：bash install-formal.sh
set -Eeuo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

if [[ $# -gt 1 ]]; then
    echo "用法：bash install-formal.sh [官方原版 app.asar 路径]" >&2
    exit 2
fi
ORIGINAL_ARGS=()
if [[ $# == 1 ]]; then
    ORIGINAL_ARGS=(--original "$1")
fi

cd "$PROJECT_DIR"

echo "=== 1. 检查正式版和插件 ==="
python3 monitor.py check

echo
echo "=== 2. 校验备份，从官方原版生成 v12（不启动、不关闭 Codex） ==="
python3 monitor.py prepare "${ORIGINAL_ARGS[@]}"

echo
echo "请确认："
echo "1. 复制版已经完成验证：主会话和 subagent 同时显示、关闭 subagent 后主会话仍显示、切换 task 后 TTFT 保留"
echo "2. 正式 Codex 已完全退出"
echo "3. 现在允许替换正式版 app.asar"
read -r -p "确认实装请输入 YES： " ANSWER

if [[ "$ANSWER" != "YES" ]]; then
    echo "已取消，正式版未修改。"
    exit 0
fi

echo
echo "=== 3. 原子替换正式版 ==="
python3 monitor.py install --verified

echo
echo "=== 4. 验证安装结果 ==="
python3 monitor.py check

echo
echo "实装完成。请使用原图标启动 Codex，并重新验证主会话/subagent、task 切换、TTFT 和 tok/s。"
