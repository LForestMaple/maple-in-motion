#!/bin/zsh

cd "$(dirname "$0")"
PORT=4173

echo "枫映流光已启动：http://localhost:${PORT}"
echo "按 Control+C 停止服务。"
echo ""

(sleep 0.6; open "http://localhost:${PORT}") &
python3 -m http.server "${PORT}" --bind 127.0.0.1
