import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createFileTools } from './capabilities/files.js';
import { createWebTools } from './capabilities/web.js';
import { createBrowserTools } from './capabilities/browser.js';
import { createDocumentTools } from './capabilities/documents.js';

function diskUsage(target) {
  try {
    const stat = fs.statfsSync(target);
    const total = Number(stat.blocks) * Number(stat.bsize);
    const free = Number(stat.bavail) * Number(stat.bsize);
    return { totalBytes: total, freeBytes: free, usedPercent: total ? Number((((total - free) / total) * 100).toFixed(1)) : null };
  } catch {
    return null;
  }
}

export const TOOL_DEFINITIONS = {
  'system.inspect': {
    name: 'system.inspect',
    description: '只读检查 CPU、内存、磁盘、运行时间和负载。',
    risk: 'low',
    requiresApproval: false,
    async run() {
      const totalMem = os.totalmem();
      const freeMem = os.freemem();
      return {
        status: 'ok',
        hostname: os.hostname(),
        host: os.hostname(),
        nodeVersion: process.version,
        platform: `${os.type()} ${os.release()}`,
        arch: os.arch(),
        cpus: os.cpus().length,
        loadAverage: os.loadavg(),
        memory: {
          totalBytes: totalMem,
          freeBytes: freeMem,
          usedPercent: Number((((totalMem - freeMem) / totalMem) * 100).toFixed(1)),
        },
        disk: diskUsage(process.cwd()),
        uptimeSeconds: Math.round(os.uptime()),
        inspectedAt: new Date().toISOString(),
      };
    },
  },

  'notes.write': {
    name: 'notes.write',
    description: '把 Markdown 或文本笔记写入当前任务产物目录。',
    risk: 'low',
    requiresApproval: false,
    inputSchema: {
      name: '可选文件名，例如 meeting-notes.md',
      content: '必填，笔记正文；必须包含用户要求记录的完整内容，不能是空字符串',
      includePreviousResults: '可选布尔值；为 true 时把上一步工具真实结果附加到笔记，适合巡检、搜索和抓取后的摘要任务',
    },
    requiredInput: ['content'],
    async run(input, context) {
      let content = String(input.content || '').trim();
      if (!content) throw new Error('notes.write 缺少非空 content 参数');

      const requestText = String(context.task?.input?.request || '');
      const priorSteps = Array.isArray(context.task?.steps)
        ? context.task.steps.filter((step) => step.status === 'completed'
          && step.tool !== 'agent.plan'
          && step.result !== null
          && step.result !== undefined)
        : [];
      const previous = priorSteps.at(-1);
      const autoAppend = input.includePreviousResults === true
        || (input.includePreviousResults !== false
          && previous
          && /(巡检|检查|搜索|查询|抓取|读取|解析|结果|摘要|总结|分析|报告)/.test(requestText));

      if (autoAppend && previous) {
        const raw = typeof previous.result === 'string'
          ? previous.result
          : JSON.stringify(previous.result, null, 2);
        content += `\n\n## 上一步工具结果（${previous.tool}）\n\n\`\`\`json\n${raw.slice(0, 12000)}\n\`\`\`\n`;
      }

      const targetDir = path.resolve(context.taskArtifactsDir || context.artifactsDir);
      fs.mkdirSync(targetDir, { recursive: true });
      const name = path.basename(String(input.name || `note-${Date.now()}.md`))
        .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_');
      const file = path.resolve(targetDir, name.endsWith('.md') ? name : `${name}.md`);
      if (!file.startsWith(`${targetDir}${path.sep}`)) throw new Error('非法文件路径');

      fs.writeFileSync(file, content, 'utf8');
      return { file, bytes: Buffer.byteLength(content) };
    },
  },

  'email.send': {
    name: 'email.send',
    description: '通过已配置 SMTP 发送邮件；属于外部副作用，必须人工确认。',
    risk: 'high',
    requiresApproval: true,
    async run(input, context) {
      if (!input.to || !input.subject) throw new Error('收件人和主题不能为空');
      const result = await context.sendEmail({
        to: input.to,
        subject: input.subject,
        text: input.text || '',
      });
      return result;
    },
  },

  'task.wait': {
    name: 'task.wait',
    description: '测试用可恢复等待步骤。',
    risk: 'low',
    requiresApproval: false,
    async run(input) {
      return { waitedMs: Number(input.ms || 0), at: new Date().toISOString() };
    },
  },
};

Object.assign(
  TOOL_DEFINITIONS,
  createFileTools(),
  createWebTools(),
  createBrowserTools(),
  createDocumentTools(),
);

export function listTools() {
  return Object.values(TOOL_DEFINITIONS)
    .filter((tool) => !tool.internal)
    .map(({ run, ...rest }) => rest);
}
