import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { assertPublicHttpUrl } from '../netguard.js';

const CANDIDATES = [
  process.env.OPENCARY_CHROMIUM_PATH,
  'chromium',
  'chromium-browser',
  'google-chrome',
  'google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].filter(Boolean);

const SESSION_TTL_MS = 10 * 60 * 1000;

export function resolveBrowserConfig(config = {}) {
  const cdpUrl = String(config.cdpUrl || process.env.OPENCARY_CDP_URL || '').trim();
  const wsUrl = String(
    config.wsUrl
      || config.wsEndpoint
      || process.env.OPENCARY_BROWSER_WS_URL
      || process.env.OPENCARY_BROWSER_WS_ENDPOINT
      || '',
  ).trim();
  const executablePath = String(
    config.executablePath || process.env.OPENCARY_CHROMIUM_PATH || '',
  ).trim();

  let mode = 'local';
  if (wsUrl) mode = 'remote-ws';
  else if (cdpUrl) mode = 'remote-cdp';

  return {
    ...config,
    cdpUrl,
    wsUrl,
    executablePath,
    mode,
    timeoutMs: Number(config.timeoutMs || 30000),
  };
}

export function redactBrowserEndpoint(value) {
  if (!value) return '';
  try {
    const url = new URL(String(value));
    if (url.username || url.password) {
      url.username = 'redacted';
      url.password = 'redacted';
    }
    for (const key of [...url.searchParams.keys()]) {
      if (/token|key|secret|password|auth|signature/i.test(key)) {
        url.searchParams.set(key, 'redacted');
      }
    }
    return url.toString();
  } catch {
    return '';
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1');
    server.once('listening', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.once('error', reject);
  });
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`CDP HTTP ${res.status}`);
  return res.json();
}

async function createPageTarget(cdpBase) {
  try {
    const created = await fetchJson(`${cdpBase}/json/new?about:blank`, { method: 'PUT' });
    if (created.webSocketDebuggerUrl) return created;
  } catch {}

  const created = await fetchJson(`${cdpBase}/json/new?about:blank`);
  if (!created.webSocketDebuggerUrl) throw new Error('无法创建浏览器页面 Target');
  return created;
}

async function getPageWebSocketUrl(cdpBase, { createNew = false } = {}) {
  if (!createNew) {
    const targets = await fetchJson(`${cdpBase}/json/list`).catch(() => []);
    const page = Array.isArray(targets)
      ? targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
      : null;
    if (page?.webSocketDebuggerUrl) return page;
  }

  return createPageTarget(cdpBase);
}

function cdpClient(wsUrl, timeoutMs = 30000) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const waiters = new Set();

  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('无法连接 Chrome DevTools WebSocket')), { once: true });
  });

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else resolve(msg.result);
      return;
    }
    if (msg.method) for (const waiter of waiters) waiter(msg);
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP 调用超时: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  function waitFor(method, predicate = () => true, timeout = timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(onEvent);
        reject(new Error(`等待浏览器事件超时: ${method}`));
      }, timeout);
      function onEvent(msg) {
        if (msg.method === method && predicate(msg.params)) {
          clearTimeout(timer);
          waiters.delete(onEvent);
          resolve(msg.params);
        }
      }
      waiters.add(onEvent);
    });
  }

  async function close() {
    try { ws.close(); } catch {}
  }

  return { ready, send, waitFor, close };
}

class BrowserSessionManager {
  constructor() {
    this.sessions = new Map();
    this.timer = setInterval(() => this.cleanupExpired(), 60000);
    this.timer.unref?.();
  }

