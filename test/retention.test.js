import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-retention-'));
process.env.OPENCARY_DATA_DIR = dataDir;

const { createStore, paths } = await import('../src/core.js');
const { RetentionManager } = await import('../src/retention.js');
const { ChannelRouter } = await import('../src/channels.js');

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-12-23T00:00:00.000Z');
const iso = (offsetMs) => new Date(NOW.getTime() + offsetMs).toISOString();

function retentionConfig(overrides = {}) {
  return {
    retention: {
      enabled: true,
      messagesDays: 30,
      messagesMax: 0,
      cronRunsDays: 90,
      cronRunsMax: 0,
      auditDays: 180,
      auditMax: 0,
      outboxDays: 90,
      outboxMax: 0,
      tasksDays: 90,
      tasksMax: 0,
      orphanArtifactsDays: 30,
      approvalsDays: 90,
      logsDays: 14,
      browserTempDays: 1,
      backupsDays: 30,
      backupCount: 7,
      deleteTaskArtifacts: true,
      ...overrides,
    },
  };
}

test('retention removes expired records, terminal task artifacts, logs and backups', async () => {
  const p = paths();
  fs.mkdirSync(p.logs, { recursive: true });
  fs.mkdirSync(p.artifacts, { recursive: true });
  const backupRoot = path.join(p.root, 'backups');
  const oldBackup = path.join(backupRoot, '2026-11-01T00-00-00-000Z');
  const newBackup = path.join(backupRoot, '2026-12-20T00-00-00-000Z');
  fs.mkdirSync(oldBackup, { recursive: true });
  fs.mkdirSync(newBackup, { recursive: true });

  const oldLog = path.join(p.logs, 'old.log');
  const newLog = path.join(p.logs, 'new.log');
  fs.writeFileSync(oldLog, 'old');
  fs.writeFileSync(newLog, 'new');
  const oldDate = new Date(NOW.getTime() - 20 * DAY);
  const orphanOldDate = new Date(NOW.getTime() - 31 * DAY);
  fs.utimesSync(oldLog, oldDate, oldDate);

  const oldTaskDir = path.join(p.artifacts, 'task_old_completed');
  const activeTaskDir = path.join(p.artifacts, 'task_waiting_approval');
  const oldOrphanDir = path.join(p.artifacts, 'task_orphan_old');
  const newOrphanDir = path.join(p.artifacts, 'task_orphan_new');
  fs.mkdirSync(oldTaskDir, { recursive: true });
  fs.mkdirSync(activeTaskDir, { recursive: true });
  fs.mkdirSync(oldOrphanDir, { recursive: true });
  fs.mkdirSync(newOrphanDir, { recursive: true });
  fs.writeFileSync(path.join(oldTaskDir, 'report.md'), 'old');
  fs.writeFileSync(path.join(activeTaskDir, 'approval.md'), 'active');
  fs.writeFileSync(path.join(oldOrphanDir, 'lost.md'), 'orphan-old');
  fs.writeFileSync(path.join(newOrphanDir, 'lost.md'), 'orphan-new');
  fs.utimesSync(oldOrphanDir, orphanOldDate, orphanOldDate);

  const store = createStore();
  store.insert('messages', { id: 'msg_old', at: iso(-31 * DAY), text: 'old' });
  store.insert('messages', { id: 'msg_new', at: iso(-1 * DAY), text: 'new' });
  store.insert('cronRuns', { id: 'run_old', startedAt: iso(-91 * DAY) });
  store.insert('audit', { id: 'aud_old', at: iso(-181 * DAY), action: 'old' });
  store.insert('outbox', { id: 'mail_old', at: iso(-91 * DAY) });
  store.insert('approvals', { id: 'ap_old_done', createdAt: iso(-91 * DAY), status: 'approved' });
  store.insert('approvals', { id: 'ap_pending', createdAt: iso(-91 * DAY), status: 'pending' });
  store.insert('tasks', {
    id: 'task_old_completed',
    status: 'completed',
    createdAt: iso(-100 * DAY),
    finishedAt: iso(-91 * DAY),
  });
  store.insert('tasks', {
    id: 'task_recent_failed',
    status: 'failed',
    createdAt: iso(-2 * DAY),
    finishedAt: iso(-1 * DAY),
  });
  store.insert('tasks', {
    id: 'task_waiting_approval',
    status: 'waiting_approval',
    createdAt: iso(-100 * DAY),
    updatedAt: iso(-91 * DAY),
  });

  const manager = new RetentionManager(store, {
    pathsInfo: p,
    config: retentionConfig(),
    now: () => NOW,
  });
  const report = await manager.runOnce();

  assert.equal(report.dryRun, false);
  assert.equal(report.collections.messages.removed, 1);
  assert.equal(report.collections.cronRuns.removed, 1);
  assert.equal(report.collections.outbox.removed, 1);
  assert.equal(report.collections.approvals.removed, 1);
  assert.equal(report.collections.tasks.removed, 1);
  assert.equal(store.list('messages').map((x) => x.id).join(','), 'msg_new');
  assert.deepEqual(store.list('cronRuns'), []);
  assert.deepEqual(store.list('outbox'), []);
  assert.equal(store.list('approvals').map((x) => x.id).join(','), 'ap_pending');
  assert.deepEqual(store.list('tasks').map((x) => x.id).sort(), [
    'task_recent_failed',
    'task_waiting_approval',
  ]);
  assert.equal(fs.existsSync(oldTaskDir), false);
  assert.equal(fs.existsSync(activeTaskDir), true);
  assert.equal(fs.existsSync(oldOrphanDir), false);
  assert.equal(fs.existsSync(newOrphanDir), true);
  assert.equal(fs.existsSync(oldLog), false);
  assert.equal(fs.existsSync(newLog), true);
  assert.equal(fs.existsSync(oldBackup), false);
  assert.equal(fs.existsSync(newBackup), true);

  const auditActions = store.list('audit').map((x) => x.action);
  assert.ok(auditActions.includes('retention.completed'));
});

