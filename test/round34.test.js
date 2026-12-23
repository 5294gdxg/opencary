import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-round34-'));
process.env.OPENCARY_DATA_DIR = dir;

const { createStore } = await import('../src/core.js');
const { TaskEngine } = await import('../src/tasks.js');
const { ChannelRouter } = await import('../src/channels.js');
const { markdownToHtml } = await import('../src/capabilities/documents.js');
const { createBackup, restoreBackup } = await import('../src/maintenance.js');
const { createServer } = await import('../src/server.js');

test('markdown renderer produces Chinese document HTML', () => {
  const html = markdownToHtml('# 标题\n\n- 项目一\n- 项目二\n\n**重点**', '测试');
  assert.match(html, /<h1>标题<\/h1>/);
  assert.match(html, /<li>项目一<\/li>/);
  assert.match(html, /<strong>重点<\/strong>/);
  assert.match(html, /PingFang SC/);
});

test('dingtalk allowlisted approval command resumes email task', async () => {
  const store = createStore();
  const sent = [];
  const engine = new TaskEngine(store, {
    artifactsDir: path.join(dir, 'artifacts'),
    sendEmail: async (message) => sent.push(message),
  });
  const router = new ChannelRouter(store, engine, {
    channels: { dingtalk: { approvalChatEnabled: true, approverStaffIds: ['boss-1'] } },
  });

  const task = engine.create({
    template: 'email',
    input: { to: 'u@example.com', subject: 's', text: 't' },
  });
  await engine.runTask(task.id);
  assert.equal(store.get('tasks', task.id).status, 'waiting_approval');

  const result = await router.handle({
    channel: 'dingtalk',
    senderId: 'boss-1',
    chatId: 'c1',
    messageId: 'm-approve-1',
    text: `同意 ${task.id}`,
  });
  assert.match(result.reply, /已受理批准/);

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(store.get('tasks', task.id).status, 'completed');
  assert.equal(sent.length, 1);
});

test('non-allowlisted dingtalk user cannot approve', async () => {
  const store = createStore();
  const engine = new TaskEngine(store, { artifactsDir: path.join(dir, 'artifacts') });
  const router = new ChannelRouter(store, engine, {
    channels: { dingtalk: { approvalChatEnabled: true, approverStaffIds: ['boss-1'] } },
  });
  const task = engine.create({ template: 'email', input: { to: 'a@b.com', subject: 's', text: 't' } });
  await engine.runTask(task.id);

  const result = await router.handle({
    channel: 'dingtalk',
    senderId: 'intruder',
    messageId: 'm-deny-1',
    text: `同意 ${task.id}`,
  });
  assert.match(result.reply, /没有聊天审批权限/);
  assert.equal(store.get('tasks', task.id).status, 'waiting_approval');
});

test('backup and restore returns database to checkpoint', () => {
  const store = createStore();
  store.insert('notes', { id: 'keep', value: 'before-backup' });
  const backup = createBackup({ includeArtifacts: false, retention: 2 });

  store.insert('notes', { id: 'later', value: 'after-backup' });
  assert.equal(store.list('notes').length, 2);

  restoreBackup(backup.dir, { yes: true, includeArtifacts: false });
  const restored = createStore();
  const notes = restored.list('notes');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].id, 'keep');
});

test('admin token protects API while health remains public', async () => {
  process.env.OPENCARY_ADMIN_TOKEN = 'test-token';
  const app = createServer();
  app.config.auth.enabled = true;

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);

    const unauthorized = await fetch(`${base}/api/tools`);
    assert.equal(unauthorized.status, 401);

    const authorized = await fetch(`${base}/api/tools`, {
      headers: { authorization: 'Bearer test-token' },
    });
    assert.equal(authorized.status, 200);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    delete process.env.OPENCARY_ADMIN_TOKEN;
  }
});
