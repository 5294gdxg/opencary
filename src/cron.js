import { id, nowIso, audit } from './core.js';

const MINUTE = 60 * 1000;

function timeParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  });
  const map = {};
  for (const part of fmt.formatToParts(date)) map[part.type] = part.value;
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    minute: Number(map.minute),
    hour: Number(map.hour) % 24,
    day: Number(map.day),
    month: Number(map.month),
    weekday: dowMap[map.weekday],
  };
}

function matchField(expr, value, min, max) {
  if (expr === '*') return true;
  for (const piece of String(expr).split(',')) {
    const stepMatch = piece.match(/^(.+)\/(\d+)$/);
    const step = stepMatch ? Number(stepMatch[2]) : 1;
    const range = stepMatch ? stepMatch[1] : piece;
    let start = min;
    let end = max;
    if (range !== '*') {
      const ends = range.split('-').map(Number);
      start = ends[0];
      end = ends[1] ?? ends[0];
    }
    if (Number.isNaN(start) || Number.isNaN(end) || step < 1) throw new Error(`非法 cron 字段: ${expr}`);
    for (let candidate = start; candidate <= end; candidate += step) {
      if (candidate === value) return true;
    }
  }
  return false;
}

export function validateCron(expr) {
  const fields = String(expr || '').trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('Cron 表达式必须是 5 段：分 时 日 月 周');
  const ranges = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  fields.forEach((field, i) => {
    if (!/^[\d*,/\-]+$/.test(field)) throw new Error(`Cron 字段含非法字符: ${field}`);
    const values = field === '*' ? [ranges[i][0]] : field.split(',').flatMap((p) => {
      const [range] = p.split('/');
      return range === '*' ? [ranges[i][0]] : range.split('-').map(Number);
    });
    for (const v of values) if (v < ranges[i][0] || v > ranges[i][1]) throw new Error(`Cron 字段超出范围: ${field}`);
  });
  return fields;
}

export function matchesCron(date, expr, timeZone = 'Asia/Shanghai') {
  const [minute, hour, day, month, weekday] = validateCron(expr);
  const p = timeParts(date, timeZone);
  return (
    matchField(minute, p.minute, 0, 59) &&
    matchField(hour, p.hour, 0, 23) &&
    matchField(day, p.day, 1, 31) &&
    matchField(month, p.month, 1, 12) &&
    matchField(weekday, p.weekday, 0, 6)
  );
}

export function nextCronDate(from = new Date(), expr, timeZone = 'Asia/Shanghai') {
  validateCron(expr);
  const candidate = new Date(Math.ceil((from.getTime() + 1000) / MINUTE) * MINUTE);
  for (let i = 0; i < 366 * 24 * 60; i += 1) {
    if (matchesCron(candidate, expr, timeZone)) return candidate;
    candidate.setTime(candidate.getTime() + MINUTE);
  }
  throw new Error('未来一年内没有匹配的 Cron 时间');
}

export class CronScheduler {
  constructor(store, engine, config) {
    this.store = store;
    this.engine = engine;
    this.config = config;
    this.timer = null;
    this.ticking = false;
  }

  add({ name, expr, template = 'system_inspection', input = {}, enabled = true, missedPolicy = 'skip' }) {
    validateCron(expr);
    const job = {
      id: id('cron'),
      name,
      expr,
      template,
      input,
      enabled,
      missedPolicy,
      timezone: this.config.cron.timezone,
      nextRunAt: nextCronDate(new Date(), expr, this.config.cron.timezone).toISOString(),
      lastRunAt: null,
      lastStatus: null,
      lockedAt: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.store.insert('cronJobs', job);
    audit(this.store, 'cron.added', { jobId: job.id, name, expr });
    return job;
  }

  list() {
    return this.store.list('cronJobs');
  }

  update(jobId, patch) {
    const job = this.store.get('cronJobs', jobId);
    if (!job) return null;
    const expr = patch.expr || job.expr;
    if (patch.expr || patch.enabled === true) {
      validateCron(expr);
      patch.nextRunAt = nextCronDate(new Date(), expr, job.timezone).toISOString();
      patch.lockedAt = null;
    }
    return this.store.update('cronJobs', jobId, patch);
  }

  remove(jobId) {
    return this.store.remove('cronJobs', jobId);
  }

  async runJob(jobId, reason = 'manual') {
    const job = this.store.get('cronJobs', jobId);
    if (!job) throw new Error('定时任务不存在');
    const run = {
      id: id('cronrun'),
      jobId,
      reason,
      startedAt: nowIso(),
      finishedAt: null,
      status: 'running',
      taskId: null,
      error: null,
    };
    this.store.insert('cronRuns', run);
    this.store.update('cronJobs', jobId, { lockedAt: nowIso(), lastRunAt: run.startedAt, lastStatus: 'running' });

    try {
      const task = this.engine.create({
        title: `${job.name} - ${new Date().toLocaleString('zh-CN')}`,
        template: job.template,
        input: job.input,
        source: `cron:${jobId}`,
        createdBy: 'scheduler',
      });
      run.taskId = task.id;
      await this.engine.runTask(task.id);
      const finalTask = this.store.get('tasks', task.id);
      run.status = finalTask.status === 'completed' ? 'success' : finalTask.status;
      run.finishedAt = nowIso();
      this.store.replace('cronRuns', run.id, run);
      this.store.update('cronJobs', jobId, {
        lockedAt: null,
        lastStatus: run.status,
        nextRunAt: nextCronDate(new Date(), job.expr, job.timezone).toISOString(),
      });
      return run;
    } catch (error) {
      run.status = 'failed';
      run.error = error.message;
      run.finishedAt = nowIso();
      this.store.replace('cronRuns', run.id, run);
      this.store.update('cronJobs', jobId, { lockedAt: null, lastStatus: 'failed' });
      throw error;
    }
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = Date.now();
      const lockMs = Number(this.config.cron.lockMinutes || 10) * 60 * 1000;
      for (const job of this.list()) {
        if (!job.enabled || !job.nextRunAt) continue;
        const due = new Date(job.nextRunAt).getTime() <= now;
        const staleLock = job.lockedAt && now - new Date(job.lockedAt).getTime() > lockMs;
        if (!due || (job.lockedAt && !staleLock)) continue;

        if (job.missedPolicy === 'skip' && now - new Date(job.nextRunAt).getTime() > MINUTE * 5) {
          this.store.update('cronJobs', job.id, {
            nextRunAt: nextCronDate(new Date(), job.expr, job.timezone).toISOString(),
          });
          continue;
        }
        await this.runJob(job.id, 'schedule').catch(() => {});
      }
    } finally {
      this.ticking = false;
    }
  }

  start() {
    if (this.timer) return;
    const seconds = Number(this.config.cron.tickSeconds || 30);
    this.timer = setInterval(() => this.tick(), seconds * 1000);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
