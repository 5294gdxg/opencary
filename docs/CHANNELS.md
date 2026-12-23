# OpenCary 渠道接入说明

## 钉钉 Stream

当前版本使用官方 `dingtalk-stream` SDK，不需要公网 IP、域名或 HTTP 回调地址。

接入步骤：

1. 创建企业内部应用。
2. 在“凭证与基础信息”获取 Client ID 和 Client Secret。
3. 添加“机器人”应用能力。
4. 消息接收模式选择 Stream。
5. 配置机器人权限并发布应用。
6. 将机器人加入单聊或群聊。
7. 在 OpenCary 控制台填写凭证并启用，或使用环境配置后重启。

聊天指令：

- `帮助`
- `巡检`
- `任务`
- 直接描述工作需求
- 管理员审批：`同意 <任务ID>`、`拒绝 <任务ID> [原因]`

聊天审批必须同时满足：

- `approvalChatEnabled=true`；
- 发送者 `senderStaffId` 位于 `approverStaffIds` 白名单；
- 任务步骤本身要求审批。

## 微信 ClawBot

OpenCary 不内置非官方微信协议、扫码登录器、Hook 注入或协议逆向实现。原因是此类方案可能受平台条款、插件许可、账号封禁、群聊频率和客户端版本变化影响，不能作为稳定商用通道。

在完成以下验证前，微信渠道保持实验状态：

1. 确认所用 ClawBot/插件的许可证是否允许随 OpenCary 打包、分发和商用。
2. 在干净测试号上验证扫码、重启保活、掉线重连和消息频率。
3. 验证群聊 @、图片、文件、引用消息和撤回行为。
4. 明确账号封禁风险和数据留存责任。
5. 不使用主账号或客户生产群做未经确认的测试。

如果已有合法的外部桥接程序，可通过 OpenCary Bridge HTTP 接口转发消息：

```bash
export OPENCARY_BRIDGE_TOKEN="$(opencary token)"
```

配置 `bridge.enabled=true` 后，向以下地址发送 JSON：

```text
POST /api/bridge/wechat-clawbot
x-opencary-bridge-token: <token>
Content-Type: application/json
```

请求体：

```json
{
  "messageId": "外部消息唯一 ID",
  "chatId": "群或会话 ID",
  "senderId": "发送者 ID",
  "senderName": "发送者名称",
  "text": "消息文本",
  "replyEndpoint": "可选的外部回复地址"
}
```

该接口只负责消息进入 OpenCary 和返回同步回复；外部桥接程序仍需自行负责微信侧收发、许可和风控合规。

## 企业微信自建应用

v0.5.0 已提供自建应用回调基础闭环：

- `GET /api/channels/wecom/callback`：URL 签名校验和 echostr 解密。
- `POST /api/channels/wecom/callback`：消息签名校验、AES 解密、文本指令处理和加密被动回复。
- 配置 `corpId`、`agentId`、`secret` 后，任务终态可通过企业微信主动消息接口通知。
- 聊天审批仅对 `approverUserIds` 白名单开放。

企业微信后台仍需把回调地址配置为：

```text
https://<你的域名>/api/channels/wecom/callback
```

并完成 HTTPS 证书、可信 IP、应用可见范围和权限发布。通讯录、文档、审批、业务系统写入等 API 尚未全部封装；这些写操作必须遵循：

- 最小权限；
- 写入前人工确认；
- 幂等键；
- 操作审计；
- 可撤销授权。

## 飞书长连接

飞书自建应用支持长连接模式，但需要对应应用权限、事件订阅和版本发布。后续可按钉钉适配器相同的“消息归一化 → 路由 → 任务引擎 → 通知”结构接入。
