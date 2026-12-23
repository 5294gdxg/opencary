# OpenCary

OpenCary 是独立、自托管、以“持久化工作任务”为核心的 Agent 运行时。它不依赖凯瑞主站、凯瑞数据库或凯瑞生产服务器。

> 当前为测试预览版。钉钉 Stream 与企业微信回调代码闭环已完成，但真实收发仍需企业应用凭证、公网 HTTPS 回调和发布环境；微信 ClawBot 及企业业务系统写操作仍需单独验证授权、协议和审计。

> **⚠️ TESTING AND EVALUATION ONLY — NOT PRODUCTION-READY.**  
> OpenCary is provided “AS IS”, without warranty of any kind. It may contain bugs, security weaknesses, integration failures, or data-loss risks. Do not use it for unreviewed high-risk operations or production workloads without isolated testing, backups, access control, monitoring, and legal/compliance review. Use is solely at your own risk. See [DISCLAIMER.md](DISCLAIMER.md).

## 能力

- OpenAI 兼容多 Provider、多 Key、多模型池。
- 429、5xx、超时、401 冷却、故障转移和 `Retry-After`。
- L1–L4 模型能力门槛，弱模型不能进入 L3 工作规划。
- 自然语言请求自动生成工具计划，并作为持久化任务执行。
- 任务步骤、检查点、事件、审批、失败恢复和模型恢复后续跑。
- Cron 定时任务、运行记录、锁和错过策略。
- 钉钉 Stream 机器人接收、会话回复、任务完成/审批通知。
- 本地 Web 控制台和 CLI。
- 内置工具：
  - 主机只读巡检；
  - Markdown/文本/JSON/CSV/PDF/DOCX 解析与文件读写；
  - 网页正文抓取；
  - Tavily 联网搜索；
  - Chromium 网页渲染、点击、输入、等待、截图和任务级浏览器会话；
  - Markdown/HTML/PDF 文档生成；
  - 任务产物列表与鉴权下载；
  - SMTP 邮件发送（强制人工审批）。
- 钉钉 Stream、企业微信加密回调/主动通知、白名单聊天审批和外部渠道 Bridge。
- 可选管理令牌、API 基础限流、就绪检查和非回环启动保护。
- 内网地址访问基础防护，禁止网页工具直接访问回环、私网和链路本地地址。
- 本地配置/数据库备份、恢复命令和 systemd timer。

## 快速开始

```bash
npm ci
npm test
npm start
```

打开：

```text
http://127.0.0.1:8787
```

首次使用在控制台填写 OpenAI 兼容 Base URL、模型 ID 和 API Key。模型必须具备 `chat`、`toolCalling`、`planning` 能力才能处理自然语言工作任务。

## 钉钉 Stream

1. 在钉钉开发者后台创建企业内部应用。
2. 获取 Client ID（AppKey）和 Client Secret（AppSecret）。
3. 添加机器人能力，消息接收模式选择 Stream。
4. 配置机器人权限并发布应用/机器人。
5. 在 OpenCary 控制台“钉钉、搜索与邮件”中填写配置并启用，或写入 `~/.opencary/config.json`。
6. 重启 OpenCary，观察日志出现 Stream 连接成功。

钉钉会话中可发送“帮助”“巡检”“任务”，或直接描述需要执行的工作。高风险邮件等动作仍需在 Web 控制台审批。

## 浏览器依赖

浏览器工具通过本机 Chromium/Chrome 的 DevTools Protocol 工作，不绑定商业浏览器 API。

Debian/Ubuntu 可执行：

```bash
sudo bash scripts/install-browser.sh
```

也可以设置：

```bash
OPENCARY_CHROMIUM_PATH=/path/to/chrome
# 连接远程 Chromium CDP HTTP 端点
OPENCARY_CDP_URL=http://127.0.0.1:9222
# 或直接连接云浏览器/浏览器服务下发的页面级 WebSocket
OPENCARY_BROWSER_WS_URL=wss://browser.example.com/session/devtools/page/xxx?token=...
```

远程浏览器的网络、鉴权、容器隔离和安全边界见 [docs/BROWSER.md](docs/BROWSER.md)。发布前合规自查见 [docs/COMPLIANCE.md](docs/COMPLIANCE.md)。

## CLI

```bash
opencary init
opencary doctor
opencary start

opencary task create --title "巡检" --template system_inspection
opencary task list
opencary task show <taskId>
opencary task approve <taskId> <stepId>
opencary task resume <taskId>

opencary cron add --name "每日巡检" --expr "0 9 * * *"
opencary cron list
opencary cron run <jobId>
opencary cron enable <jobId>
opencary cron disable <jobId>

opencary backup
opencary backup --no-artifacts
opencary restore <backupDir> --yes
opencary token
opencary dingtalk verify
```

