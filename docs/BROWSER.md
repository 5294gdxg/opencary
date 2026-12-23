# OpenCary 浏览器能力与云端浏览器

OpenCary 的浏览器工具用于访问公开网页、提取正文、点击、输入、等待和截图，并为文档/PDF 渲染提供 Chromium。浏览器会话按任务隔离，本地模式使用临时用户目录，任务结束后关闭页面并清理临时 Profile。

## 模式选择

优先级：

1. `OPENCARY_BROWSER_WS_URL`：云端浏览器直接下发的页面级 CDP/WebSocket 地址，例如 Browserless 或兼容服务。
2. `OPENCARY_CDP_URL`：Chromium CDP HTTP 端点，例如 `http://127.0.0.1:9222`。
3. 本机 Chromium/Chrome：未配置远程端点时自动查找，也可用 `OPENCARY_CHROMIUM_PATH` 指定可执行文件。

## 本地 Chromium

Debian/Ubuntu 可使用：

```bash
sudo bash scripts/install-browser.sh
opencary doctor
```

systemd 部署时，在 `/etc/opencary/opencary.env` 中配置：

```env
OPENCARY_CHROMIUM_PATH=/usr/bin/chromium
```

## 云端/远程 CDP

如果云端浏览器或独立浏览器容器暴露 CDP HTTP 端点：

```env
OPENCARY_CDP_URL=https://browser.example.internal:9222
```

OpenCary 会调用 `/json/version` 和 `/json/new` 创建独立页面 Target，任务结束后关闭该 Target。

如果服务商直接提供 WebSocket 连接地址：

```env
OPENCARY_BROWSER_WS_URL=wss://browser.example.com/devtools/page/xxx?token=replace-me
```

该地址可能包含访问令牌，应通过 systemd `EnvironmentFile`、容器密钥或部署平台环境变量注入，不要写入前端、截图、日志或 Git 仓库。管理 API 回显配置时会对用户名、密码和 token/key/secret/signature 等查询参数脱敏。

Docker Compose 可在 `.env` 中设置：

```env
OPENCARY_BROWSER_WS_URL=wss://browser.example.com/?token=replace-me
```

并在 `docker-compose.yml` 的 `environment` 中透传：

```yaml
OPENCARY_BROWSER_WS_URL: "${OPENCARY_BROWSER_WS_URL:-}"
OPENCARY_CDP_URL: "${OPENCARY_CDP_URL:-}"
```

## 安全边界

- 不要把未鉴权的 Chromium `--remote-debugging-port` 直接暴露到公网；CDP 等价于浏览器控制权。
- 云端浏览器应使用短时 Token、HTTPS/WSS、防火墙白名单或私有网络，并与生产数据库、内网管理后台和云元数据服务隔离。
- 浏览器 Profile 不保存长期账号密码；需要登录的任务应使用一次性授权、人工审批或独立测试账号。
- `browser.type`、`browser.click` 等动作可能产生表单提交或状态变更；高风险站点应在执行前增加人工确认和审计。
- 页面内 JavaScript 只在浏览器沙箱中执行，不应获得 OpenCary 主机文件、环境变量或内网服务权限。
- 云端浏览器服务商可能记录页面、截图、输入内容和 Cookie；敏感数据任务应使用自托管浏览器或经批准的服务商。

## 连通性检查

```bash
opencary doctor
```

配置远程端点后，doctor 会显示 `remote-ws` 或 `remote-cdp` 模式；实际连通性在首次浏览器任务时验证。可让 OpenCary 执行“打开 example.com 并提取标题”进行冒烟测试。