  async launch(rawConfig = {}) {
    const config = resolveBrowserConfig(rawConfig);
    const { timeoutMs } = config;
    let processHandle = null;
    let userDataDir = null;
    let cdpBase = '';
    let targetId = '';
    let pageWebSocketUrl = config.wsUrl;

    if (config.mode === 'remote-ws') {
      // Browserless 等服务可直接下发页面级 WebSocket；不再请求 /json/list。
    } else if (config.mode === 'remote-cdp') {
      cdpBase = config.cdpUrl.replace(/\/$/, '');
      await fetchJson(`${cdpBase}/json/version`);
      const target = await getPageWebSocketUrl(cdpBase, { createNew: true });
      targetId = target.id || '';
      pageWebSocketUrl = target.webSocketDebuggerUrl;
    } else {
      const executable = config.executablePath || CANDIDATES.find((candidate) => {
        if (candidate.includes('/') && !fs.existsSync(candidate)) return false;
        return true;
      });
      if (!executable) {
        const error = new Error('未找到 Chromium/Chrome。可运行 scripts/install-browser.sh，或设置 OPENCARY_CHROMIUM_PATH、OPENCARY_CDP_URL、OPENCARY_BROWSER_WS_URL。');
        error.code = 'BROWSER_NOT_INSTALLED';
        throw error;
      }
      const port = await freePort();
      userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencary-chrome-'));
      const args = [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-background-networking',
        '--remote-debugging-address=127.0.0.1',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ];
      processHandle = spawn(executable, args, { stdio: 'ignore' });
      cdpBase = `http://127.0.0.1:${port}`;

      const deadline = Date.now() + timeoutMs;
      let version;
      while (Date.now() < deadline) {
        try {
          version = await fetchJson(`${cdpBase}/json/version`);
          if (version.webSocketDebuggerUrl) break;
        } catch {}
        await new Promise((r) => setTimeout(r, 200));
      }
      if (!version?.webSocketDebuggerUrl) {
        processHandle.kill('SIGKILL');
        fs.rmSync(userDataDir, { recursive: true, force: true });
        throw new Error('浏览器启动后未开放 DevTools 端口');
      }

      const target = await getPageWebSocketUrl(cdpBase);
      targetId = target.id || '';
      pageWebSocketUrl = target.webSocketDebuggerUrl;
    }

    if (!pageWebSocketUrl) throw new Error('浏览器端点未提供可用的页面 WebSocket');
    const cdp = cdpClient(pageWebSocketUrl, timeoutMs);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    return {
      cdp,
      processHandle,
      userDataDir,
      cdpBase,
      targetId,
      remote: config.mode !== 'local',
      lastUsed: Date.now(),
    };
  }

  async get(context) {
    const key = context.task?.id || context.step?.id || 'default';
    let session = this.sessions.get(key);
    if (!session) {
      session = await this.launch(context.config?.browser);
      session.key = key;
      this.sessions.set(key, session);
    }
    session.lastUsed = Date.now();
    return session;
  }

  async navigate(session, url, waitMs = 0) {
    const loaded = session.cdp.waitFor('Page.loadEventFired', () => true).catch(() => null);
    await session.cdp.send('Page.navigate', { url });
    await loaded;
    if (waitMs) await new Promise((r) => setTimeout(r, Math.min(Number(waitMs), 10000)));
  }

  async evaluate(session, expression) {
    const result = await session.cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '浏览器脚本执行失败');
    }
    return result.result.value;
  }

  async close(key) {
    const session = this.sessions.get(key);
    if (!session) return { closed: false };
    this.sessions.delete(key);
    await session.cdp.close();
    if (session.remote && session.cdpBase && session.targetId) {
      await fetchJson(`${session.cdpBase}/json/close/${encodeURIComponent(session.targetId)}`).catch(() => {});
    }
    if (session.processHandle) {
      session.processHandle.kill('SIGTERM');
      setTimeout(() => session.processHandle?.kill('SIGKILL'), 2000).unref?.();
    }
    if (session.userDataDir) {
      setTimeout(() => fs.rmSync(session.userDataDir, { recursive: true, force: true }), 3000).unref?.();
    }
    return { closed: true };
  }

  async cleanupExpired() {
    const now = Date.now();
    for (const [key, session] of this.sessions) {
      if (now - session.lastUsed > SESSION_TTL_MS) await this.close(key).catch(() => {});
    }
  }

  async closeAll() {
    for (const key of [...this.sessions.keys()]) await this.close(key).catch(() => {});
  }
}

const manager = new BrowserSessionManager();

