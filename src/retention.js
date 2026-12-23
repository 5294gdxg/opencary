import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paths, DEFAULT_CONFIG, audit } from './core.js';
import { pruneBackups } from './maintenance.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const TERMINAL_TASK_STATUSES = new Set(['completed', 'failed', 'cancelled']);
const TERMINAL_APPROVAL_STATUSES = new Set(['approved', 'rejected', 'expired', 'cancelled']);

function timestampOf(doc, fields) {
  for (const field of fields) {
    const value = Date.parse(doc?.[field]);
    if (Number.isFinite(value)) return value;
  }
  return NaN;
}

function isExpired(doc, { days, fields, now }) {
  if (!Number.isFinite(Number(days)) || Number(days) <= 0) return false;
  const time = timestampOf(doc, fields);
  return Number.isFinite(time) && now - time > Number(days) * DAY_MS;
}

function selectForRetention(docs, options) {
  const {
    days,
    max,
    fields,
    now,
    terminalOnly = false,
    terminalStatuses = null,
  } = options;

  const protectedDocs = [];
  const eligible = [];

  for (const [index, doc] of docs.entries()) {
    const terminal = !terminalStatuses || terminalStatuses.has(doc.status);
    if (terminalOnly && !terminal) {
      protectedDocs.push({ doc, index });
    } else {
      eligible.push({ doc, index });
    }
  }

  const ageRemoved = eligible.filter(({ doc }) => isExpired(doc, { days, fields, now }));
  let keptEligible = eligible.filter(({ doc }) => !isExpired(doc, { days, fields, now }));

  const removed = [...ageRemoved];
  const maxRows = Number(max);
  const capacity = Number.isFinite(maxRows) && maxRows > 0
    ? Math.max(0, Math.floor(maxRows) - protectedDocs.length)
    : Infinity;

  if (Number.isFinite(capacity) && keptEligible.length > capacity) {
    const sorted = [...keptEligible].sort((a, b) => {
      const ta = timestampOf(a.doc, fields);
      const tb = timestampOf(b.doc, fields);
      const va = Number.isFinite(ta) ? ta : -Infinity;
      const vb = Number.isFinite(tb) ? tb : -Infinity;
      if (va !== vb) return va - vb;
      return a.index - b.index;
    });
    const excessCount = keptEligible.length - capacity;
    removed.push(...sorted.slice(0, excessCount));
    const removedIndexes = new Set(removed.map((item) => item.index));
    keptEligible = keptEligible.filter(({ index }) => !removedIndexes.has(index));
  }

  const removedIndexes = new Set(removed.map((item) => item.index));
  const kept = [
    ...protectedDocs.map(({ doc }) => doc),
    ...keptEligible.map(({ doc }) => doc),
  ];

  return {
    kept,
    removed: removed.map(({ doc }) => doc),
    removedIndexes,
  };
}

function cleanFilesInDirectory(dir, { days, now, prefix = '', directories = false, dryRun = false }) {
  const removed = [];
  if (!dir || !fs.existsSync(dir) || Number(days) <= 0) return removed;

  const cutoff = now - Number(days) * DAY_MS;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (prefix && !entry.name.startsWith(prefix)) continue;
    const fullPath = path.join(dir, entry.name);
    const isTarget = directories ? entry.isDirectory() : entry.isFile();
    if (!isTarget) continue;

    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (stat.mtimeMs > cutoff) continue;

    removed.push(fullPath);
    if (!dryRun) fs.rmSync(fullPath, { recursive: true, force: true });
  }
  return removed;
}

export class RetentionManager {
  constructor(store, { pathsInfo = paths(), config = {}, now = () => new Date() } = {}) {
    this.store = store;
    this.paths = pathsInfo;
    this.config = config;
    this.now = now;
    this.timer = null;
    this.running = false;
  }

  get settings() {
    return { ...DEFAULT_CONFIG.retention, ...(this.config.retention || {}) };
  }

  processCollection(name, spec, { dryRun, now }) {
    const docs = this.store.list(name);
    const selection = selectForRetention(docs, { ...spec, now });
    if (!dryRun && selection.removed.length) {
      const ids = new Set(selection.removed.map((doc) => doc.id).filter(Boolean));
      if (ids.size) this.store.deleteMany(name, (doc) => ids.has(doc.id));
    }
    return {
      before: docs.length,
      removed: selection.removed.length,
      remaining: docs.length - selection.removed.length,
      removedDocs: selection.removed,
    };
  }

  removeArtifactDirs(dirs, { dryRun, label }) {
    const result = { deletedDirs: [], errors: [] };
    const root = path.resolve(this.paths.artifacts);
    if (!this.settings.deleteTaskArtifacts || !fs.existsSync(root)) return result;

    for (const dir of dirs) {
      const resolved = path.resolve(dir);
      if (resolved === root || !resolved.startsWith(`${root}${path.sep}`)) continue;
      if (!fs.existsSync(resolved)) continue;
      result.deletedDirs.push(resolved);
      if (!dryRun) {
        try {
          fs.rmSync(resolved, { recursive: true, force: true });
        } catch (error) {
          result.errors.push({ [label]: path.basename(resolved), error: error.message });
        }
      }
    }
    return result;
  }

  removeTaskArtifacts(tasks, options) {
    const root = path.resolve(this.paths.artifacts);
    const dirs = tasks
      .filter((task) => task?.id && !/[\\/]|\.\./.test(task.id))
      .map((task) => path.join(root, task.id));
    return this.removeArtifactDirs(dirs, { ...options, label: 'taskId' });
  }

