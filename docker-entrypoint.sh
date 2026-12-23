#!/bin/sh
set -eu

DATA_DIR="${OPENCARY_DATA_DIR:-/data}"
mkdir -p "$DATA_DIR/artifacts" "$DATA_DIR/logs"

if [ "${OPENCARY_AUTH_ENABLED:-true}" = "true" ] && [ -z "${OPENCARY_ADMIN_TOKEN:-}" ]; then
  TOKEN_FILE="$DATA_DIR/admin-token"
  if [ ! -s "$TOKEN_FILE" ]; then
    node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" > "$TOKEN_FILE"
    chmod 600 "$TOKEN_FILE"
  fi
  OPENCARY_ADMIN_TOKEN="$(cat "$TOKEN_FILE")"
  export OPENCARY_ADMIN_TOKEN
  echo "[opencary] 已生成持久化管理令牌：$TOKEN_FILE"
fi

exec node src/cli.js start
