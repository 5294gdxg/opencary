import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { id, nowIso, audit } from './core.js';
import { TOOL_DEFINITIONS } from './tools.js';
import { ModelPoolExhaustedError } from './models.js';

export const TASK_STATUS = [
  'queued',
  'running',
  'waiting_approval',
  'waiting_model',
  'paused',
  'completed',
  'failed',
  'cancelled',
];

function normalizeStep(step, index, existingIds = new Set()) {
  let stepId = step.id || `s${index + 1}`;
  while (existingIds.has(stepId)) stepId = `${stepId}_${Math.random().toString(36).slice(2, 7)}`;
  existingIds.add(stepId);
  return {
    id: stepId,
    title: step.title || step.tool,
    tool: step.tool,
    input: step.input || {},
    status: 'pending',
    attempts: 0,
    approval: step.approval || null,
    result: null,
    error: null,
  };
}

function normalizeResultPath(path) {
  let normalized = String(path || '');
  if (normalized === 'result') return '';
  if (normalized.startsWith('result.')) normalized = normalized.slice('result.'.length);
  return normalized;
}

function getResultPath(result, path) {
  const normalized = normalizeResultPath(path);
  if (!normalized) return result;
  const value = normalized.split('.').reduce((current, key) => (
    current == null ? undefined : current[key]
  ), result);
  if (value === undefined) throw new Error(`结果字段不存在: ${normalized}`);
  return value;
}

function resolveReference(reference, task, currentIndex) {
  const ref = String(reference).trim();
  const steps = Array.isArray(task.steps) ? task.steps : [];
  const completedBefore = steps.slice(0, currentIndex)
    .filter((step) => step.status === 'completed' && step.result !== undefined && step.result !== null);

  if (ref === 'previous' || ref.startsWith('previous.')) {
    const step = completedBefore.filter((item) => item.tool !== 'agent.plan').at(-1);
    if (!step) throw new Error(`引用 ${ref} 时没有已完成的前置步骤`);
    return getResultPath(step.result, ref.slice('previous.'.length));
  }

  if (ref.startsWith('steps.')) {
    const rest = ref.slice('steps.'.length);
    const separator = rest.indexOf('.');
    const stepId = separator >= 0 ? rest.slice(0, separator) : rest;
    const path = separator >= 0 ? rest.slice(separator + 1) : '';
    const step = steps.find((item) => item.id === stepId);
    if (!step || step.status !== 'completed') throw new Error(`引用的步骤 ${stepId} 尚未完成`);
    return getResultPath(step.result, path);
  }

  for (const step of [...completedBefore].reverse()) {
    if (ref === step.tool) return step.result;
    const prefix = `${step.tool}.`;
    if (ref.startsWith(prefix)) {
      return getResultPath(step.result, ref.slice(prefix.length));
    }
  }

  throw new Error(`无法解析步骤结果引用: ${ref}`);
}

export function resolveStepInput(input, task, currentIndex) {
  if (typeof input === 'string') {
    const whole = input.trim().match(/^(?:\{\{\s*([\w.-]+)\s*\}\}|\$\(\s*([\w.-]+)\s*\))$/);
    if (whole) {
      return resolveReference(whole[1] || whole[2], task, currentIndex);
    }

    return input.replace(/\{\{\s*([\w.-]+)\s*\}\}|\$\(\s*([\w.-]+)\s*\)/g, (match, bracesRef, dollarRef) => {
      const value = resolveReference(bracesRef || dollarRef, task, currentIndex);
      if (value === undefined || value === null) {
        throw new Error(`引用 ${bracesRef || dollarRef} 不存在`);
      }
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    });
  }

  if (Array.isArray(input)) {
    return input.map((item) => resolveStepInput(item, task, currentIndex));
  }

  if (input && typeof input === 'object') {
    return Object.fromEntries(Object.entries(input).map(([key, value]) => [
      key,
      resolveStepInput(value, task, currentIndex),
    ]));
  }

  return input;
}