  cleanOrphanArtifacts({ dryRun, now }) {
    const result = { deletedDirs: [], errors: [] };
    const root = path.resolve(this.paths.artifacts);
    const days = Number(this.settings.orphanArtifactsDays);
    if (!this.settings.deleteTaskArtifacts || days <= 0 || !fs.existsSync(root)) return result;

    const knownTaskIds = new Set(this.store.list('tasks').map((task) => task.id));
    const cutoff = now - days * DAY_MS;
    const staleDirs = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('task_') && !knownTaskIds.has(entry.name))
      .map((entry) => {
        const fullPath = path.join(root, entry.name);
        try {
          return fs.statSync(fullPath).mtimeMs < cutoff ? fullPath : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    return this.removeArtifactDirs(staleDirs, { dryRun, label: 'taskId' });
  }

  async runOnce({ dryRun = false } = {}) {
    if (this.running) return { skipped: true, reason: 'already_running' };
    this.running = true;
    const startedAt = new Date(this.now()).toISOString();
    const now = this.now().getTime();
    const settings = this.settings;
    const report = {
      startedAt,
      finishedAt: null,
      dryRun,
      collections: {},
      artifacts: { deletedDirs: [], errors: [] },
      orphanArtifacts: { deletedDirs: [], errors: [] },
      files: { logs: [], browserTemp: [] },
      backups: { removed: [], errors: [] },
      totalRemoved: 0,
    };

    try {
      const specs = {
        messages: {
          days: settings.messagesDays,
          max: settings.messagesMax,
          fields: ['at', 'createdAt'],
        },
        cronRuns: {
          days: settings.cronRunsDays,
          max: settings.cronRunsMax,
          fields: ['startedAt', 'finishedAt', 'createdAt'],
        },
        audit: {
          days: settings.auditDays,
          max: settings.auditMax,
          fields: ['at', 'createdAt'],
        },
        outbox: {
          days: settings.outboxDays,
          max: settings.outboxMax,
          fields: ['at', 'createdAt'],
        },
        approvals: {
          days: settings.approvalsDays,
          max: 0,
          fields: ['updatedAt', 'createdAt'],
          terminalOnly: true,
          terminalStatuses: TERMINAL_APPROVAL_STATUSES,
        },
      };

      for (const [name, spec] of Object.entries(specs)) {
        const result = this.processCollection(name, spec, { dryRun, now });
        report.collections[name] = {
          before: result.before,
          removed: result.removed,
          remaining: result.remaining,
        };
        report.totalRemoved += result.removed;
      }

      const taskResult = this.processCollection('tasks', {
        days: settings.tasksDays,
        max: settings.tasksMax,
        fields: ['finishedAt', 'updatedAt', 'createdAt'],
        terminalOnly: true,
        terminalStatuses: TERMINAL_TASK_STATUSES,
      }, { dryRun, now });
      report.collections.tasks = {
        before: taskResult.before,
        removed: taskResult.removed,
        remaining: taskResult.remaining,
      };
      report.totalRemoved += taskResult.removed;
      report.artifacts = this.removeTaskArtifacts(taskResult.removedDocs, { dryRun });
      report.orphanArtifacts = this.cleanOrphanArtifacts({ dryRun, now });
      report.totalRemoved += report.orphanArtifacts.deletedDirs.length;

      report.files.logs = cleanFilesInDirectory(this.paths.logs, {
        days: settings.logsDays,
        now,
        dryRun,
      });
      report.files.browserTemp = cleanFilesInDirectory(os.tmpdir(), {
        days: Math.max(1, Number(settings.browserTempDays) || 1),
        now,
        prefix: 'opencary-chrome-',
        directories: true,
        dryRun,
      });
      report.totalRemoved += report.files.logs.length + report.files.browserTemp.length;

      try {
        report.backups = pruneBackups(path.join(this.paths.root, 'backups'), {
          retention: settings.backupCount,
          maxAgeDays: settings.backupsDays,
          now: new Date(now),
          dryRun,
        });
        report.totalRemoved += report.backups.removed.length;
      } catch (error) {
        report.backups.errors.push(error.message);
      }

      report.finishedAt = new Date(this.now()).toISOString();
      if (!dryRun && report.totalRemoved > 0) {
        audit(this.store, 'retention.completed', {
          collections: Object.fromEntries(Object.entries(report.collections).map(([k, v]) => [k, v.removed])),
          artifacts: report.artifacts.deletedDirs.length,
          orphanArtifacts: report.orphanArtifacts.deletedDirs.length,
          logs: report.files.logs.length,
          browserTemp: report.files.browserTemp.length,
          backups: report.backups.removed.length,
          errors: [
            ...report.artifacts.errors,
            ...report.orphanArtifacts.errors,
            ...report.backups.errors,
          ].slice(0, 20),
        });
      }
      return report;
    } finally {
      this.running = false;
    }
  }

  start() {
    const settings = this.settings;
    if (!settings.enabled || this.timer) return;
    if (settings.runOnStart) {
      this.runOnce().catch((error) => console.error('[retention]', error.message));
    }
    const hours = Number(settings.intervalHours);
    const intervalMs = (Number.isFinite(hours) && hours > 0 ? hours : 24) * HOUR_MS;
    this.timer = setInterval(() => {
      this.runOnce().catch((error) => console.error('[retention]', error.message));
    }, intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
