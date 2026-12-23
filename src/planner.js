import { listTools } from './tools.js';

function extractJson(text) {
  const raw = String(text || '').trim();
  try {
    return JSON.parse(raw);
  } catch {}
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return JSON.parse(fenced[1]);
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(raw.slice(start, end + 1));
  throw new Error('模型没有返回合法 JSON 计划');
}

function isEmptyParameter(value) {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

export function findMissingPlanActions(request, steps) {
  const text = String(request || '');
  const toolNames = new Set((steps || []).map((step) => step.tool));
  const wantsSavedDocument = /(写入|保存|生成|整理|形成|输出).{0,24}(笔记|文档|报告|markdown|md)|(?:笔记|文档|报告).{0,10}(写入|保存|生成)/i.test(text);
  const negatedSave = /(不要|不用|无需|不需要|别).{0,16}(写入|保存|生成|整理|记录).{0,16}(笔记|文档|报告)/.test(text);

  if (wantsSavedDocument && !negatedSave && !['notes.write', 'documents.generate'].some((name) => toolNames.has(name))) {
    return '用户明确要求保存笔记、文档或报告，但计划中缺少 notes.write 或 documents.generate 步骤';
  }
  return null;
}

export function validatePlan(plan, { maxSteps = 12, request = '' } = {}) {
  if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) {
    throw new Error('计划中没有可执行步骤');
  }
  if (plan.steps.length > maxSteps) throw new Error(`计划步骤超过上限 ${maxSteps}`);
  const tools = new Map(listTools().map((tool) => [tool.name, tool]));
  const steps = plan.steps.map((step, index) => {
    if (!step.tool || !tools.has(step.tool)) throw new Error(`第 ${index + 1} 步使用了未安装工具: ${step.tool}`);
    if (step.input && typeof step.input !== 'object' || Array.isArray(step.input)) {
      throw new Error(`第 ${index + 1} 步 input 必须是对象`);
    }
    const tool = tools.get(step.tool);
    const input = step.input || {};
    const required = tool.requiredInput || tool.inputSchema?.required || [];
    for (const key of required) {
      if (isEmptyParameter(input[key])) {
        throw new Error(`第 ${index + 1} 步 ${step.tool} 缺少必填参数 ${key}`);
      }
    }
    return {
      title: String(step.title || tool.description || step.tool).slice(0, 120),
      tool: step.tool,
      input,
    };
  });

  const missingAction = findMissingPlanActions(request, steps);
  if (missingAction) throw new Error(missingAction);
  return steps;
}

export async function planRequest(gateway, request, context = {}) {
  if (!gateway) throw new Error('未配置模型网关，无法生成工作计划');
  const catalog = listTools()
    .map((tool) => `- ${tool.name}: ${tool.description} 输入: ${JSON.stringify(tool.inputSchema || {})} 风险: ${tool.risk}`)
    .join('\n');

  const system = [
    '你是 OpenCary 的工作任务规划器。把用户请求拆成可由已安装工具执行的步骤。',
    '只能选择工具目录中的工具，不得编造工具名、URL、密钥或执行结果。',
    '高风险操作由系统强制审批，不要试图在参数中绕过审批。',
    '如果信息不足且无法通过只读工具补齐，生成一个说明缺口的笔记步骤或直接在 summary 中说明。',
    '只返回 JSON，格式为：{"summary":"简短计划说明","steps":[{"title":"步骤名","tool":"工具名","input":{}}]}。',
    'input 必须包含工具要求的全部必填参数；禁止为需要正文、URL、收件人或表达式的工具生成空对象。',
    '例如记录笔记时，必须把要保存的正文放入 content 字段，不能只生成 notes.write 调用。',
    '必须覆盖用户请求中的每个动作；先巡检/搜索/读取、再保存笔记或报告时，要生成多个按顺序执行的步骤。',
    '如果笔记需要使用巡检、搜索或文件读取的真实结果，可将 notes.write 的 includePreviousResults 设为 true，或使用 $(工具名.字段名)、{{previous.result.字段名}}、{{steps.s1.result.字段名}} 引用前置步骤结果；不能编造尚未执行得到的数据。',
    `最多 ${context.maxSteps || 12} 步。`,
    '',
    '工具目录：',
    catalog,
  ].join('\n');

  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: String(request).slice(0, 20000) },
  ];
  const maxSteps = context.maxSteps || 12;
  let lastError;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await gateway.chat({
      level: 'L3',
      temperature: 0.1,
      json: true,
      messages,
    });

    try {
      const parsed = extractJson(result.content);
      const steps = validatePlan(parsed, { maxSteps, request });
      return { summary: parsed.summary || '', steps, model: result.model, provider: result.provider };
    } catch (error) {
      lastError = error;
      messages.push({ role: 'assistant', content: result.content.slice(0, 12000) });
      messages.push({
        role: 'user',
        content: `上一版计划未通过校验：${error.message}。请修正全部参数问题，并严格只返回合法 JSON。`,
      });
    }
  }

  throw lastError || new Error('计划生成失败');
}

export function createPlannerTool() {
  return {
    'agent.plan': {
      name: 'agent.plan',
      description: '根据用户自然语言请求生成可执行工具步骤。',
      risk: 'low',
      requiresApproval: false,
      internal: true,
      async run(input, context) {
        return planRequest(context.gateway, input.request, {
          maxSteps: context.config?.agent?.maxPlannedSteps || 12,
        });
      },
    },
  };
}