function buildSteps(template, input = {}) {
  if (template === 'agent_request') {
    return [normalizeStep({
      id: 'plan',
      title: '生成执行计划',
      tool: 'agent.plan',
      input: { request: input.request },
    }, 0)];
  }

  if (Array.isArray(input.steps) && input.steps.length) {
    const ids = new Set();
    return input.steps.map((s, i) => normalizeStep(s, i, ids));
  }

  if (template === 'system_inspection') {
    return [{ id: 's1', title: '只读巡检', tool: 'system.inspect', input: {}, status: 'pending', attempts: 0, approval: null, result: null, error: null }];
  }
  if (template === 'note') {
    return [{ id: 's1', title: '写入笔记', tool: 'notes.write', input: { name: input.name, content: input.content }, status: 'pending', attempts: 0, approval: null, result: null, error: null }];
  }
  if (template === 'email') {
    return [{ id: 's1', title: '发送邮件', tool: 'email.send', input: { to: input.to, subject: input.subject, text: input.text }, status: 'pending', attempts: 0, approval: { status: 'pending' }, result: null, error: null }];
  }
  if (template === 'wait') {
    return [{ id: 's1', title: '等待', tool: 'task.wait', input: { ms: input.ms || 0 }, status: 'pending', attempts: 0, approval: null, result: null, error: null }];
  }
  throw new Error(`未知任务模板: ${template}`);
}

export class TaskEngine {
  constructor(store, {
    gateway = null,
    artifactsDir,
    config = {},
    extraTools = {},
    sendEmail = async () => ({ skipped: true }),
  } = {}) {
    this.store = store;
    this.gateway = gateway;
    this.artifactsDir = artifactsDir;
    this.config = config;
    this.extraTools = extraTools;
    this.sendEmail = sendEmail;
    this.running = new Set();
    this.events = new EventEmitter();
  }

  emit(task, action, details = {}) {
    task.events ??= [];
    task.events.push({ id: id('evt'), at: nowIso(), action, details });
    audit(this.store, `task.${action}`, { taskId: task.id, ...details });
  }

  create({ title, template = 'system_inspection', input = {}, level = 'L3', source = 'api', createdBy = 'local' }) {
    const task = {
      id: id('task'),
      title: title || template,
      template,
      level,
      source,
      createdBy,
      status: 'queued',
      input,
      steps: buildSteps(template, input),
      checkpoint: 0,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      startedAt: null,
      finishedAt: null,
      error: null,
      events: [],
    };
    this.store.insert('tasks', task);
    this.emit(task, 'created', { template, level });
    this.persist(task);
    return task;
  }

  persist(task) {
    const saved = this.store.replace('tasks', task.id, task);
    this.events.emit('update', saved);
    return saved;
  }

  async enqueue(taskId) {
    this.runTask(taskId).catch((error) => {
      const task = this.store.get('tasks', taskId);
      if (task && !['completed', 'cancelled'].includes(task.status)) {
        task.status = 'failed';
        task.error = error.message;
        this.emit(task, 'failed', { error: error.message });
        this.persist(task);
      }
    });
  }

