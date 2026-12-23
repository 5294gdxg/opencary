import { nowIso } from './core.js';

export const LEVELS = {
  L1: { rank: 1, name: '普通对话', required: ['chat'] },
  L2: { rank: 2, name: '文档与笔记', required: ['chat', 'longContext'] },
  L3: { rank: 3, name: '工作任务', required: ['chat', 'toolCalling', 'planning'] },
  L4: { rank: 4, name: '长时自主任务', required: ['chat', 'toolCalling', 'planning', 'longContext'] },
};

const KNOWN = [
  { match: /(gpt-4o|gpt-4\.1|o[13]|claude-3|claude-4|gemini-1\.5|gemini-2|deepseek-(v3|chat)|glm-4(\.5|\.6)?|qwen-(max|plus|3)|moonshot-v1|kimi-k2)/i, caps: ['chat', 'toolCalling', 'planning', 'longContext'] },
  { match: /(flash|mini|turbo|glm-4-flash|glm-4\.5-flash|qwen-turbo|qwen-flash|deepseek-chat)/i, caps: ['chat', 'toolCalling', 'planning'] },
];

export function inferCapabilities(model, explicit = []) {
  if (Array.isArray(explicit) && explicit.length) return explicit;
  const hit = KNOWN.find((x) => x.match.test(String(model)));
  return hit ? hit.caps : ['chat'];
}

export function evaluateModel(model, capabilities = [], level = 'L3') {
  const need = LEVELS[level]?.required || LEVELS.L3.required;
  const missing = need.filter((x) => !capabilities.includes(x));
  return {
    model,
    level,
    ok: missing.length === 0,
    missing,
    capabilities,
  };
}

export function classifyProviderFailure(status = 0, rawMessage = '') {
  const text = String(rawMessage || '');
  const lower = text.toLowerCase();

  if (status === 401 || /invalid[_ -]?api[_ -]?key|unauthorized|authentication|api key.*(invalid|expired)|密钥|鉴权|认证失败/.test(lower)) {
    return { category: 'invalid_key', userMessage: '模型 Key 无效、过期或鉴权失败，请更换 Key 后重试。' };
  }
  if (status === 402 || /insufficient[_ -]?quota|quota exceeded|out of credit|balance|arrears|billing|payment|余额不足|欠费|额度不足|套餐额度|账户余额/.test(lower)) {
    return { category: 'quota_exhausted', userMessage: '模型余额、套餐额度或免费额度不足，请充值、更换 Key 或切换模型后重试。' };
  }
  if (status === 403) {
    if (/quota|balance|arrears|billing|payment|余额|欠费|额度/.test(lower)) {
      return { category: 'quota_exhausted', userMessage: '模型账户余额、额度或权限受限，请检查充值、套餐或模型开通状态。' };
    }
    return { category: 'forbidden', userMessage: '模型供应商拒绝访问，请检查 Key 权限、模型开通状态或账号限制。' };
  }
  if (status === 429 || /rate limit|too many requests|限流|频率限制|请求过多|并发/.test(lower)) {
    return { category: 'rate_limited', retryable: true, userMessage: '模型请求触发限流或并发上限，系统已尝试故障转移；请稍后重试、降低并发或增加备用 Key/模型。' };
  }
  if (status === 408 || status === 504 || /timeout|timed out|超时/.test(lower)) {
    return { category: 'timeout', retryable: true, userMessage: '模型服务响应超时，系统已尝试故障转移；请稍后重试或更换更快的模型。' };
  }
  if (status >= 500 || /bad gateway|service unavailable|internal server error|服务暂时不可用|服务器异常/.test(lower)) {
    return { category: 'provider_error', retryable: true, userMessage: '模型供应商服务暂时异常，系统已尝试故障转移；请稍后重试。' };
  }
  if (status === 404 || /model not found|does not exist|unknown model|模型不存在|模型未开通/.test(lower)) {
    return { category: 'model_not_found', userMessage: '模型 ID 不存在、已下线或当前 Key 未开通该模型，请重新选择模型。' };
  }
  if (/context length|maximum context|too many tokens|上下文长度|token 上限/.test(lower)) {
    return { category: 'context_length', userMessage: '任务上下文超过模型窗口，请缩短输入、清理历史步骤或更换长上下文模型。' };
  }
  if (/content filter|safety|sensitive|内容安全|敏感/.test(lower)) {
    return { category: 'content_filtered', userMessage: '请求被供应商内容安全策略拦截，请调整任务内容后重试。' };
  }
  if (status === 400 || /bad request|invalid parameter|invalid request|参数错误|请求格式/.test(lower)) {
    return { category: 'bad_request', userMessage: '模型拒绝了请求参数或消息格式，请调整任务输入、工具定义或参数后重试。' };
  }
  if (status === 0 || /fetch failed|network|econnrefused|enotfound|dns|网络|无法连接/.test(lower)) {
    return { category: 'network_error', retryable: true, userMessage: '无法连接模型服务，请检查 Base URL、服务器网络、DNS、代理或防火墙。' };
  }
  return { category: 'request_failed', userMessage: '模型请求失败，请检查 Base URL、模型 ID、Key 权限、网络和供应商返回信息。' };
}

