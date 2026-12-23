import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-agent-'));
process.env.OPENCARY_DATA_DIR = dir;

const { createStore } = await import('../src/core.js');
const { TaskEngine } = await import('../src/tasks.js');
const { createPlannerTool } = await import('../src/planner.js');
const { htmlToText } = await import('../src/capabilities/web.js');
const { normalizeDingTalkMessage } = await import('../src/channels/dingtalk.js');
const { isPrivateIP } = await import('../src/netguard.js');

test('planner expands agent request into durable tool steps', async () => {
  const store = createStore();
  const gateway = {
    targets: () => [{ modelId: 'strong' }],
    chat: async () => ({
      model: 'strong-model',
      provider: 'test',
      content: JSON.stringify({
        summary: '写入一条笔记',
        steps: [
          { title: '写文件', tool: 'files.write', input: { path: 'result.md', content: '# hello' } },
        ],
      }),
    }),
  };
  const engine = new TaskEngine(store, {
    gateway,
    artifactsDir: path.join(dir, 'artifacts'),
    config: { agent: { maxPlannedSteps: 5 } },
    extraTools: createPlannerTool(),
  });

  const task = engine.create({
    title: '写笔记',
    template: 'agent_request',
    input: { request: '帮我写一个 hello 笔记' },
  });
  await engine.runTask(task.id);
  const done = store.get('tasks', task.id);

  assert.equal(done.status, 'completed');
  assert.equal(done.planExpanded, true);
  assert.equal(done.steps.length, 2);
  assert.equal(done.steps[1].tool, 'files.write');
  const file = path.join(dir, 'artifacts', task.id, 'result.md');
  assert.equal(fs.readFileSync(file, 'utf8'), '# hello');
});

test('planner rejects unknown tool', async () => {
  const store = createStore();
  const gateway = {
    chat: async () => ({ content: JSON.stringify({ steps: [{ tool: 'rm.rf', input: {} }] }) }),
  };
  const engine = new TaskEngine(store, {
    gateway,
    artifactsDir: path.join(dir, 'artifacts'),
    extraTools: createPlannerTool(),
  });
  const task = engine.create({ template: 'agent_request', input: { request: 'bad' } });
  await engine.runTask(task.id);
  assert.equal(store.get('tasks', task.id).status, 'failed');
  assert.match(store.get('tasks', task.id).error, /未安装工具/);
});

test('html extraction removes scripts and tags', () => {
  const result = htmlToText('<html><head><title>T</title></head><body><script>x=1</script><h1>Hello</h1><p>World</p></body></html>');
  assert.equal(result.title, 'T');
  assert.match(result.text, /Hello/);
  assert.match(result.text, /World/);
  assert.doesNotMatch(result.text, /x=1/);
});

test('network guard blocks private and loopback addresses', () => {
  assert.equal(isPrivateIP('127.0.0.1'), true);
  assert.equal(isPrivateIP('192.168.1.10'), true);
  assert.equal(isPrivateIP('10.2.3.4'), true);
  assert.equal(isPrivateIP('8.8.8.8'), false);
});

test('dingtalk message normalization strips mention and maps ids', () => {
  const msg = normalizeDingTalkMessage({
    headers: { messageId: 'm1', appId: 'app' },
    data: JSON.stringify({
      msgId: 'm1',
      conversationId: 'c1',
      senderStaffId: 'u1',
      senderNick: 'Alice',
      conversationType: '1',
      sessionWebhook: 'https://example.invalid/hook',
      text: { content: '@robot 巡检' },
    }),
  });
  assert.equal(msg.channel, 'dingtalk');
  assert.equal(msg.chatId, 'c1');
  assert.equal(msg.senderId, 'u1');
  assert.equal(msg.text, '巡检');
  assert.equal(msg.replyEndpoint, 'https://example.invalid/hook');
});
