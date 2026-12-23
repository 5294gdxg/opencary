import { assertPublicHttpUrl } from '../netguard.js';

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

export function htmlToText(html) {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return {
    title: decodeEntities(title).trim(),
    text: decodeEntities(body).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim().slice(0, 60000),
  };
}

export function createWebTools() {
  return {
    'web.search': {
      name: 'web.search',
      description: '通过已配置的 Tavily 搜索服务检索公开网页；需要搜索 API Key。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { query: '搜索词', maxResults: '结果数量，默认 5' },
      async run(input, context) {
        const search = context.config?.search || {};
        const apiKey = process.env.TAVILY_API_KEY || search.apiKey;
        if (!apiKey) {
          const error = new Error('未配置联网搜索 Key：请在控制台填写 Tavily Key，或设置 TAVILY_API_KEY');
          error.code = 'SEARCH_KEY_MISSING';
          throw error;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        try {
          const res = await fetch(`${search.baseUrl || 'https://api.tavily.com'}/search`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({
              query: input.query,
              max_results: Number(input.maxResults || search.maxResults || 5),
              search_depth: 'basic',
            }),
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`搜索服务返回 ${res.status}: ${(await res.text()).slice(0, 300)}`);
          const data = await res.json();
          return {
            query: input.query,
            results: (data.results || []).map((r) => ({ title: r.title, url: r.url, content: r.content, score: r.score })),
          };
        } finally {
          clearTimeout(timer);
        }
      },
    },

    'web.fetch': {
      name: 'web.fetch',
      description: '抓取公开 HTTP(S) 网页并提取正文文本；不执行登录、绕过限制或访问内网地址。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { url: '完整 URL', maxChars: '最大字符数' },
      async run(input) {
        const url = await assertPublicHttpUrl(input.url);

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        try {
          const res = await fetch(url, {
            redirect: 'follow',
            signal: controller.signal,
            headers: { 'user-agent': 'OpenCaryBot/0.2 (+self-hosted; compatible)' },
          });
          const contentType = res.headers.get('content-type') || '';
          const raw = await res.text();
          if (!res.ok) throw new Error(`网页抓取失败: HTTP ${res.status}`);
          if (contentType.includes('html')) {
            const parsed = htmlToText(raw);
            return { url: res.url, status: res.status, contentType, ...parsed, truncated: parsed.text.length >= Number(input.maxChars || 60000) };
          }
          return { url: res.url, status: res.status, contentType, text: raw.slice(0, Number(input.maxChars || 60000)) };
        } finally {
          clearTimeout(timer);
        }
      },
    },
  };
}