export const MODEL_ERROR_CATALOG = [
  { category: 'not_configured', http: 400, retryable: false, en: 'No provider/model configured.', zh: '未配置供应商或模型。', actionEn: 'Open the model setup wizard and save a provider, model ID, and key.', actionZh: '打开安装向导，保存供应商、模型 ID 和 Key。' },
  { category: 'no_api_key', http: 400, retryable: false, en: 'No API key configured.', zh: '未配置 API Key。', actionEn: 'Add at least one valid API key.', actionZh: '添加至少一把有效 API Key。' },
  { category: 'capability', http: 422, retryable: false, en: 'Model does not meet the L3 work-task gate.', zh: '模型不满足 L3 工作任务门槛。', actionEn: 'Choose a model with tool calling and planning, or explicitly declare verified capabilities.', actionZh: '选择支持工具调用和规划的模型，或在供应商确认后显式声明能力。' },
  { category: 'invalid_key', http: 401, retryable: false, en: 'Invalid, expired, or unauthorized API key.', zh: 'Key 无效、过期或鉴权失败。', actionEn: 'Replace the key and verify account/API access.', actionZh: '更换 Key，并确认账号和 API 访问权限。' },
  { category: 'quota_exhausted', http: 402, retryable: false, en: 'Balance, quota, free allowance, or package limit exhausted.', zh: '余额、套餐、免费额度或用量上限不足。', actionEn: 'Top up, replace the key/account, or switch to another model/provider.', actionZh: '充值、更换 Key/账号，或切换其他模型和供应商。' },
  { category: 'forbidden', http: 403, retryable: false, en: 'Access forbidden by provider policy, model activation, or IP allowlist.', zh: '供应商拒绝访问，可能是权限、模型开通、实名或 IP 白名单限制。', actionEn: 'Check model activation, account status, permissions, and IP allowlist.', actionZh: '检查模型开通、账号状态、权限和 IP 白名单。' },
  { category: 'rate_limited', http: 429, retryable: true, en: 'Rate limit, concurrency limit, or temporary throttling.', zh: '触发 QPS、并发或频率限制。', actionEn: 'Wait and retry, reduce concurrency, or add backup keys/models.', actionZh: '等待后重试、降低并发，或增加备用 Key/模型。' },
  { category: 'timeout', http: 408, retryable: true, en: 'Model request timed out.', zh: '模型响应超时。', actionEn: 'Retry, switch to a faster model, or check network latency.', actionZh: '重试、切换更快模型或检查网络延迟。' },
  { category: 'provider_error', http: 500, retryable: true, en: 'Provider server error or temporary outage.', zh: '供应商服务异常或临时故障。', actionEn: 'Fail over to another model/key and retry later.', actionZh: '故障转移到其他模型/Key，稍后重试。' },
  { category: 'model_not_found', http: 404, retryable: false, en: 'Model ID does not exist, is deprecated, or is not activated.', zh: '模型 ID 不存在、已下线或未开通。', actionEn: 'Select a valid model ID and activate it in the provider console.', actionZh: '选择有效模型 ID，并在供应商控制台开通。' },
  { category: 'context_length', http: 400, retryable: false, en: 'Input exceeds model context window.', zh: '输入超过模型上下文窗口。', actionEn: 'Shorten history/artifacts or use a long-context model.', actionZh: '缩短历史和附件内容，或更换长上下文模型。' },
  { category: 'content_filtered', http: 400, retryable: false, en: 'Blocked by provider content safety policy.', zh: '被供应商内容安全策略拦截。', actionEn: 'Modify the request content and retry.', actionZh: '调整请求内容后重试。' },
  { category: 'network_error', http: 0, retryable: true, en: 'Cannot reach the provider endpoint.', zh: '无法连接模型端点。', actionEn: 'Check base URL, DNS, network, firewall, proxy, and outbound access.', actionZh: '检查 Base URL、DNS、网络、防火墙、代理和出站访问。' },
  { category: 'bad_request', http: 400, retryable: false, en: 'Invalid request parameters or message format.', zh: '请求参数或消息格式错误。', actionEn: 'Inspect the provider error and correct tool schema/parameters.', actionZh: '查看供应商原始错误，修正工具定义或参数。' },
];

