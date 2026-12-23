#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
DATA_DIR="$(mktemp -d)"
PORT="${OPENCARY_SMOKE_PORT:-39173}"
export OPENCARY_DATA_DIR="${DATA_DIR}"
export OPENCARY_HOST=127.0.0.1
export OPENCARY_PORT="${PORT}"

cleanup() {
  if [[ -n "${PID:-}" ]]; then kill "${PID}" 2>/dev/null || true; wait "${PID}" 2>/dev/null || true; fi
  rm -rf "${DATA_DIR}"
}
trap cleanup EXIT

node src/cli.js start >"${DATA_DIR}/server.log" 2>&1 &
PID=$!

for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done

curl -fsS "http://127.0.0.1:${PORT}/api/health" | grep -q '"ok":true'
curl -fsS "http://127.0.0.1:${PORT}/api/ready" | grep -q '"ready":true'
curl -fsS "http://127.0.0.1:${PORT}/api/tools" | grep -q 'browser.extract'
curl -fsS "http://127.0.0.1:${PORT}/api/tools" | grep -q 'document.pdf'
curl -fsS "http://127.0.0.1:${PORT}/api/channels" | grep -q 'dingtalk'
curl -fsS -X POST "http://127.0.0.1:${PORT}/api/chat" \
  -H 'content-type: application/json' \
  -d '{"text":"巡检"}' | grep -q '已创建巡检任务'

sleep 1
curl -fsS "http://127.0.0.1:${PORT}/api/tasks" | node -e '
let s="";
process.stdin.on("data", d => s += d);
process.stdin.on("end", () => {
  const tasks = JSON.parse(s);
  if (!tasks[0] || tasks[0].status !== "completed" || tasks[0].checkpoint !== 1) process.exit(1);
});'

echo "OpenCary smoke passed"
