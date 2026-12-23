import fs from 'node:fs';
import path from 'node:path';

function resolveInside(root, relativePath) {
  const base = path.resolve(root);
  const target = path.resolve(base, String(relativePath || ''));
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) {
    throw new Error('文件路径越界，只允许访问 OpenCary 产物目录');
  }
  return target;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') {
      cell += ch;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [header, ...data] = rows.filter((r) => r.some((x) => x !== ''));
  if (!header) return { headers: [], rows: [] };
  return {
    headers: header,
    rows: data.slice(0, 1000).map((values) => Object.fromEntries(header.map((h, i) => [h, values[i] ?? '']))),
    truncated: data.length > 1000,
  };
}

async function parsePdf(file) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(file));
  const pdf = await getDocument({ data, isEvalSupported: false, useSystemFonts: true }).promise;
  const pages = [];
  const maxPages = Math.min(pdf.numPages, 100);
  for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => item.str).join(' ').replace(/\s+/g, ' ').trim());
  }
  return { pages: pages.length, text: pages.join('\n\n'), truncated: pdf.numPages > maxPages };
}

async function parseDocx(file) {
  const mammoth = (await import('mammoth')).default;
  const result = await mammoth.extractRawText({ path: file });
  return { text: result.value, messages: result.messages.slice(0, 20) };
}

export function createFileTools() {
  return {
    'files.list': {
      name: 'files.list',
      description: '列出当前任务产物目录中的文件。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { path: '可选相对目录，默认当前任务目录' },
      async run(input, context) {
        const root = context.taskArtifactsDir || context.artifactsDir;
        const dir = resolveInside(root, input.path || '.');
        const entries = fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({
          name: e.name,
          type: e.isDirectory() ? 'directory' : 'file',
          size: e.isFile() ? fs.statSync(path.join(dir, e.name)).size : null,
        }));
        return { dir, entries };
      },
    },

    'files.write': {
      name: 'files.write',
      description: '把文本、Markdown、JSON 或 CSV 写入当前任务产物目录。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { path: '相对文件路径', content: '文本内容' },
      async run(input, context) {
        if (!input.path) throw new Error('path 不能为空');
        const root = context.taskArtifactsDir || context.artifactsDir;
        const file = resolveInside(root, input.path);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, String(input.content ?? ''), 'utf8');
        return { file, bytes: Buffer.byteLength(String(input.content ?? '')) };
      },
    },

    'files.read': {
      name: 'files.read',
      description: '读取当前任务产物目录中的文本文件。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { path: '相对文件路径', maxChars: '最多读取字符数' },
      async run(input, context) {
        const root = context.taskArtifactsDir || context.artifactsDir;
        const file = resolveInside(root, input.path);
        const maxChars = Number(input.maxChars || 50000);
        const content = fs.readFileSync(file, 'utf8').slice(0, maxChars);
        return { file, content, truncated: fs.statSync(file).size > maxChars };
      },
    },

    'files.parse': {
      name: 'files.parse',
      description: '解析任务目录中的 TXT、Markdown、JSON、CSV、PDF 或 DOCX 文件并提取文本。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { path: '相对文件路径' },
      async run(input, context) {
        const root = context.taskArtifactsDir || context.artifactsDir;
        const file = resolveInside(root, input.path);
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error('文件不存在');
        const ext = path.extname(file).toLowerCase();
        if (['.txt', '.md', '.json', '.log', '.yaml', '.yml'].includes(ext)) {
          const text = fs.readFileSync(file, 'utf8');
          if (ext === '.json') return { type: 'json', data: JSON.parse(text) };
          return { type: 'text', text: text.slice(0, 100000) };
        }
        if (ext === '.csv') return { type: 'csv', ...parseCsv(fs.readFileSync(file, 'utf8')) };
        if (ext === '.pdf') return { type: 'pdf', ...(await parsePdf(file)) };
        if (ext === '.docx') return { type: 'docx', ...(await parseDocx(file)) };
        throw new Error(`暂不支持的文件类型: ${ext}`);
      },
    },
  };
}
