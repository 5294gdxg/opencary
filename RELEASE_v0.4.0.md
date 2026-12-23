# OpenCary v0.4.0 第三、四轮合并说明

> 测试预览版。本版本合并完成“第三轮交互执行与渠道审批”和“第四轮安全发布与恢复”。

## 第三轮：交互执行能力

### 浏览器会话

浏览器能力从单次打开/提取升级为任务级会话：

- `browser.navigate`：打开页面并复用会话。
- `browser.extract`：提取当前页面或新页面正文。
- `browser.click`：按 CSS 选择器或可见文本点击。
- `browser.type`：填写输入框并触发 `input`/`change` 事件，可提交表单。
- `browser.wait`：等待时间或等待选择器出现。
- `browser.screenshot`：保存 PNG 截图。
- `browser.close`：关闭会话并清理临时浏览器目录。

浏览器会话按任务隔离，空闲 10 分钟自动回收，进程退出时统一关闭。仍不包含验证码绕过、指纹伪装或未授权登录态复用。

### 文档生成

新增：

- `document.markdown`：生成 Markdown 文件。
- `document.html`：把 Markdown 转为带中文排版样式的独立 HTML。
- `document.pdf`：通过本机 Chromium 打印 PDF。

PDF 中文效果依赖系统安装的中文字体；无 Chromium 时会返回明确的安装提示。

### 钉钉审批

- 新增 `同意 <任务ID>`、`拒绝 <任务ID> [原因]` 聊天指令。
- 支持短任务 ID 唯一匹配。
- 聊天审批默认关闭。
- 启用后必须配置 `approverStaffIds` 白名单；非白名单用户不能批准或拒绝。
- 控制台可配置审批开关和审批人员工 ID。

### 外部渠道 Bridge

新增通用 Bridge HTTP 入口：

```text
POST /api/bridge/:channel
x-opencary-bridge-token: <OPENCARY_BRIDGE_TOKEN>
```

它用于连接已经合法存在的外部桥接程序，不代表内置微信协议。微信 ClawBot 的许可、扫码保活、群聊和账号风险仍需单独实测；未验证前不提供非官方登录器或协议绕过。

渠道边界详见 `docs/CHANNELS.md`。

## 第四轮：安全发布与恢复

### 管理认证

- 新增可选 Bearer Token / `x-opencary-token` 管理认证。
- `opencary token` 可生成随机令牌。
- 控制台遇到 401 时提示输入令牌，并保存在浏览器 localStorage。
- `/api/health` 保持公开，`/api/ready` 提供就绪检查。
- 非回环地址启动时，如果未启用认证且未显式设置 `OPENCARY_ALLOW_INSECURE_REMOTE=1`，服务拒绝启动。

### 限流与关闭

- `/api/` 增加按来源 IP 的基础内存限流：默认每分钟 180 次。
- 进程收到 SIGTERM/SIGINT 时停止 Cron、恢复监控、渠道连接和浏览器会话后退出。

### 备份恢复与数据版本

- `opencary backup` 备份配置、数据库、产物和 SHA256 清单。
- `opencary restore <dir> --yes` 恢复前自动创建安全备份，再恢复 `config.json`、`db.json` 和产物。
- JSON 数据库新增 `schemaVersion`，启动时补齐缺失集合，为后续迁移建立版本入口。
- systemd 已包含每日备份 timer。

## 测试结果

- `npm test`：16 项测试全部通过。
- `./scripts/smoke.sh`：健康检查、就绪检查、工具目录、渠道状态、对话创建巡检任务和检查点校验通过。
- 新增覆盖：
  - Markdown/HTML 文档渲染；
  - 钉钉白名单批准；
  - 非白名单拒绝审批；
  - 备份与恢复；
  - 管理令牌 401/200。
- 生产依赖漏洞检查沿用上一轮官方 npm audit 结果：0 个已知漏洞；本轮未新增第三方依赖。

## 仍需真实环境验证

- 钉钉真实企业应用 Stream 收发、群聊 @、图片文件和卡片按钮。
- Chromium 在目标服务器上的系统依赖、中文字体和 PDF 输出。
- 微信 ClawBot 合法桥接程序与账号风险实测。
- 企业微信/飞书真实 API、加密回调、通讯录和业务数据写入。
- 公网域名、HTTPS 证书、防火墙、日志集中收集和升级迁移演练。

## 本地运行

```bash
npm ci
npm test
npm start
```

生成管理令牌：

```bash
opencary token
```

备份与恢复：

```bash
opencary backup
opencary restore ~/.opencary/backups/<timestamp> --yes
```
