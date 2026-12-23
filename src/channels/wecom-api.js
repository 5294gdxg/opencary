export class WeComApiClient {
  constructor(config = {}, fetchImpl = fetch) {
    this.config = config;
    this.fetch = fetchImpl;
    this.token = '';
    this.tokenExpiresAt = 0;
  }

  async getAccessToken(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && this.token && now < this.tokenExpiresAt - 60_000) {
      return this.token;
    }

    const url = new URL('https://qyapi.weixin.qq.com/cgi-bin/gettoken');
    url.searchParams.set('corpid', this.config.corpId || '');
    url.searchParams.set('corpsecret', this.config.secret || '');

    const res = await this.fetch(url);
    const data = await res.json();
    if (data.errcode !== 0 || !data.access_token) {
      throw new Error(`企业微信 access_token 获取失败: ${data.errcode} ${data.errmsg}`);
    }

    this.token = data.access_token;
    this.tokenExpiresAt = now + Number(data.expires_in || 7200) * 1000;
    return this.token;
  }

  async sendText(userId, content, { forceTokenRefresh = false } = {}) {
    if (!this.config.corpId || !this.config.agentId || !this.config.secret) {
      throw new Error('企业微信主动消息需要 corpId、agentId 和 secret');
    }
    const token = await this.getAccessToken(forceTokenRefresh);
    const url = new URL('https://qyapi.weixin.qq.com/cgi-bin/message/send');
    url.searchParams.set('access_token', token);

    const res = await this.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        touser: userId,
        msgtype: 'text',
        agentid: Number(this.config.agentId) || this.config.agentId,
        text: { content: String(content).slice(0, 2048) },
        safe: 0,
      }),
    });
    const data = await res.json();

    if ([40014, 42001].includes(data.errcode) && !forceTokenRefresh) {
      this.token = '';
      return this.sendText(userId, content, { forceTokenRefresh: true });
    }
    if (data.errcode !== 0) {
      throw new Error(`企业微信消息发送失败: ${data.errcode} ${data.errmsg}`);
    }
    return data;
  }

  async reply(target, content) {
    const userId = target?.replyEndpoint || target?.senderId;
    if (!userId) throw new Error('缺少企业微信接收用户 ID');
    return this.sendText(userId, content);
  }
}
