#!/usr/bin/env bash
set -euo pipefail

if [[ ${EUID} -ne 0 ]]; then
  echo "请使用 root 或 sudo 运行：sudo bash scripts/install-systemd.sh" >&2
  exit 1
fi

APP_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="/opt/opencary"
DATA_DIR="/var/lib/opencary"
ENV_DIR="/etc/opencary"
NODE_BIN="$(command -v node || true)"

if [[ "${OPENCARY_SKIP_SYSTEM_DEPS:-0}" != "1" ]]; then
  bash "${APP_SRC}/scripts/install-deps.sh"
  NODE_BIN="$(command -v node || true)"
fi

if [[ -z "${NODE_BIN}" ]]; then
  echo "未找到 Node.js。请先安装 Node.js 20+（推荐 22 LTS），或重新运行依赖安装脚本。" >&2
  exit 1
fi

if ! id opencary >/dev/null 2>&1; then
  useradd --system --home-dir "${DATA_DIR}" --shell /usr/sbin/nologin opencary
fi

mkdir -p "${APP_DIR}" "${DATA_DIR}/artifacts" "${DATA_DIR}/logs" "${ENV_DIR}"

tar -C "${APP_SRC}" \
  --exclude='./node_modules' \
  --exclude='./.git' \
  --exclude='./*.tgz' \
  --exclude='./*.tar.gz' \
  -cf - . | tar -C "${APP_DIR}" -xf -

cd "${APP_DIR}"
if [[ -f package-lock.json ]]; then
  npm ci --omit=dev
else
  npm install --omit=dev
fi

chown -R opencary:opencary "${APP_DIR}" "${DATA_DIR}"
chmod 700 "${DATA_DIR}"

if [[ ! -f "${ENV_DIR}/opencary.env" ]]; then
  ADMIN_TOKEN="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  cat > "${ENV_DIR}/opencary.env" <<EOF
# OpenCary 环境变量；不要把真实 Key 提交到代码仓库。
OPENCARY_HOST=127.0.0.1
OPENCARY_PORT=8787
OPENCARY_AUTH_ENABLED=false
OPENCARY_ADMIN_TOKEN=${ADMIN_TOKEN}
# OPENCARY_BRIDGE_TOKEN=replace-with-random-token
# OPENCARY_SMTP_PASS=replace-with-smtp-password
EOF
  chmod 600 "${ENV_DIR}/opencary.env"
  echo "已生成管理员 Token：${ADMIN_TOKEN}"
  echo "默认仅监听 127.0.0.1；如需公网访问，请将 OPENCARY_AUTH_ENABLED 改为 true 并配置 HTTPS 反代。"
fi

sed "s#/usr/bin/node#${NODE_BIN}#g" "${APP_DIR}/systemd/opencary.service" > /etc/systemd/system/opencary.service
sed "s#/usr/bin/node#${NODE_BIN}#g" "${APP_DIR}/systemd/opencary-backup.service" > /etc/systemd/system/opencary-backup.service
cp "${APP_DIR}/systemd/opencary-backup.timer" /etc/systemd/system/opencary-backup.timer

systemctl daemon-reload
systemctl enable opencary opencary-backup.timer
systemctl restart opencary
systemctl restart opencary-backup.timer

sleep 2
systemctl --no-pager --full status opencary || true
systemctl --no-pager --full status opencary-backup.timer || true

sudo -u opencary OPENCARY_DATA_DIR="${DATA_DIR}" "${NODE_BIN}" "${APP_DIR}/src/cli.js" doctor || true

echo "OpenCary 已安装：http://127.0.0.1:8787"
echo "数据目录：${DATA_DIR}"
echo "环境文件：${ENV_DIR}/opencary.env"