  async runTask(taskId) {
    if (this.running.has(taskId)) return this.store.get('tasks', taskId);
    this.running.add(taskId);
    try {
      let task = this.store.get('tasks', taskId);
      if (!task) throw new Error('任务不存在');
      if (['completed', 'cancelled', 'waiting_approval'].includes(task.status)) return task;

      task.status = 'running';
      task.startedAt ||= nowIso();
      this.emit(task, 'started');
      this.persist(task);

      for (let i = task.checkpoint || 0; i < task.steps.length; i += 1) {
        task = this.store.get('tasks', taskId);
        const step = task.steps[i];
        if (!step) break;
        if (step.status === 'completed') {
          task.checkpoint = i + 1;
          this.persist(task);
          continue;
        }

        const tool = { ...TOOL_DEFINITIONS, ...this.extraTools }[step.tool];
        if (!tool) throw new Error(`未安装工具: ${step.tool}`);

        if (tool.requiresApproval && step.approval?.status !== 'approved') {
          step.status = 'waiting_approval';
          step.approval = { ...(step.approval || {}), status: 'pending', requestedAt: nowIso() };
          task.status = 'waiting_approval';
          task.checkpoint = i;
          this.emit(task, 'approval_requested', { stepId: step.id, tool: step.tool });
          this.persist(task);
          return task;
        }

        step.status = 'running';
        step.attempts += 1;
        step.startedAt = nowIso();
        step.idempotencyKey ||= `${task.id}:${step.id}:${step.attempts}`;
        this.emit(task, 'step_started', { stepId: step.id, tool: step.tool, attempt: step.attempts });
        this.persist(task);

        try {
          const taskArtifactsDir = path.join(this.artifactsDir, task.id);
          fs.mkdirSync(taskArtifactsDir, { recursive: true });
          const context = {
            task,
            step,
            config: this.config,
            artifactsDir: this.artifactsDir,
            taskArtifactsDir,
            gateway: this.gateway,
            sendEmail: (message) => this.sendEmail(message, task, step),
          };
          const executableInput = resolveStepInput(step.input || {}, task, i);
          const result = await tool.run(executableInput, context);
          step.result = result;
          step.status = 'completed';
          step.finishedAt = nowIso();
          task.checkpoint = i + 1;

          if (step.tool === 'agent.plan' && Array.isArray(result.steps) && !task.planExpanded) {
            const existingIds = new Set(task.steps.map((s) => s.id));
            const planned = result.steps.map((s, offset) => normalizeStep(s, offset, existingIds));
            task.steps.splice(i + 1, 0, ...planned);
            task.planExpanded = true;
            task.planSummary = result.summary || '';
            this.emit(task, 'plan_expanded', { count: planned.length, model: result.model });
          }

          this.emit(task, 'step_completed', { stepId: step.id });
          this.persist(task);
        } catch (error) {
          step.error = error.message;
          step.finishedAt = nowIso();
          if (error instanceof ModelPoolExhaustedError || error.code === 'MODEL_POOL_EXHAUSTED') {
            step.status = 'waiting_model';
            task.status = 'waiting_model';
            task.checkpoint = i;
            task.error = error.message;
            this.emit(task, 'waiting_model', { retryAfterMs: error.retryAfterMs, failures: error.failures });
            this.persist(task);
            return task;
          }
          step.status = 'failed';
          task.status = 'failed';
          task.error = error.message;
          this.emit(task, 'step_failed', { stepId: step.id, error: error.message });
          this.persist(task);
          return task;
        }
      }

      task = this.store.get('tasks', taskId);
      if (task.checkpoint >= task.steps.length) {
        task.status = 'completed';
        task.finishedAt = nowIso();
        this.emit(task, 'completed');
        this.persist(task);
      }
      return task;
    } finally {
      this.running.delete(taskId);
    }
  }

  approve(taskId, stepId, approver = 'local') {
    const task = this.store.get('tasks', taskId);
    if (!task) return null;
    const step = task.steps.find((s) => s.id === stepId);
    if (!step) return null;
    step.approval = { ...(step.approval || {}), status: 'approved', approver, approvedAt: nowIso() };
    step.status = 'pending';
    task.status = 'queued';
    this.emit(task, 'approved', { stepId, approver });
    this.persist(task);
    return this.runTask(taskId);
  }

  reject(taskId, stepId, approver = 'local', reason = '') {
    const task = this.store.get('tasks', taskId);
    if (!task) return null;
    const step = task.steps.find((s) => s.id === stepId);
    if (!step) return null;
    step.approval = { ...(step.approval || {}), status: 'rejected', approver, reason, rejectedAt: nowIso() };
    step.status = 'failed';
    task.status = 'cancelled';
    task.finishedAt = nowIso();
    this.emit(task, 'rejected', { stepId, approver, reason });
    return this.persist(task);
  }

  resume(taskId) {
    const task = this.store.get('tasks', taskId);
    if (!task) return null;
    if (!['waiting_model', 'paused', 'failed', 'queued'].includes(task.status)) return task;
    task.status = 'queued';
    task.error = null;
    for (const step of task.steps) {
      if (['failed', 'waiting_model'].includes(step.status)) step.status = 'pending';
    }
    this.emit(task, 'resumed');
    this.persist(task);
    return this.runTask(taskId);
  }

  cancel(taskId) {
    const task = this.store.get('tasks', taskId);
    if (!task) return null;
    if (['completed', 'cancelled'].includes(task.status)) return task;
    task.status = 'cancelled';
    task.finishedAt = nowIso();
    this.emit(task, 'cancelled');
    return this.persist(task);
  }
}
