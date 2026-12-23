import { DWClient, TOPIC_ROBOT } from 'dingtalk-stream';

export function normalizeDingTalkMessage(downstream) {
  const message = typeof downstream.data === 'string' ? JSON.parse(downstream.data) : downstream.data;
  const text = String(message.text?.content || '').replace(/@\S+/g, ' ').trim();
  return {
    messageId: message.msgId || downstream.headers?.messageId,
    channel: 'dingtalk',
    accountId: message.chatbotCorpId || downstream.headers?.appId || 'default',
    chatId: message.conversationId,
    senderId: message.senderStaffId || message.senderId,
    senderName: message.senderNick,
    conversationType: message.conversationType,
    text,
    replyEndpoint: message.sessionWebhook,
    robotCode: message.robotCode,
    raw: message,
  };
}

export async function postSessionWebhook(url, body, accessToken) {
  const headers = { 'content-type': 'application/json' };
  if (accessToken) headers['x-acs-dingtalk-access-token'] = accessToken;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`钉钉会话 Webhook 失败 ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : { ok: true };
}

export class DingTalkStreamAdapter {
  constructor(config, router, { logger = console } = {}) {
    this.config = config;
    this.router = router;
    this.logger = logger;
    this.client = null;
    this.accessToken = null;
    this.stopped = false;
  }

  async start() {
    if (!this.config.clientId || !this.config.clientSecret) {
      throw new Error('钉钉 Stream 缺少 Client ID 或 Client Secret');
    }
    this.client = new DWClient({
      clientId: this.config.clientId,
      clientSecret: this.config.clientSecret,
      debug: Boolean(process.env.OPENCARY_DINGTALK_DEBUG),
      keepAlive: true,
      autoReconnect: true,
    });

    this.client.registerCallbackListener(TOPIC_ROBOT, async (downstream) => {
      const ackId = downstream.headers?.messageId;
      let normalized;
      try {
        normalized = normalizeDingTalkMessage(downstream);
        const result = await this.router.handle(normalized);
        const content = result.duplicate ? '消息已处理，请勿重复发送。' : (result.reply || '已处理。');
        await this.reply(normalized, content);
        this.client.socketCallBackResponse(ackId, { received: true });
      } catch (error) {
        this.logger.error?.('[dingtalk] message failed', error);
        try {
          if (normalized?.replyEndpoint) await this.reply(normalized, `处理失败：${error.message}`);
          this.client.socketCallBackResponse(ackId, { received: false, error: error.message });
        } catch {}
      }
    });

    await this.client.connect();
    this.accessToken = await this.client.getAccessToken().catch(() => null);
    this.logger.log?.('[dingtalk] Stream 已连接');
  }

  async reply(message, content, retry = true) {
    if (!message.replyEndpoint) return { skipped: true };
    if (!this.accessToken) {
      this.accessToken = await this.client?.getAccessToken?.().catch(() => null);
    }
    const body = {
      msgtype: 'text',
      text: { content: String(content).slice(0, 18000) },
      at: { atUserIds: message.senderId ? [message.senderId] : [], isAtAll: false },
    };
    try {
      return await postSessionWebhook(message.replyEndpoint, body, this.accessToken);
    } catch (error) {
      if (!retry || !this.client?.getAccessToken) throw error;
      this.accessToken = await this.client.getAccessToken();
      return this.reply(message, content, false);
    }
  }

  stop() {
    this.stopped = true;
    this.client?.disconnect?.();
  }
}
