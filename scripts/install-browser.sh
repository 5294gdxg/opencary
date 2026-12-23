#!/usr/bin/env bash
set -euo pipefail

if [[ ${EUID} -ne 0 ]]; then
  echo "请使用 root 或 sudo 运行：sudo bash scripts/install-browser.sh" >&2
  exit 1
fi

if command -v chromium >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1 || command -v google-chrome >/dev/null 2>&1; then
  echo "已检测到 Chromium/Chrome，无需重复安装。"
  exit 0
fi

if command -v apt-get >/dev/null 2>&1; then
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y chromium-browser || \
    DEBIAN_FRONTEND=noninteractive apt-get install -y chromium
else
  echo "当前系统不是 Debian/Ubuntu，请手动安装 Chromium/Chrome，或设置 OPENCARY_CDP_URL。" >&2
  exit 1
fi

echo "浏览器安装完成。"
