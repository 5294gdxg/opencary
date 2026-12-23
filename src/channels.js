import { id, nowIso, audit } from './core.js';
import { DingTalkStreamAdapter } from './channels/dingtalk.js';
import { WeComApiClient } from './channels/wecom-api.js';

export function isCompoundWorkRequest(text) {
  return /(笔记|文档|报告|表格|邮件|搜索|浏览器|网页|定时|cron|然后|之后|接着|同时|并把|并将|再把|再将)/i.test(String(text || ''));
}

export function channelDoctor(config) {
  const d = config.channels || {};
  return [
    {
      id: 'dingtalk',
      name: '钉钉 Stream',
      enabled: Boolean(d.dingtalk?.enabled),
      ready: Boolean(d.dingtalk?.clientId && d.dingtalk?.clientSecret),
      mode: 'stream',
      message: d.dingtalk?.clientId && d.dingtalk?.clientSecret
        ? '凭证已配置；启动服务后将通过钉钉 Stream 长连接接收机器人消息。'
        : '需要企业内部应用 Client ID、Client Secret、机器人权限，并在钉钉后台选择 Stream 模式后发布。',
    },
    {
      id: 'wechat',
      name: '微信 ClawBot（实验）',
      enabled: Boolean(d.wechat?.enabled),
      ready: false,
      mode: 'clawbot-experimental',
      message: '需先验证插件许可、商用分发、扫码保活、消息类型和账号风险；当前版本不提供绕过官方协议的登录器。',
    },
    {
      id: 'wecom',
      name: '企业微信自建应用',
      enabled: Boolean(d.wecom?.enabled),
      ready: Boolean(d.wecom?.corpId && d.wecom?.agentId && d.wecom?.secret && d.wecom?.token && d.wecom?.encodingAesKey),
      mode: 'webhook',
      message: '正式接收消息需要公网 HTTPS 回调、URL 校验、签名和解密；可在后续版本接入。',
    },
  ];
}

const MESSAGE_DEDUP_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MESSAGE_DEDUP_MAX = 10000;
const NOTIFICATION_DEDUP_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NOTIFICATION_DEDUP_MAX = 5000;