function outputFile(context, inputName, fallback, ext) {
  const name = path.basename(String(inputName || fallback)).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_');
  const file = path.join(context.taskArtifactsDir || context.artifactsDir, name.endsWith(ext) ? name : `${name}${ext}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return file;
}

async function ensurePage(session, input) {
  if (input.url) {
    const url = await assertPublicHttpUrl(input.url);
    await manager.navigate(session, url.toString(), input.waitMs);
  }
}

export function createBrowserTools() {
  return {
    'browser.navigate': {
      name: 'browser.navigate',
      description: '在当前任务的浏览器会话中打开公开网页，后续点击、输入和提取可复用该页面。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { url: '完整 URL', waitMs: '加载后等待毫秒' },
      async run(input, context) {
        const url = await assertPublicHttpUrl(input.url);
        const session = await manager.get(context);
        await manager.navigate(session, url.toString(), input.waitMs);
        return { url: url.toString(), title: await manager.evaluate(session, 'document.title') };
      },
    },

    'browser.extract': {
      name: 'browser.extract',
      description: '提取当前页面或新打开网页的标题、URL 和正文。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { url: '可选完整 URL', waitMs: '可选等待毫秒' },
      async run(input, context) {
        const session = await manager.get(context);
        await ensurePage(session, input);
        return manager.evaluate(session, `(() => ({
          url: location.href,
          title: document.title,
          text: (document.body?.innerText || '').slice(0, 60000)
        }))()`);
      },
    },

    'browser.click': {
      name: 'browser.click',
      description: '按 CSS 选择器或可见文本点击页面元素。仅操作公开网页，不用于绕过认证或风控。',
      risk: 'medium',
      requiresApproval: false,
      inputSchema: { selector: 'CSS 选择器', text: '或按钮/链接可见文本', waitMs: '点击后等待毫秒' },
      async run(input, context) {
        const session = await manager.get(context);
        const result = await manager.evaluate(session, `(() => {
          let el = ${input.selector ? `document.querySelector(${JSON.stringify(input.selector)})` : 'null'};
          if (!el && ${input.text ? 'true' : 'false'}) {
            const wanted = ${JSON.stringify(input.text || '')}.trim();
            el = [...document.querySelectorAll('button,a,[role="button"],input[type="button"],input[type="submit"]')]
              .find(x => (x.innerText || x.value || x.getAttribute('aria-label') || '').trim().includes(wanted));
          }
          if (!el) return { ok: false };
          el.scrollIntoView({ block: 'center' });
          el.click();
          return { ok: true, tag: el.tagName, text: (el.innerText || el.value || '').slice(0, 120) };
        })()`);
        if (!result?.ok) throw new Error(`未找到可点击元素: ${input.selector || input.text}`);
        if (input.waitMs) await new Promise((r) => setTimeout(r, Math.min(Number(input.waitMs), 10000)));
        return result;
      },
    },

    'browser.type': {
      name: 'browser.type',
      description: '向 CSS 选择器命中的输入框填入文本并触发 input/change 事件。',
      risk: 'medium',
      requiresApproval: false,
      inputSchema: { selector: 'CSS 选择器', text: '输入内容', submit: '是否提交表单' },
      async run(input, context) {
        if (!input.selector) throw new Error('selector 不能为空');
        const session = await manager.get(context);
        const result = await manager.evaluate(session, `(() => {
          const el = document.querySelector(${JSON.stringify(input.selector)});
          if (!el) return { ok: false };
          el.focus();
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, ${JSON.stringify(String(input.text || ''))});
          else el.value = ${JSON.stringify(String(input.text || ''))};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          if (${input.submit ? 'true' : 'false'}) el.form?.requestSubmit?.();
          return { ok: true, tag: el.tagName };
        })()`);
        if (!result?.ok) throw new Error(`未找到输入框: ${input.selector}`);
        return result;
      },
    },

    'browser.wait': {
      name: 'browser.wait',
      description: '等待指定毫秒数，或等待 CSS 选择器出现。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { ms: '等待毫秒', selector: '可选选择器', timeoutMs: '选择器超时' },
      async run(input, context) {
        const session = await manager.get(context);
        if (input.selector) {
          const timeout = Math.min(Number(input.timeoutMs || 10000), 30000);
          const deadline = Date.now() + timeout;
          while (Date.now() < deadline) {
            const exists = await manager.evaluate(session, `Boolean(document.querySelector(${JSON.stringify(input.selector)}))`);
            if (exists) return { selector: input.selector, found: true };
            await new Promise((r) => setTimeout(r, 200));
          }
          throw new Error(`等待元素超时: ${input.selector}`);
        }
        const ms = Math.min(Number(input.ms || 1000), 10000);
        await new Promise((r) => setTimeout(r, ms));
        return { waitedMs: ms };
      },
    },

    'browser.screenshot': {
      name: 'browser.screenshot',
      description: '保存当前页面或新打开网页的 PNG 截图到任务产物目录。',
      risk: 'low',
      requiresApproval: false,
      inputSchema: { url: '可选 URL', path: '输出文件名' },
      async run(input, context) {
        const session = await manager.get(context);
        await ensurePage(session, input);
        const file = outputFile(context, input.path, 'screenshot.png', '.png');
        const shot = await session.cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        return { file, bytes: fs.statSync(file).size };
      },
    },

    'browser.close': {
      name: 'browser.close',
      description: '关闭当前任务复用的浏览器会话并清理临时配置目录。',
      risk: 'low',
      requiresApproval: false,
      async run(input, context) {
        return manager.close(context.task?.id || context.step?.id || 'default');
      },
    },
  };
}

export { BrowserSessionManager, manager as browserManager };