export function providerErrorCopy(category) {
  const item = MODEL_ERROR_CATALOG.find((entry) => entry.category === category);
  if (!item) return '模型请求失败，请检查模型配置、Key、网络和供应商返回信息。';
  return `${item.zh} ${item.actionZh}`;
}

export class ModelPoolExhaustedError extends Error {
  constructor(message, { retryAfterMs, failures = [], category = 'pool_exhausted', userMessage = '' } = {}) {
    super(message);
    this.code = 'MODEL_POOL_EXHAUSTED';
    this.category = category;
    this.userMessage = userMessage || message;
    this.retryAfterMs = retryAfterMs || 30000;
    this.failures = failures;
  }
}

export class ModelGateway {
  constructor(config, { fetchImpl = globalThis.fetch, now = Date.now } = {}) {
    this.config = config;
    this.fetch = fetchImpl;
    this.now = now;
    this.state = new Map();
  }

  targets(level = 'L3') {
    const out = [];
    for (const provider of this.config.providers || []) {
      for (const model of provider.models || []) {
        const modelId = typeof model === 'string' ? model : model.id;
        const caps = inferCapabilities(modelId, typeof model === 'object' ? model.capabilities : []);
        const evaluation = evaluateModel(modelId, caps, level);
        if (!evaluation.ok) continue;
        for (const apiKey of provider.apiKeys || []) {
          if (apiKey) out.push({ provider, modelId, caps, apiKey, evaluation });
        }
      }
    }
    const preferred = this.config.defaultModelId;
    if (preferred) {
      out.sort((a, b) => Number(b.modelId === preferred) - Number(a.modelId === preferred));
    }
    return out;
  }

