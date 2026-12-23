import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-http-'));
process.env.OPENCARY_DATA_DIR = dataDir;

const { createServer } = await import('../src/server.js');
const {
  encryptWecomMessage,
  wecomSignature,
  decryptWecomMessage,
  parseWecomXml,
} = await import('../src/channels/wecom-crypto.js');

const AES_KEY = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const CORP_ID = 'corp-test';
const TOKEN = 'token-test';

async function withServer(run) {
  const app = createServer();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    await run({ app, base });
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
}

test('wecom URL verification decrypts echostr', async () => {
  await withServer(async ({ app, base }) => {
    app.config.channels.wecom = {
      enabled: true,
      corpId: CORP_ID,
      token: TOKEN,
      encodingAesKey: AES_KEY,
    };

    const timestamp = '1700000000';
    const nonce = 'nonce-1';
    const echostr = encryptWecomMessage(AES_KEY, CORP_ID, 'hello-echo');
    const signature = wecomSignature(TOKEN, timestamp, nonce, echostr);
    const url = `${base}/api/channels/wecom/callback?msg_signature=${signature}&timestamp=${timestamp}&nonce=${nonce}&echostr=${encodeURIComponent(echostr)}`;

    const res = await fetch(url);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'hello-echo');
  });
});

test('wecom encrypted text message returns encrypted passive reply', async () => {
  await withServer(async ({ app, base }) => {
    app.config.channels.wecom = {
      enabled: true,
      corpId: CORP_ID,
      token: TOKEN,
      encodingAesKey: AES_KEY,
      approvalChatEnabled: true,
      approverUserIds: [],
    };

    const timestamp = '1700000001';
    const nonce = 'nonce-2';
    const inner = `<xml>
<ToUserName><![CDATA[corp]]></ToUserName>
<FromUserName><![CDATA[user-1]]></FromUserName>
<MsgType><![CDATA[text]]></MsgType>
<Content><![CDATA[帮助]]></Content>
<MsgId><![CDATA[msg-1]]></MsgId>
</xml>`;
    const encrypted = encryptWecomMessage(AES_KEY, CORP_ID, inner);
    const signature = wecomSignature(TOKEN, timestamp, nonce, encrypted);
    const body = `<xml><Encrypt><![CDATA[${encrypted}]]></Encrypt></xml>`;

    const res = await fetch(`${base}/api/channels/wecom/callback?msg_signature=${signature}&timestamp=${timestamp}&nonce=${nonce}`, {
      method: 'POST',
      headers: { 'content-type': 'text/xml' },
      body,
    });
    assert.equal(res.status, 200);
    const xml = await res.text();
    const envelope = parseWecomXml(xml);
    assert.ok(envelope.Encrypt);
    const reply = decryptWecomMessage(AES_KEY, CORP_ID, envelope.Encrypt);
    assert.match(reply, /OpenCary 工作任务指令/);
  });
});

test('bridge rejects missing token and accepts valid external message', async () => {
  process.env.OPENCARY_BRIDGE_TOKEN = 'bridge-secret';
  await withServer(async ({ app, base }) => {
    app.config.bridge.enabled = true;

    const unauthorized = await fetch(`${base}/api/bridge/wechat-test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '帮助' }),
    });
    assert.equal(unauthorized.status, 401);

    const authorized = await fetch(`${base}/api/bridge/wechat-test`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-opencary-bridge-token': 'bridge-secret',
      },
      body: JSON.stringify({ messageId: 'bridge-1', text: '帮助' }),
    });
    assert.equal(authorized.status, 200);
    const data = await authorized.json();
    assert.match(data.reply, /OpenCary/);
  });
  delete process.env.OPENCARY_BRIDGE_TOKEN;
});

test('task artifact list and download stay inside task directory', async () => {
  await withServer(async ({ app, base }) => {
    const task = app.engine.create({ template: 'system_inspection', input: {} });
    const dir = path.join(app.paths.artifacts, task.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'report.md'), '# Report');

    const listRes = await fetch(`${base}/api/tasks/${task.id}/artifacts`);
    assert.equal(listRes.status, 200);
    const files = await listRes.json();
    assert.equal(files[0].name, 'report.md');

    const fileRes = await fetch(`${base}/api/tasks/${task.id}/artifacts/report.md`);
    assert.equal(fileRes.status, 200);
    assert.equal(await fileRes.text(), '# Report');

    const traversal = await fetch(`${base}/api/tasks/${task.id}/artifacts/..%2F..%2Fconfig.json`);
    assert.equal(traversal.status, 404);
  });
});
