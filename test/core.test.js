import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-test-'));
process.env.OPENCARY_DATA_DIR = dir;

const { createStore } = await import('../src/core.js');
const { nextCronDate, matchesCron } = await import('../src/cron.js');
const { ModelGateway, ModelPoolExhaustedError, evaluateModel } = await import('../src/models.js');
const { TaskEngine } = await import('../src/tasks.js');
const { TOOL_DEFINITIONS } = await import('../src/tools.js');

test('cron validates and computes next minute match', () => {
  assert.equal(matchesCron(new Date('2026-12-22T09:00:00+08:00'), '0 9 * * *', 'Asia/Shanghai'), true);
  const next = nextCronDate(new Date('2026-12-22T09:01:00+08:00'), '0 9 * * *', 'Asia/Shanghai');
  assert.equal(next.toISOString(), '2026-12-23T01:00:00.000Z');
  assert.throws(() => nextCronDate(new Date(), '99 * * * *'));
});

test('model capability gate blocks weak tool model', () => {
  const weak = evaluateModel('weak-model', ['chat'], 'L3');
  assert.equal(weak.ok, false);
  assert.deepEqual(weak.missing, ['toolCalling', 'planning']);
});

test('gateway fails over after 429', async () => {
  const calls = [];
  const gateway = new ModelGateway({
    providers: [{
      id: 'p1',
      type: 'openai-compatible',
      baseUrl: 'https://model.example/v1',
      apiKeys: ['k1', 'k2'],
      models: [{ id: 'strong-model', capabilities: ['chat', 'toolCalling', 'planning'] }],
    }],
  }, {
    now: () => Date.now(),
    fetchImpl: async (url, options) => {
      const key = options.headers.authorization;
      calls.push(key);
      if (key === 'Bearer k1') {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '1' } });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
    },
  });

  const result = await gateway.chat({ messages: [], level: 'L3' });
  assert.equal(result.content, 'ok');
  assert.deepEqual(calls, ['Bearer k1', 'Bearer k2']);
});

test('task completes read-only inspection and persists checkpoint', async () => {
  const store = createStore();
  const engine = new TaskEngine(store, { artifactsDir: path.join(dir, 'artifacts') });
  const task = engine.create({ title: '巡检', template: 'system_inspection' });
  await engine.runTask(task.id);
  const done = store.get('tasks', task.id);
  assert.equal(done.status, 'completed');
  assert.equal(done.checkpoint, 1);
  assert.ok(done.steps[0].result.cpus > 0);
});

test('high risk email waits for approval then executes once', async () => {
  const store = createStore();
  const sent = [];
  const engine = new TaskEngine(store, {
    artifactsDir: path.join(dir, 'artifacts'),
    sendEmail: async (message) => sent.push(message),
  });
  const task = engine.create({
    title: '发邮件',
    template: 'email',
    input: { to: 'u@example.com', subject: 'hi', text: 'body' },
  });
  await engine.runTask(task.id);
  assert.equal(store.get('tasks', task.id).status, 'waiting_approval');

  await engine.approve(task.id, 's1', 'tester');
  const done = store.get('tasks', task.id);
  assert.equal(done.status, 'completed');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'u@example.com');
});

test('model exhaustion pauses and resume retries from checkpoint', async () => {
  const store = createStore();
  let attempts = 0;
  TOOL_DEFINITIONS['test.flaky'] = {
    name: 'test.flaky',
    risk: 'low',
    requiresApproval: false,
    async run() {
      attempts += 1;
      if (attempts === 1) throw new ModelPoolExhaustedError('all keys cooling', { retryAfterMs: 1 });
      return { recovered: true, attempts };
    },
  };
  const engine = new TaskEngine(store, { artifactsDir: path.join(dir, 'artifacts') });
  const task = engine.create({
    title: '恢复测试',
    template: 'custom',
    input: { steps: [{ tool: 'test.flaky', input: {} }] },
  });
  await engine.runTask(task.id);
  assert.equal(store.get('tasks', task.id).status, 'waiting_model');

  engine.resume(task.id);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const done = store.get('tasks', task.id);
  assert.equal(done.status, 'completed');
  assert.equal(done.steps[0].result.recovered, true);
});