function pruneDedupMap(map, ttlMs, maxSize, now = Date.now()) {
  for (const [key, seenAt] of map) {
    if (now - seenAt > ttlMs) map.delete(key);
  }
  while (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function compactResult(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  try {
    const text = JSON.stringify(value, null, 2);
    return text.length > 1200 ? `${text.slice(0, 1200)}…` : text;
  } catch {
    return String(value);
  }
}

export function formatTaskUpdate(task) {
  const title = `【${task.status}】${task.title}`;
  if (task.status === 'completed') {
    const last = [...(task.steps || [])].reverse().find((s) => s.status === 'completed');
    const detail = last?.result ? `\n${compactResult(last.result)}` : '';
    return `${title}\n任务已完成。${detail}`.slice(0, 4000);
  }
  if (task.status === 'waiting_approval') {
    const step = task.steps?.find((s) => s.status === 'waiting_approval');
    return `${title}\n步骤「${step?.title || ''}」需要人工确认，请在 OpenCary 控制台批准或拒绝。`;
  }
  if (task.status === 'waiting_model') {
    return `${title}\n模型池暂时不可用，检查点已保存；Key 或额度恢复后可自动或手动续跑。\n${task.error || ''}`;
  }
  if (task.status === 'failed') {
    return `${title}\n${task.error || '执行失败'}`;
  }
  return null;
}

export class ChannelRouter {
  constructor(store, engine, config = {}) {
    this.store = store;
    this.engine = engine;
    this.config = config;
    this.seen = new Map();
  }

  isDuplicateMessageId(messageId, now = Date.now()) {
    pruneDedupMap(this.seen, MESSAGE_DEDUP_TTL_MS, MESSAGE_DEDUP_MAX, now);
    const seenAt = this.seen.get(messageId);
    return Boolean(seenAt && now - seenAt <= MESSAGE_DEDUP_TTL_MS);
  }

  rememberMessageId(messageId, now = Date.now()) {
    this.seen.delete(messageId);
    this.seen.set(messageId, now);
    pruneDedupMap(this.seen, MESSAGE_DEDUP_TTL_MS, MESSAGE_DEDUP_MAX, now);
  }

  resolveTask(token) {
    if (!token) return null;
    const exact = this.store.get('tasks', token);
    if (exact) return exact;
    const matches = this.store.list('tasks').filter((task) => task.id.includes(token));
    return matches.length === 1 ? matches[0] : null;
  }

  async handleApproval(normalized) {
    const providerConfig = normalized.channel === 'dingtalk'
      ? this.config.channels?.dingtalk
      : normalized.channel === 'wecom'
        ? this.config.channels?.wecom
        : null;
    if (!providerConfig) return null;

    const approveMatch = normalized.text.match(/^(?:同意|批准|approve)\s+([A-Za-z0-9_-]+)(?:\s+(\S+))?/i);
    const rejectMatch = normalized.text.match(/^(?:拒绝|驳回|reject)\s+([A-Za-z0-9_-]+)(?:\s+(\S+))?(?:\s+(.+))?/i);
    const match = approveMatch || rejectMatch;
    if (!match) return null;

    if (!providerConfig.approvalChatEnabled) return '聊天审批未启用。请在 OpenCary 控制台审批。';
    const approverIds = normalized.channel === 'dingtalk'
      ? providerConfig.approverStaffIds
      : providerConfig.approverUserIds;
    const allowed = new Set(approverIds || []);
    if (!allowed.has(normalized.senderId)) {
      audit(this.store, 'approval.denied_chat', { channel: normalized.channel, senderId: normalized.senderId });
      return allowed.size
        ? '当前账号没有聊天审批权限。'
        : '聊天审批尚未配置审批人白名单，请先在控制台配置审批人。';
    }

    const task = this.resolveTask(match[1]);
    if (!task) return '没有找到唯一匹配的任务，请使用完整或更长的任务 ID。';
    const step = (match[2] && task.steps.find((s) => s.id === match[2]))
      || task.steps.find((s) => s.status === 'waiting_approval');
    if (!step) return '该任务没有等待审批的步骤。';

    if (approveMatch) {
      this.engine.approve(task.id, step.id, normalized.senderId).catch((error) => {
        audit(this.store, 'approval.chat_failed', { taskId: task.id, error: error.message });
      });
      audit(this.store, 'approval.chat_requested', { taskId: task.id, stepId: step.id, senderId: normalized.senderId });
      return `已受理批准：${task.id} / ${step.id}，任务将继续执行。`;
    }

    this.engine.reject(task.id, step.id, normalized.senderId, match[3] || '聊天拒绝');
    return `已拒绝：${task.id} / ${step.id}。`;
  }

  help() {
    return [
      'OpenCary 工作任务指令：',
      '1. 发送“巡检”：创建只读主机巡检任务。',
      '2. 直接描述工作需求：模型能力满足时自动生成计划并执行。',
      '3. 发送“任务”：查看最近任务。',
      '4. 发送“帮助”：显示本说明。',
      '管理员可发送“同意 <任务ID>”或“拒绝 <任务ID>”处理待审批步骤。',
      '邮件外发等高风险操作会进入审批，不会仅凭聊天消息自动执行。',
    ].join('\n');
  }

  createTask(template, input, normalized, title) {
    const task = this.engine.create({
      title,
      template,
      input: {
        ...input,
        replyEndpoint: normalized.replyEndpoint || '',
        replyChannel: normalized.channel,
        replyChatId: normalized.chatId,
        replySenderId: normalized.senderId,
      },
      source: normalized.channel,
      createdBy: normalized.senderId,
    });
    this.engine.enqueue(task.id);
    return task;
  }

  async handle(message) {
    const messageId = message.messageId || id('inmsg');
    if (this.isDuplicateMessageId(messageId) || this.store.list('messages').some((m) => m.messageId === messageId)) {
      return { duplicate: true, reply: null };
    }
    const normalized = {
      id: id('msg'),
      messageId,
      at: nowIso(),
      channel: message.channel,
      accountId: message.accountId || 'default',
      chatId: message.chatId || 'local',
      senderId: message.senderId || 'local-user',
      senderName: message.senderName || '',
      text: String(message.text || '').trim(),
      replyEndpoint: message.replyEndpoint || '',
      raw: message.raw || null,
    };
    this.rememberMessageId(messageId);
    this.store.insert('messages', normalized);
    audit(this.store, 'message.inbound', { channel: normalized.channel, chatId: normalized.chatId });

    const text = normalized.text;
    const lower = text.toLowerCase();
    let reply;

    const approvalReply = await this.handleApproval(normalized);
    if (approvalReply !== null) {
      this.store.update('messages', normalized.id, { outbound: approvalReply });
      return { duplicate: false, reply: approvalReply };
    }

    if (!text || lower.includes('帮助') || lower === 'help') {
      reply = this.help();
    } else if ((text.includes('巡检') || lower.includes('inspect')) && !isCompoundWorkRequest(text)) {
      const task = this.createTask(
        'system_inspection',
        {},
        normalized,
        `${normalized.channel} 发起的巡检任务`,
      );
      reply = `已创建巡检任务：${task.id}\n完成后会在当前会话通知结果。`;
    } else if (text.includes('任务') || lower.includes('task')) {
      const tasks = this.store.list('tasks').slice(-5).reverse();
      reply = tasks.length
        ? tasks.map((t) => `${t.id}  ${t.status}  ${t.title}`).join('\n')
        : '当前还没有任务，发送“巡检”或直接描述需求开始。';
    } else if (this.engine.gateway) {
      const modelBlock = this.engine.gateway.hardBlocker?.('L3');
      if (modelBlock) {
        reply = `${modelBlock.message}\n\n简单巡检、固定笔记和审批类任务仍可使用；请在控制台完成模型配置或更换模型后再创建 AI 工作任务。`;
      } else {
        const task = this.createTask(
          'agent_request',
          { request: text },
          normalized,
          text.slice(0, 60),
        );
        reply = `已创建工作任务：${task.id}\n正在生成计划并执行，关键节点会通知你。`;
      }
    } else {
      reply = '当前未配置满足 L3 工作任务门槛的模型，只能响应“巡检”“任务”“帮助”。请在 OpenCary 控制台配置支持工具调用和规划的模型。';
    }

    this.store.update('messages', normalized.id, { outbound: reply });
    return { duplicate: false, reply };
  }
}

export class ChannelManager {
  constructor(store, engine, config) {
    this.store = store;
    this.engine = engine;
    this.config = config;
    this.router = new ChannelRouter(store, engine, config);
    this.adapters = new Map();
    this.notifiedKeys = new Map();

    this.engine.events?.on('update', (task) => {
      this.notifyTask(task).catch((error) => {
        audit(this.store, 'channel.notify_failed', { taskId: task.id, error: error.message });
      });
    });
  }

  async notifyTask(task) {
    if (!task?.input?.replyEndpoint || !['completed', 'failed', 'waiting_approval', 'waiting_model'].includes(task.status)) return;
    const key = `${task.id}:${task.status}:${task.checkpoint}:${task.finishedAt || task.updatedAt}`;
    pruneDedupMap(this.notifiedKeys, NOTIFICATION_DEDUP_TTL_MS, NOTIFICATION_DEDUP_MAX);
    if (this.notifiedKeys.has(key) || task.lastNotificationKey === key) return;
    const content = formatTaskUpdate(task);
    if (!content) return;

    const channel = task.input.replyChannel || task.source;
    const adapter = this.adapters.get(channel);
    if (!adapter?.reply) return;

    await adapter.reply({
      replyEndpoint: task.input.replyEndpoint,
      senderId: task.input.replySenderId,
    }, content);
    this.notifiedKeys.delete(key);
    this.notifiedKeys.set(key, Date.now());
    this.store.update('tasks', task.id, { lastNotificationKey: key });
    audit(this.store, 'channel.notified', { taskId: task.id, channel, status: task.status });
  }

  async start() {
    const statuses = channelDoctor(this.config);
    for (const channel of statuses) {
      if (channel.enabled && channel.id === 'dingtalk' && !channel.ready) {
        throw new Error('钉钉已启用但 Client ID/Secret 不完整');
      }
      if (channel.enabled && channel.id === 'wechat') {
        throw new Error('微信 ClawBot 适配器尚未通过许可与稳定性验证，不能作为正式渠道启动');
      }
    }

    if (this.config.channels?.dingtalk?.enabled) {
      const adapter = new DingTalkStreamAdapter(this.config.channels.dingtalk, this.router);
      this.adapters.set('dingtalk', adapter);
      await adapter.start();
      const status = statuses.find((x) => x.id === 'dingtalk');
      if (status) status.connected = true;
    }

    const wecom = this.config.channels?.wecom;
    if (wecom?.enabled && wecom.corpId && wecom.agentId && wecom.secret) {
      this.adapters.set('wecom', new WeComApiClient(wecom));
    }

    return statuses;
  }

  stop() {
    for (const adapter of this.adapters.values()) adapter.stop?.();
    this.adapters.clear();
  }
}
