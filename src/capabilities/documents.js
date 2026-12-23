import fs from 'node:fs';
import path from 'node:path';
import { browserManager } from './browser.js';

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inlineMarkdown(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
}

export function markdownToHtml(markdown, title = '') {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let listType = null;
  let inCode = false;
  let code = [];

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const line of lines) {
    if (line.startsWith('```')) {
      if (inCode) {
        html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
        code = [];
        inCode = false;
      } else {
        closeList();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      closeList();
      const level = heading[1].length;
      html.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }

    const unordered = line.match(/^\s*[-*]\s+(.+)$/);
    if (unordered) {
      if (listType !== 'ul') {
        closeList();
        html.push('<ul>');
        listType = 'ul';
      }
      html.push(`<li>${inlineMarkdown(unordered[1])}</li>`);
      continue;
    }

    const ordered = line.match(/^\s*\d+\.\s+(.+)$/);
    if (ordered) {
      if (listType !== 'ol') {
        closeList();
        html.push('<ol>');
        listType = 'ol';
      }
      html.push(`<li>${inlineMarkdown(ordered[1])}</li>`);
      continue;
    }

    if (!line.trim()) {
      closeList();
      continue;
    }

    closeList();
    html.push(`<p>${inlineMarkdown(line)}</p>`);
  }

  if (inCode) html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
  closeList();

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
@page { margin: 20mm 18mm; }
body { font-family: -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; line-height: 1.72; color: #172033; max-width: 820px; margin: 0 auto; padding: 28px; }
h1,h2,h3 { line-height: 1.3; margin: 1.2em 0 .55em; }
h1 { font-size: 28px; border-bottom: 1px solid #e4e7ec; padding-bottom: .35em; }
h2 { font-size: 22px; } h3 { font-size: 18px; }
code { background: #f2f4f7; padding: 2px 5px; border-radius: 5px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
pre { background: #0b1220; color: #d5e3ff; padding: 14px; border-radius: 10px; overflow-wrap: anywhere; white-space: pre-wrap; }
pre code { background: transparent; color: inherit; padding: 0; }
table { border-collapse: collapse; width: 100%; } th,td { border: 1px solid #d0d5dd; padding: 7px 9px; }
a { color: #2457d6; }
</style></head><body>${html.join('\n')}</body></html>`;
}

function artifactPath(context, inputName, fallback, ext) {
  const name = path.basename(String(inputName || fallback)).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_');
  const file = path.join(context.taskArtifactsDir || context.artifactsDir, name.endsWith(ext) ? name : `${name}${ext}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return file;
}

export function createDocumentTools() {
  return {
    'document.markdown': {
      name: 'document.markdown',
      description: '生成 Markdown 文档并写入任务产物目录。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { path: '文件名，例如 report.md', title: '标题', content: 'Markdown 正文' },
      async run(input, context) {
        const content = input.content || `# ${input.title || '未命名文档'}\n`;
        const file = artifactPath(context, input.path, 'document.md', '.md');
        fs.writeFileSync(file, content, 'utf8');
        return { file, bytes: Buffer.byteLength(content) };
      },
    },

    'document.html': {
      name: 'document.html',
      description: '把 Markdown 转换为带中文排版样式的独立 HTML 文件。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { path: '文件名，例如 report.html', title: '标题', markdown: 'Markdown 正文' },
      async run(input, context) {
        const html = input.html || markdownToHtml(input.markdown || '', input.title);
        const file = artifactPath(context, input.path, 'document.html', '.html');
        fs.writeFileSync(file, html, 'utf8');
        return { file, bytes: Buffer.byteLength(html) };
      },
    },

    'document.pdf': {
      name: 'document.pdf',
      description: '使用本机 Chromium 将 Markdown 或 HTML 渲染为 PDF；需要浏览器运行环境和中文字体。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { path: '文件名，例如 report.pdf', title: '标题', markdown: 'Markdown 正文', html: '或直接提供 HTML' },
      async run(input, context) {
        const html = input.html || markdownToHtml(input.markdown || '', input.title);
        const file = artifactPath(context, input.path, 'document.pdf', '.pdf');
        const key = context.task?.id || context.step?.id || 'default';
        const session = await browserManager.get(context);
        try {
          const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
          await browserManager.navigate(session, dataUrl, 100);
          const pdf = await session.cdp.send('Page.printToPDF', {
            printBackground: true,
            preferCSSPageSize: true,
          });
          fs.writeFileSync(file, Buffer.from(pdf.data, 'base64'));
          return { file, bytes: fs.statSync(file).size };
        } finally {
          await browserManager.close(key);
        }
      },
    },
  };
}
