# OpenCary v0.5.0 交付硬化说明

> 测试预览版。本版本聚焦“可安装、可自检、可联调、可恢复”，并补齐企业微信回调基础闭环。

## 新增能力

### 1. 一键 systemd 安装增强

`scripts/install-systemd.sh` 现在会：

- 在 Debian/Ubuntu 上通过 `scripts/install-deps.sh` 安装 Node.js 22、Chromium、Noto CJK 中文字体和字体配置工具；
- 创建 `opencary` 系统用户；
- 清理旧源码中的 `node_modules`、Git 元数据和历史压缩包后部署到 `/opt/opencary`；
- 执行 `npm ci --omit=dev`；
- 使用 `/var/lib/opencary` 数据目录并设置 `700` 权限；
- 首次安装生成管理员 Token 到 `/etc/opencary/opencary.env`；
- 安装并启动主服务和每日备份 timer；
- 安装结束后自动执行 `doctor` 诊断。

已自行准备运行环境时可使用：

```bash
OPENCARY_SKIP_SYSTEM_DEPS=1 sudo -E bash scripts/install-systemd.sh
```

### 2. Docker / Compose 部署

新增：

- `Dockerfile`
- `docker-compose.yml`
- `docker-entrypoint.sh`
- `.dockerignore`

镜像基于 Node.js 22 Slim，内置 Chromium 和中文字体。容器默认启用管理认证；未提供 `OPENCARY_ADMIN_TOKEN` 时，会在持久化数据卷中生成 `admin-token`。Compose 默认只映射到 `127.0.0.1:8787`。

### 3. doctor 诊断升级

`opencary doctor` 现在检查：

- Node.js 主版本；
- 数据目录可写性；
- Chromium/Chrome 可执行文件；
- 中文字体数量；
- SMTP 密码环境变量；
- 管理认证和监听地址风险；
- 模型池、渠道、搜索和工具清单。

### 4. 企业微信自建应用回调

新增 `src/channels/wecom-crypto.js`，实现：

- Token 签名校验；
- EncodingAESKey 解码；
- AES-256-CBC 消息解密和加密；
- CorpID 接收方校验；
- XML 消息解析；
- 被动回复 XML 加密打包。

新增接口：

```text
GET  /api/channels/wecom/callback
POST /api/channels/wecom/callback
```

控制台新增企业微信配置区，可填写 CorpID、AgentId、Token、EncodingAESKey、Secret、审批开关和审批人 UserID。

新增 `WeComApiClient`：

- 获取并缓存 `access_token`；
- 调用企业微信应用消息接口发送文本；
- 遇到 `40014` / `42001` 时强制刷新 Token 并重试一次；
- 任务完成、失败、等待审批或等待模型时，可通过原会话 UserID 主动通知。

企业微信聊天审批与钉钉使用同一套任务匹配和审批引擎，审批人白名单为空时默认拒绝。

### 5. 任务产物下载 API

新增：

```text
GET /api/tasks/:id/artifacts
GET /api/tasks/:id/artifacts/:fileName
```

支持递归列出任务产物，并以附件形式下载。文件路径经过任务目录边界校验，`../` 越界访问返回 404。

### 6. 安全修正

- 钉钉/企业微信审批逻辑改为先识别审批指令，再校验审批开关和白名单；普通帮助、巡检消息不会被空审批名单拦截。
- 审批白名单为空时，任何用户都不能通过聊天批准或拒绝任务。
- 企业微信 EncodingAESKey 在配置接口中脱敏，保存时掩码不会覆盖原值。
- 企业微信回调使用独立签名校验，不依赖管理 Token。

### 7. 浏览器 PDF 实测修复

修复浏览器会话错误连接到 Browser 级 CDP WebSocket 的问题：现在会从 `/json/list` 选择 `page` Target，必要时通过 `/json/new` 创建页面 Target，再启用 `Page` 和 `Runtime` 域。

当前云工作机已实测生成中文 PDF：

- 文件头为 `%PDF-`；
- 生成文件约 29 KB；
- 中文字体检测到 Noto CJK 字体。

## 测试结果

`npm test`：**23 项全部通过**。

覆盖包括：

- 模型门槛、429 故障转移和模型耗尽恢复；
- 任务审批、检查点和幂等执行；
- Cron 时间计算；
- 规划器和网络防护；
- 钉钉消息标准化与审批白名单；
- 企业微信 URL 验证、加密消息往返、Token 获取和过期刷新；
- Bridge Token 成功/失败；
- 管理 API Token 401/200；
- 备份恢复；
- 产物下载和目录穿越拦截；
- 中文 Markdown 转 HTML；
- 存在 Chromium 时真实 PDF 渲染。

`./scripts/smoke.sh` 通过，覆盖 `/api/health`、`/api/ready`、工具目录、渠道列表、巡检对话和任务检查点。

## 仍需真实外部环境验证

以下内容不能仅凭自动化测试替代：

1. 钉钉企业内部应用真实 Stream 连接、群聊 @、图片/文件和卡片按钮。
2. 企业微信公网 HTTPS 回调、可信 IP、应用发布、可见范围和真实成员消息。
3. 企业微信通讯录、文档、审批、业务系统等额外 API 权限与写入确认。
4. 微信 ClawBot 或许可桥接器的许可证、扫码保活、群聊频率和账号风险。
5. 生产域名、证书、反向代理、防火墙、日志收集和升级迁移窗口。

## 部署命令

systemd：

```bash
tar -xzf opencary-0.5.0-full.tar.gz
cd opencary
sudo bash scripts/install-systemd.sh
```

Docker：

```bash
tar -xzf opencary-0.5.0-full.tar.gz
cd opencary
docker compose up -d --build
```
