import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export function id(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function dataDir() {
  return ensureDir(process.env.OPENCARY_DATA_DIR || path.join(os.homedir(), '.opencary'));
}

export function paths() {
  const root = dataDir();
  return {
    root,
    config: path.join(root, 'config.json'),
    db: path.join(root, 'db.json'),
    artifacts: ensureDir(path.join(root, 'artifacts')),
    logs: ensureDir(path.join(root, 'logs')),
  };
}

export const DEFAULT_CONFIG = {
  server: {
    host: process.env.OPENCARY_HOST || '127.0.0.1',
    port: Number(process.env.OPENCARY_PORT || 8787),
  },
  task: {
    maxSteps: 50,
    approvalTtlMinutes: 30,
    autoResumeAfterModelRecovery: false,
  },
  cron: {
    timezone: 'Asia/Shanghai',
    tickSeconds: 30,
    lockMinutes: 10,
  },
  retention: {
    enabled: process.env.OPENCARY_RETENTION_ENABLED !== 'false',
    runOnStart: true,
    intervalHours: 24,
    messagesDays: 30,
    messagesMax: 10000,
    cronRunsDays: 90,
    cronRunsMax: 5000,
    auditDays: 180,
    auditMax: 20000,
    outboxDays: 90,
    outboxMax: 5000,
    tasksDays: 90,
    tasksMax: 1000,
    orphanArtifactsDays: 30,
    approvalsDays: 90,
    logsDays: 14,
    browserTempDays: 1,
    backupsDays: 30,
    backupCount: 7,
    deleteTaskArtifacts: true,
  },
  models: {
    requiredLevelForWork: 'L3',
    defaultModelId: '',
    providers: [],
  },
  channels: {
    dingtalk: {
      enabled: false,
      mode: 'stream',
      clientId: '',
      clientSecret: '',
      robotCode: '',
      approvalChatEnabled: false,
      approverStaffIds: [],
    },
    wechat: {
      enabled: false,
      mode: 'clawbot-experimental',
      accountRef: '',
      allowDirectChat: true,
      requireMentionInGroup: true,
    },
    wecom: {
      enabled: false,
      corpId: '',
      agentId: '',
      secret: '',
      token: '',
      encodingAesKey: '',
      approvalChatEnabled: false,
      approverUserIds: [],
    },
  },
  email: {
    enabled: false,
    mode: 'dry-run',
    host: '',
    port: 465,
    secure: true,
    user: '',
    passEnv: 'OPENCARY_SMTP_PASS',
    from: '',
  },
  search: {
    provider: process.env.OPENCARY_SEARCH_PROVIDER || 'tavily',
    apiKey: process.env.TAVILY_API_KEY || '',
    baseUrl: process.env.OPENCARY_SEARCH_BASE_URL || 'https://api.tavily.com',
    maxResults: 5,
  },
  browser: {
    enabled: true,
    provider: process.env.OPENCARY_BROWSER_PROVIDER || 'auto',
    cdpUrl: process.env.OPENCARY_CDP_URL || '',
    wsUrl: process.env.OPENCARY_BROWSER_WS_URL || process.env.OPENCARY_BROWSER_WS_ENDPOINT || '',
    executablePath: process.env.OPENCARY_CHROMIUM_PATH || '',
    headless: true,
    timeoutMs: 30000,
  },
  agent: {
    maxPlannedSteps: 12,
    allowWebFetch: true,
    allowLocalFiles: true,
  },
  bridge: {
    enabled: false,
    tokenEnv: 'OPENCARY_BRIDGE_TOKEN',
  },
  auth: {
    enabled: process.env.OPENCARY_AUTH_ENABLED === 'true',
    tokenEnv: 'OPENCARY_ADMIN_TOKEN',
  },
};

function deepMerge(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return override ?? base;
  const out = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object') {
      out[key] = deepMerge(base[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export function loadConfig() {
  const p = paths();
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(p.config, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let config = deepMerge(DEFAULT_CONFIG, raw);

  if (process.env.OPENCARY_CDP_URL) config.browser.cdpUrl = process.env.OPENCARY_CDP_URL;
  if (process.env.OPENCARY_BROWSER_WS_URL || process.env.OPENCARY_BROWSER_WS_ENDPOINT) {
    config.browser.wsUrl = process.env.OPENCARY_BROWSER_WS_URL || process.env.OPENCARY_BROWSER_WS_ENDPOINT;
  }
  if (process.env.OPENCARY_CHROMIUM_PATH) config.browser.executablePath = process.env.OPENCARY_CHROMIUM_PATH;
  if (process.env.OPENCARY_RETENTION_ENABLED === 'false') config.retention.enabled = false;

  if (process.env.OPENCARY_API_KEY) {
    const baseUrl = process.env.OPENCARY_BASE_URL || 'https://api.openai.com/v1';
    const model = process.env.OPENCARY_MODEL || 'gpt-4o-mini';
    const exists = config.models.providers.some((x) => x.baseUrl === baseUrl);
    if (!exists) {
      config.models.providers.push({
        id: 'env-default',
        name: 'Environment provider',
        type: 'openai-compatible',
        baseUrl,
        apiKeys: [process.env.OPENCARY_API_KEY],
        models: [{ id: model, capabilities: ['chat', 'toolCalling', 'planning'] }],
      });
    }
  }
  return config;
}

export function saveConfig(patch) {
  const p = paths();
  const current = loadConfig();
  const next = deepMerge(current, patch);
  const tmp = `${p.config}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, p.config);
  return next;
}

export function createStore() {
  const p = paths();
  const SCHEMA_VERSION = 1;
  let db = {
    schemaVersion: SCHEMA_VERSION,
    tasks: [],
    cronJobs: [],
    cronRuns: [],
    messages: [],
    audit: [],
    outbox: [],
    approvals: [],
  };
  try {
    db = { ...db, ...JSON.parse(fs.readFileSync(p.db, 'utf8')) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  if (!Number.isInteger(db.schemaVersion) || db.schemaVersion < SCHEMA_VERSION) {
    // v1 为首个稳定 JSON 结构；后续迁移在此按版本顺序执行。
    db.schemaVersion = SCHEMA_VERSION;
    for (const coll of ['tasks', 'cronJobs', 'cronRuns', 'messages', 'audit', 'outbox', 'approvals']) {
      if (!Array.isArray(db[coll])) db[coll] = [];
    }
  }

  function persist() {
    const tmp = `${p.db}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, p.db);
  }

  return {
    raw: db,
    list(coll) {
      return [...(db[coll] || [])];
    },
    get(coll, docId) {
      return (db[coll] || []).find((x) => x.id === docId) || null;
    },
    insert(coll, doc) {
      if (!db[coll]) db[coll] = [];
      db[coll].push(doc);
      persist();
      return doc;
    },
    update(coll, docId, patch) {
      const doc = this.get(coll, docId);
      if (!doc) return null;
      Object.assign(doc, patch, { updatedAt: nowIso() });
      persist();
      return doc;
    },
    replace(coll, docId, next) {
      const idx = (db[coll] || []).findIndex((x) => x.id === docId);
      if (idx < 0) return null;
      db[coll][idx] = { ...next, updatedAt: nowIso() };
      persist();
      return db[coll][idx];
    },
    remove(coll, docId) {
      const before = db[coll]?.length || 0;
      db[coll] = (db[coll] || []).filter((x) => x.id !== docId);
      persist();
      return db[coll].length < before;
    },
    deleteMany(coll, predicate) {
      const before = db[coll]?.length || 0;
      if (!before) return 0;
      db[coll] = db[coll].filter((doc) => !predicate(doc));
      const removed = before - db[coll].length;
      if (removed) persist();
      return removed;
    },
    save() {
      persist();
    },
  };
}

export function audit(store, action, details = {}, actor = 'system') {
  const entry = {
    id: id('aud'),
    at: nowIso(),
    actor,
    action,
    details,
  };
  store.insert('audit', entry);
  return entry;
}

export function redactEndpointUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(String(value));
    if (url.username || url.password) {
      url.username = 'redacted';
      url.password = 'redacted';
    }
    for (const key of [...url.searchParams.keys()]) {
      if (/token|key|secret|password|auth|signature/i.test(key)) url.searchParams.set(key, 'redacted');
    }
    return url.toString();
  } catch {
    return '';
  }
}

export function publicConfig(config) {
  const redactKey = (key) => (key ? `••••${String(key).slice(-4)}` : '');
  return {
    ...config,
    models: {
      ...config.models,
      providers: config.models.providers.map((p) => ({
        ...p,
        apiKeys: (p.apiKeys || []).map(redactKey),
        hasKey: (p.apiKeys || []).length > 0,
        keyCount: (p.apiKeys || []).length,
      })),
    },
    channels: {
      ...config.channels,
      dingtalk: { ...(config.channels?.dingtalk || {}), clientSecret: config.channels?.dingtalk?.clientSecret ? '••••••••' : '' },
      wecom: {
        ...(config.channels?.wecom || {}),
        secret: config.channels?.wecom?.secret ? '••••••••' : '',
        encodingAesKey: config.channels?.wecom?.encodingAesKey ? '••••••••' : '',
      },
    },
    email: { ...(config.email || {}), passEnv: config.email?.passEnv, hasPass: Boolean(process.env[config.email?.passEnv || 'OPENCARY_SMTP_PASS']) },
    search: { ...(config.search || {}), apiKey: config.search?.apiKey ? '••••••••' : '', hasApiKey: Boolean(config.search?.apiKey || process.env.TAVILY_API_KEY) },
    browser: {
      ...config.browser,
      cdpUrl: redactEndpointUrl(config.browser?.cdpUrl),
      wsUrl: redactEndpointUrl(config.browser?.wsUrl),
      hasCdpUrl: Boolean(config.browser?.cdpUrl),
      hasWsUrl: Boolean(config.browser?.wsUrl),
    },
  };
}

export function mergeSecrets(current, incoming) {
  const replaceIfMasked = (nextVal, oldVal) => {
    if (typeof nextVal === 'string' && nextVal.includes('••••')) return oldVal || '';
    return nextVal ?? oldVal ?? '';
  };
  const out = structuredClone(incoming);
  out.channels ??= {};
  for (const name of ['dingtalk', 'wecom']) {
    if (out.channels[name]) {
      for (const key of ['clientSecret', 'secret', 'encodingAesKey']) {
        if (key in out.channels[name]) {
          out.channels[name][key] = replaceIfMasked(out.channels[name][key], current.channels?.[name]?.[key]);
        }
      }
    }
  }
  if (out.search && 'apiKey' in out.search) {
    out.search.apiKey = replaceIfMasked(out.search.apiKey, current.search?.apiKey);
  }
  if (out.browser) {
    for (const key of ['cdpUrl', 'wsUrl']) {
      if (key in out.browser) {
        out.browser[key] = String(out.browser[key] || '').includes('redacted') || String(out.browser[key] || '').includes('••••')
          ? (current.browser?.[key] || '')
          : (out.browser[key] ?? current.browser?.[key] ?? '');
      }
    }
  }
  if (Array.isArray(out.models?.providers)) {
    out.models.providers = out.models.providers.map((provider, i) => {
      const old = current.models?.providers?.[i];
      const keys = (provider.apiKeys || []).map((k) => (String(k).includes('••••') ? old?.apiKeys?.find((ok) => String(ok).slice(-4) === String(k).slice(-4)) || '' : k)).filter(Boolean);
      return { ...provider, apiKeys: keys };
    });
  }
  return out;
}