  preflight(level = 'L3') {
    const required = LEVELS[level]?.required || LEVELS.L3.required;
    const providers = [];
    const allModels = [];
    let keyCount = 0;

    for (const provider of this.config.providers || []) {
      const providerInfo = { id: provider.id, name: provider.name, models: [] };
      for (const model of provider.models || []) {
        const modelId = typeof model === 'string' ? model : model.id;
        const caps = inferCapabilities(modelId, typeof model === 'object' ? model.capabilities : []);
        const evaluation = evaluateModel(modelId, caps, level);
        const keys = (provider.apiKeys || []).filter(Boolean);
        keyCount += keys.length;
        const item = {
          provider: provider.id,
          model: modelId,
          capabilities: caps,
          ok: evaluation.ok,
          missing: evaluation.missing,
          keyCount: keys.length,
        };
        allModels.push(item);
        providerInfo.models.push(item);
      }
      providers.push(providerInfo);
    }

    const capable = this.targets(level);
    const available = capable.filter((target) => this.available(target));
    const blockers = [];

    if (!(this.config.providers || []).length || allModels.length === 0) {
      blockers.push({ code: 'NO_MODEL', category: 'not_configured', message: '尚未配置模型供应商或模型。' });
    } else if (keyCount === 0) {
      blockers.push({ code: 'NO_API_KEY', category: 'invalid_key', message: '模型已配置，但没有可用 API Key。' });
    }

    const incapable = allModels.filter((model) => !model.ok && model.keyCount > 0);
    if (capable.length === 0 && incapable.length) {
      const missing = [...new Set(incapable.flatMap((model) => model.missing))];
      blockers.push({
        code: 'CAPABILITY_MISSING',
        category: 'capability',
        message: `当前模型不满足${LEVELS[level]?.name || level}门槛，缺少能力：${missing.join('、')}。请选择支持工具调用和规划的模型。`,
        missing,
        models: incapable.map((model) => model.model),
      });
    }

    if (capable.length > 0 && available.length === 0) {
      for (const target of capable.slice(0, 5)) {
        const state = this.keyState(target.apiKey);
        const category = state.category || classifyProviderFailure(0, state.lastError).category;
        blockers.push({
          code: 'MODEL_TEMPORARILY_UNAVAILABLE',
          category,
          retryable: MODEL_ERROR_CATALOG.find((item) => item.category === category)?.retryable ?? true,
          model: target.modelId,
          provider: target.provider.id,
          message: `${target.modelId}：${providerErrorCopy(category)}`,
          providerError: state.lastError || '',
          retryAfterMs: Math.max(0, Math.max(state.cooldownUntil, state.rateLimitUntil) - this.now()),
        });
      }
    }

    return {
      ok: available.length > 0,
      level,
      levelName: LEVELS[level]?.name || level,
      required,
      defaultModelId: this.config.defaultModelId || '',
      keyCount,
      capableCount: capable.length,
      availableCount: available.length,
      selected: available[0] ? { provider: available[0].provider.id, model: available[0].modelId } : null,
      providers,
      blockers,
    };
  }

  keyState(key) {
    if (!this.state.has(key)) {
      this.state.set(key, { failures: 0, cooldownUntil: 0, rateLimitUntil: 0, lastError: '', category: '' });
    }
    return this.state.get(key);
  }

  available(target) {
    const s = this.keyState(target.apiKey);
    return this.now() >= Math.max(s.cooldownUntil, s.rateLimitUntil);
  }

  reportSuccess(target) {
    const s = this.keyState(target.apiKey);
    s.failures = 0;
    s.cooldownUntil = 0;
    s.rateLimitUntil = 0;
    s.lastError = '';
  }

  reportFailure(target, status, message, retryAfterMs) {
    const s = this.keyState(target.apiKey);
    const classified = classifyProviderFailure(status, message);
    s.failures += 1;
    s.lastError = message;
    s.category = classified.category;
    const base = Math.min(60000, 1000 * 2 ** Math.min(s.failures, 5));
    if (status === 429) {
      s.rateLimitUntil = this.now() + (retryAfterMs || base);
    } else if (status >= 500 || status === 408 || status === 429) {
      s.cooldownUntil = this.now() + base;
    } else if ([401, 402, 403].includes(status) || ['invalid_key', 'quota_exhausted', 'forbidden'].includes(classified.category)) {
      s.cooldownUntil = this.now() + 24 * 3600 * 1000;
    }
    return classified;
  }

