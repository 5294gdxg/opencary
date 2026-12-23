FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    OPENCARY_DATA_DIR=/data \
    OPENCARY_HOST=0.0.0.0 \
    OPENCARY_PORT=8787 \
    OPENCARY_AUTH_ENABLED=true

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    chromium fonts-noto-cjk fontconfig ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY . .
RUN chmod +x /app/docker-entrypoint.sh \
  && mkdir -p /data/artifacts /data/logs \
  && chown -R node:node /data /app

USER node
VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/docker-entrypoint.sh"]
