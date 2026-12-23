# OpenCary v0.2.0 第二轮研发说明

> 测试预览版。本版本重点补齐“自然语言工作任务规划、钉钉 Stream 接入代码、本地文件/网页/浏览器能力、恢复与备份”。

## 本轮新增

### 1. 自然语言工作任务规划

- 新增 L3 Planner，将用户请求拆成受工具目录约束的 JSON 执行计划。
- 规划步骤写入持久化任务，Planner 完成后动态展开为可检查、可恢复的工具步骤。
- 未知工具、非法参数和超量步骤会直接失败并记录原因。
- 钉钉/本地对话中直接描述需求即可创建 `agent_request` 任务；“巡检”等固定指令仍走确定性模板，不消耗规划模型。

### 2. 钉钉 Stream 代码闭环

- 锁定并接入 `dingtalk-stream` SDK。
- 支持机器人消息解析、群聊 @ 文本清理、会话 Webhook 回复和 Stream ACK。
- 任务完成、失败、等待审批、等待模型时可通过原会话端点推送状态。
- 控制台新增钉钉 Client ID、Client Secret、Robot Code 和启用开关。
- CLI 新增 `opencary dingtalk verify`，用于只校验企业应用凭证，不打印 Access Token。

真实收发仍需在钉钉后台完成：企业内部应用、机器人能力、Stream 接收模式、权限、发布和群聊添加。当前云工作机没有用户的真实钉钉凭证，因此未做线上真实消息验证。

### 3. 内置工作能力包

新增工具：

- `files.list`：列出任务产物目录。
- `files.write`：写入 Markdown、JSON、CSV、文本等文件。
- `files.read`：读取任务产物。
- `files.parse`：解析 TXT、Markdown、JSON、CSV、PDF、DOCX。
- `web.search`：通过 Tavily 搜索公开网页，Key 可由控制台或 `TAVILY_API_KEY` 注入。
- `web.fetch`：抓取并提取公开网页正文。
- `browser.extract`：通过本机 Chromium/Chrome 渲染 JS 页面并提取正文。
- `browser.screenshot`：生成网页截图到任务产物目录。

原有系统巡检、笔记、邮件审批和等待步骤继续保留。

### 4. 安全与恢复

- 网页和浏览器工具增加基础 SSRF 防护，阻止回环、私网、链路本地和保留内网域名。
- 每个任务使用独立产物目录：`artifacts/<taskId>/`。
- 模型池恢复监控会周期性检查 `waiting_model` 任务，在 Key 冷却结束后自动续跑。
- 邮件外发仍强制人工审批，模型不能自行跳过。
- 新增 `opencary backup`，备份 `config.json`、`db.json`、产物目录和 SHA256 清单，默认保留 7 份。
- systemd 安装脚本新增每日备份 timer。
- 新增浏览器安装脚本 `scripts/install-browser.sh`。

### 5. 控制台

- 新增钉钉配置、Tavily 搜索 Key 配置。
- 保留模型能力评估、任务审批、Cron、对话和渠道状态页面。
- 密钥输入框留空时不会覆盖已保存密钥。

## 验证结果

- `npm test`：11 项测试全部通过。
- `./scripts/smoke.sh`：HTTP 健康检查、对话创建巡检任务、任务完成和检查点校验通过。
- `npm audit --omit=dev --registry=https://registry.npmjs.org`：0 个已知生产依赖漏洞。
- 已验证 `pdfjs-dist`、`mammoth`、`dingtalk-stream` 可在 Node.js 22 ESM 环境加载。
- 已验证备份命令可生成清单和备份目录。

## 尚未完成

- 钉钉真实企业应用线上收发、群聊 @、图片/文件消息和卡片审批。
- 微信 ClawBot 许可、安装包、扫码保活、群聊和账号风险实测。
- 企业微信/飞书真实消息、通讯录、文档和业务数据连接器。
- 浏览器点击、输入、登录态复用和多步交互；当前为只读渲染、正文提取和截图。
- Excel/PPT/图片/视频生成等增强能力。
- 公网部署所需的登录认证、HTTPS、域名和升级迁移流程。

## 本地运行

```bash
npm ci
npm start
```

默认地址：`http://127.0.0.1:8787`

钉钉凭证校验：

```bash
opencary dingtalk verify
```

备份：

```bash
opencary backup
```
