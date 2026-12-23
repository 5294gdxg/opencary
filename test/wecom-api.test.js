import test from 'node:test';
import assert from 'node:assert/strict';
import { WeComApiClient } from '../src/channels/wecom-api.js';

test('wecom client fetches token and sends text message', async () => {
  const requests = [];
  const fetchMock = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).includes('/gettoken')) {
      return { json: async () => ({ errcode: 0, access_token: 'token-1', expires_in: 7200 }) };
    }
    return { json: async () => ({ errcode: 0, errmsg: 'ok', msgid: 'm-1' }) };
  };

  const client = new WeComApiClient({
    corpId: 'corp',
    agentId: '1000002',
    secret: 'secret',
  }, fetchMock);

  const result = await client.reply({ senderId: 'user-1' }, '任务完成');
  assert.equal(result.msgid, 'm-1');

  const sendRequest = requests.find((item) => item.url.includes('/message/send'));
  assert.ok(sendRequest.url.includes('access_token=token-1'));
  const body = JSON.parse(sendRequest.options.body);
  assert.equal(body.touser, 'user-1');
  assert.equal(body.msgtype, 'text');
  assert.equal(body.agentid, 1000002);
  assert.equal(body.text.content, '任务完成');
});

test('wecom client refreshes expired token once', async () => {
  let sendCount = 0;
  const fetchMock = async (url) => {
    if (String(url).includes('/gettoken')) {
      return { json: async () => ({ errcode: 0, access_token: `token-${Date.now()}`, expires_in: 7200 }) };
    }
    sendCount += 1;
    if (sendCount === 1) return { json: async () => ({ errcode: 42001, errmsg: 'expired' }) };
    return { json: async () => ({ errcode: 0, errmsg: 'ok' }) };
  };

  const client = new WeComApiClient({ corpId: 'c', agentId: '1', secret: 's' }, fetchMock);
  client.token = 'old';
  client.tokenExpiresAt = Date.now() + 999999;
  await client.sendText('u', 'hello');
  assert.equal(sendCount, 2);
});