## 数据目录

默认 `~/.opencary`：

- `config.json`：渠道、模型、SMTP、搜索和运行配置，权限 600；
- `db.json`：任务、步骤、定时任务、消息和审计记录；
- `artifacts/<taskId>/`：每个任务生成的文件；
- `backups/`：本地备份；
- `logs/`：日志目录。

## 数据保留与自动清理

服务启动后会执行一次保留清理，之后每 24 小时执行一次；也可以手动运行：

```bash
opencary cleanup --dry-run
opencary cleanup
```

默认保留策略如下，均可在 `config.json` 的 `retention` 段调整：

| 数据 | 默认保留 |
| --- | --- |
| 渠道/微信/钉钉/企微消息记录 | 30 天，最多 10000 条 |
| Cron 运行记录 | 90 天，最多 5000 条 |
| 审计日志 | 180 天，最多 20000 条 |
| 邮件发件箱记录 | 90 天，最多 5000 条 |
| 已完成、失败、取消的任务及步骤事件 | 90 天，最多 1000 个终态任务 |
| 终态任务产物目录 | 随任务删除；无任务关联且超过 30 天的 `task_*` 孤儿目录一并清理 |
| 已结束审批记录 | 90 天 |
| 本地日志文件 | 14 天 |
| 残留 Chromium 临时 Profile | 1 天 |
| 备份目录 | 30 天，且至少保留最新 7 份 |

`queued`、`running`、`waiting_approval`、`waiting_model`、`paused` 状态的任务不会被自动删除。管理 API 为 `GET /api/maintenance/retention` 和 `POST /api/maintenance/cleanup`，后者支持 `{"dryRun":true}`。

当前渠道机器人不会把全部历史消息反复塞入模型上下文；AI 工作任务只使用本次请求和该任务检查点中的步骤结果。消息表主要用于去重、审计和问题追踪，清理后不影响运行中任务。systemd/journald 自身日志需通过 `journalctl --vacuum-time=14d` 或 journald 配置单独限制。

## systemd 安装

```bash
sudo bash scripts/install-systemd.sh
```

安装脚本会在 Debian/Ubuntu 上安装 Node.js 22、Chromium、中文字体和生产依赖，创建 `opencary` 系统用户，部署到 `/opt/opencary`，使用 `/var/lib/opencary` 数据目录，并安装每日备份 timer。

如已自行准备 Node.js 和浏览器依赖，可跳过系统包安装：

```bash
OPENCARY_SKIP_SYSTEM_DEPS=1 sudo -E bash scripts/install-systemd.sh
```

安装后检查：

```bash
sudo -u opencary OPENCARY_DATA_DIR=/var/lib/opencary node /opt/opencary/src/cli.js doctor
```

## Docker 部署

```bash
docker compose up -d --build
docker compose logs -f opencary
```

容器默认监听 `0.0.0.0:8787` 并启用管理认证；未显式设置 `OPENCARY_ADMIN_TOKEN` 时，会在数据卷的 `admin-token` 文件中生成持久化令牌。Compose 仅把端口映射到宿主机回环地址，公网暴露仍需 HTTPS 反向代理。

## 公网访问认证

默认只监听 `127.0.0.1`。若改为 `0.0.0.0` 或服务器公网网卡，必须启用管理令牌：

```bash
opencary token
export OPENCARY_ADMIN_TOKEN="<生成的令牌>"
```

并在配置中设置 `auth.enabled=true`。浏览器首次调用控制台时会要求输入令牌，令牌只保存在当前浏览器 localStorage。

## 安全边界

- 邮件外发等高风险工具必须等待人工审批并记录审计。
- 钉钉和企业微信聊天审批仅对各自审批人白名单开放；白名单为空时拒绝聊天审批。
- 企业微信回调必须校验签名、解密消息并校验 CorpID；主动消息 Secret 仅通过服务端环境/受控配置保存。
- API Key、SMTP 密码、搜索 Key 不写入代码仓库。
- SMTP 密码通过 `OPENCARY_SMTP_PASS` 注入。
- 默认只监听 `127.0.0.1`；公网暴露前必须自行增加 HTTPS、登录认证、防火墙和最小权限。
- 钉钉真实企业数据写操作、企业微信/飞书连接器未完成前，不标记为正式可用。
- 备份包含敏感配置和业务数据，应按机密文件保护，不应直接公开分发。

## 开源许可

OpenCary 基于 [MIT License](LICENSE) 发布；第三方依赖和随附资源遵循其各自许可证。公开发布前的安全与合规检查见 [docs/COMPLIANCE.md](docs/COMPLIANCE.md)。