test('retention dry run does not delete records or files', async () => {
  const dryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-retention-dry-'));
  process.env.OPENCARY_DATA_DIR = dryDir;
  const dryPaths = paths();
  const oldLog = path.join(dryPaths.logs, 'old.log');
  fs.mkdirSync(dryPaths.logs, { recursive: true });
  fs.writeFileSync(oldLog, 'old');
  const oldDate = new Date(NOW.getTime() - 20 * DAY);
  fs.utimesSync(oldLog, oldDate, oldDate);

  const store = createStore();
  store.insert('messages', { id: 'dry_msg', at: iso(-31 * DAY) });
  const manager = new RetentionManager(store, {
    pathsInfo: dryPaths,
    config: retentionConfig(),
    now: () => NOW,
  });
  const report = await manager.runOnce({ dryRun: true });

  assert.equal(report.dryRun, true);
  assert.equal(report.collections.messages.removed, 1);
  assert.equal(store.list('messages').length, 1);
  assert.equal(fs.existsSync(oldLog), true);
});

test('row cap keeps newest records when age retention is disabled', async () => {
  const capDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-retention-cap-'));
  process.env.OPENCARY_DATA_DIR = capDir;
  const capPaths = paths();
  const store = createStore();
  for (let i = 0; i < 3; i += 1) {
    store.insert('messages', { id: `m${i}`, at: iso(-i * HOUR) });
  }
  const manager = new RetentionManager(store, {
    pathsInfo: capPaths,
    config: retentionConfig({ messagesDays: 0, messagesMax: 2 }),
    now: () => NOW,
  });
  await manager.runOnce();
  assert.deepEqual(store.list('messages').map((x) => x.id), ['m0', 'm1']);
});

test('channel in-memory dedupe keys expire instead of growing forever', () => {
  const router = new ChannelRouter(createStore(), { gateway: null }, {});
  router.rememberMessageId('abc', 1000);
  assert.equal(router.isDuplicateMessageId('abc', 1000 + 6 * DAY), true);
  assert.equal(router.isDuplicateMessageId('abc', 1000 + 8 * DAY), false);
  assert.equal(router.seen.size, 0);
});
