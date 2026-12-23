import test from 'node:test';
import assert from 'node:assert/strict';

const { createStore } = await import('../src/core.js');
const { ChannelRouter, isCompoundWorkRequest } = await import('../src/channels.js');

function routerWithCapturedTask() {
  const store = createStore();
  const created = [];
  const engine = {
    gateway: { targets: () => [{ provider: 'test' }] },
    create(options) {
      const task = { id: `task_${created.length + 1}`, ...options };
      created.push(task);
      return task;
    },
    enqueue() {},
  };
  const router = new ChannelRouter(store, engine, { channels: {} });
  return { router, created };
}

test('compound inspection plus note request is not routed to single-step inspection', () => {
  assert.equal(isCompoundWorkRequest('执行巡检并写入笔记'), true);
  assert.equal(isCompoundWorkRequest('执行一次巡检'), false);
});

test('router creates agent_request for inspection followed by note', async () => {
  const { router, created } = routerWithCapturedTask();
  await router.handle({
    channel: 'web',
    senderId: 'tester',
    text: '执行一次系统巡检，并把摘要写入笔记。',
  });

  assert.equal(created.length, 1);
  assert.equal(created[0].template, 'agent_request');
  assert.match(created[0].input.request, /系统巡检/);
});

test('router keeps plain inspection on deterministic template', async () => {
  const { router, created } = routerWithCapturedTask();
  await router.handle({ channel: 'web', senderId: 'tester', text: '巡检' });

  assert.equal(created.length, 1);
  assert.equal(created[0].template, 'system_inspection');
});