  async chat({ messages, tools, level = 'L3', temperature = 0.2, json = false }) {
    const targets = this.targets(level);
    if (!targets.length) {
      throw new ModelPoolExhaustedError('没有满足当前任务能力门槛的模型或可用 Key', { retryAfterMs: 0 });
    }
    const failures = [];
    let retryAfterMs = 0;

    for (const target of targets) {
      if (!this.available(target)) continue;
      if (target.provider.type === 'mock') {
        this.reportSuccess(target);
        return {
          content: 'MOCK_OK',
          toolCalls: [],
          model: target.modelId,
          provider: target.provider.id,
          mocked: true,
        };
      }

      const url = `${String(target.provider.baseUrl).replace(/\/$/, '')}/chat/completions`;
      const body = {
        model: target.modelId,
        messages,
        temperature,
        ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Number(process.env.OPENCARY_MODEL_TIMEOUT_MS || 60000));
      let res;
      let text = '';
      try {
        res = await this.fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${target.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        text = await res.text();
        if (!res.ok) {
          const retryAfter = Number(res.headers.get('retry-after'));
          const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined;
          const classified = this.reportFailure(target, res.status, text.slice(0, 500), waitMs);
          retryAfterMs = Math.max(retryAfterMs, waitMs || 30000);
          failures.push({
            model: target.modelId,
            status: res.status,
            category: classified.category,
            error: text.slice(0, 300),
            userMessage: classified.userMessage,
          });
          if (res.status >= 500 || res.status === 429 || res.status === 408 || [401, 402, 403].includes(res.status)) continue;
          const err = new Error(classified.userMessage);
          err.status = res.status;
          err.category = classified.category;
          err.providerError = text.slice(0, 500);
          throw err;
        }
        const data = JSON.parse(text);
        this.reportSuccess(target);
        const choice = data.choices?.[0]?.message || {};
        return {
          content: choice.content || '',
          toolCalls: choice.tool_calls || [],
          raw: data,
          model: data.model || target.modelId,
          provider: target.provider.id,
        };
      } catch (error) {
        if (error.status && error.status < 500 && ![401, 402, 403, 408, 429].includes(error.status)) throw error;
        const classified = classifyProviderFailure(error.name === 'AbortError' ? 408 : 0, error.message);
        this.reportFailure(target, error.status || 0, error.message);
        failures.push({
          model: target.modelId,
          status: error.status || 0,
          category: classified.category,
          error: error.message,
          userMessage: classified.userMessage,
        });
      } finally {
        clearTimeout(timer);
      }
    }

    const primary = [...failures].reverse().find((item) => item.userMessage) || {};
    throw new ModelPoolExhaustedError(
      primary.userMessage || '所有模型 Key 暂时不可用，任务已保存检查点',
      {
        retryAfterMs,
        failures,
        category: primary.category || 'pool_exhausted',
        userMessage: primary.userMessage || '所有模型 Key 暂时不可用，任务已保存检查点；额度或 Key 恢复后可续跑。',
      },
    );
  }

  hardBlocker(level = 'L3') {
    const result = this.preflight(level);
    if (result.ok) return null;
    return result.blockers[0] || {
      code: 'MODEL_UNAVAILABLE',
      category: 'request_failed',
      message: '当前没有可用于工作任务的模型，请检查模型配置或稍后重试。',
    };
  }

  status() {
    return this.targets('L1').map((t) => {
      const s = this.keyState(t.apiKey);
      return {
        provider: t.provider.id,
        model: t.modelId,
        capabilities: t.caps,
        available: this.available(t),
        failures: s.failures,
        cooldownUntil: s.cooldownUntil ? new Date(s.cooldownUntil).toISOString() : null,
        rateLimitUntil: s.rateLimitUntil ? new Date(s.rateLimitUntil).toISOString() : null,
        category: s.category || '',
        lastError: s.lastError,
      };
    });
  }
}
