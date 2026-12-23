import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { validatePlan, planRequest, findMissingPlanActions } = await import('../src/planner.js');
const { TOOL_DEFINITIONS } = await import('../src/tools.js');
const { resolveStepInput } = await import('../src/tasks.js');

test('planner rejects notes.write without content', () => {
  assert.throws(
    () => validatePlan({ steps: [{ title: '写笔记', tool: 'notes.write', input: {} }] }),
    /缺少必填参数 content/,
  );
});

test('planner retries once after invalid tool arguments', async () => {
  const calls = [];
  const gateway = {
    async chat() {
      calls.push(1);
      if (calls.length === 1) {
        return {
          model: 'weak-model',
          provider: 'test',
          content: JSON.stringify({ steps: [{ tool: 'notes.write', input: {} }] }),
        };
      }
      return {
        model: 'strong-model',
        provider: 'test',
        content: JSON.stringify({
          summary: '记录完成',
          steps: [{ tool: 'notes.write', input: { content: '真实正文' } }],
        }),
      };
    },
  };

  const plan = await planRequest(gateway, '记录真实正文');
  assert.equal(calls.length, 2);
  assert.equal(plan.model, 'strong-model');
  assert.equal(plan.steps[0].input.content, '真实正文');
});

test('plan coverage check requires note step when user asks to save inspection summary', () => {
  const missing = findMissingPlanActions(
    '执行系统巡检，并把摘要写入笔记',
    [{ tool: 'system.inspect' }],
  );
  assert.match(missing, /notes\.write/);
  assert.equal(findMissingPlanActions('只执行系统巡检', [{ tool: 'system.inspect' }]), null);
});

test('planner retries when first plan omits explicitly requested note step', async () => {
  const calls = [];
  const gateway = {
    async chat() {
      calls.push(1);
      if (calls.length === 1) {
        return {
          model: 'weak-model',
          provider: 'test',
          content: JSON.stringify({ steps: [{ tool: 'system.inspect', input: {} }] }),
        };
      }
      return {
        model: 'strong-model',
        provider: 'test',
        content: JSON.stringify({
          summary: '巡检并记录',
          steps: [
            { tool: 'system.inspect', input: {} },
            { tool: 'notes.write', input: { content: '巡检摘要', includePreviousResults: true } },
          ],
        }),
      };
    },
  };

  const plan = await planRequest(gateway, '执行系统巡检，并把摘要写入笔记');
  assert.equal(calls.length, 2);
  assert.deepEqual(plan.steps.map((step) => step.tool), ['system.inspect', 'notes.write']);
  assert.equal(plan.steps[1].input.includePreviousResults, true);
});

test('step input resolves prior tool result references without shell execution', () => {
  const task = {
    steps: [
      { id: 'plan', tool: 'agent.plan', status: 'completed', result: {} },
      { id: 's1', tool: 'system.inspect', status: 'completed', result: { hostname: 'host-a', nodeVersion: 'v22' } },
      { id: 's2', tool: 'notes.write', status: 'running' },
    ],
  };

  assert.equal(
    resolveStepInput('主机：$(system.inspect.hostname)，Node：{{previous.result.nodeVersion}}', task, 2),
    '主机：host-a，Node：v22',
  );
  assert.deepEqual(
    resolveStepInput({ host: '{{steps.s1.result.hostname}}' }, task, 2),
    { host: 'host-a' },
  );
  assert.throws(() => resolveStepInput('$(system.inspect.missing)', task, 2), /不存在|无法解析/);
});

test('notes tool appends real previous inspection result for summary requests', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-notes-chain-'));
  const taskDir = path.join(root, 'task-chain');
  fs.mkdirSync(taskDir, { recursive: true });

  const result = await TOOL_DEFINITIONS['notes.write'].run({
    content: '# 巡检摘要\n系统已完成巡检。',
  }, {
    artifactsDir: root,
    taskArtifactsDir: taskDir,
    task: {
      input: { request: '执行系统巡检，并把主机名和状态摘要写入笔记' },
      steps: [{
        tool: 'system.inspect',
        status: 'completed',
        result: { hostname: 'test-host', status: 'ok' },
      }],
    },
  });

  const text = fs.readFileSync(result.file, 'utf8');
  assert.match(text, /test-host/);
  assert.match(text, /system\.inspect/);
});

test('notes tool rejects empty content and writes inside task artifact directory', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-notes-'));
  const taskDir = path.join(root, 'task-1');
  fs.mkdirSync(taskDir, { recursive: true });

  await assert.rejects(
    () => TOOL_DEFINITIONS['notes.write'].run({ content: '   ' }, {
      artifactsDir: root,
      taskArtifactsDir: taskDir,
    }),
    /非空 content/,
  );

  const result = await TOOL_DEFINITIONS['notes.write'].run({
    name: '联调记录.md',
    content: '# 成功',
  }, {
    artifactsDir: root,
    taskArtifactsDir: taskDir,
  });

  assert.equal(path.dirname(result.file), taskDir);
  assert.equal(fs.readFileSync(result.file, 'utf8'), '# 成功');
});
