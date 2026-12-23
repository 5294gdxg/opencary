import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig, publicConfig, mergeSecrets, paths, audit } from './core.js';
import { createStore } from './core.js';
import { ModelGateway, LEVELS, inferCapabilities, evaluateModel, MODEL_ERROR_CATALOG } from './models.js';
import { TaskEngine } from './tasks.js';
import { CronScheduler } from './cron.js';
import { ChannelManager, channelDoctor } from './channels.js';
import { sendSmtpEmail } from './email.js';
import { createPlannerTool } from './planner.js';
import { RecoveryMonitor } from './recovery.js';
import { RetentionManager } from './retention.js';
import { listTools } from './tools.js';
import { browserManager } from './capabilities/browser.js';
import { collectDiagnostics } from './diagnostics.js';
import {
  verifyWecomSignature,
  decryptWecomMessage,
  parseWecomXml,
  buildWecomPassiveReply,
} from './channels/wecom-crypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, '..', 'public');
const packageVersion = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;

function json(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sendXml(res, status, xml) {
  res.writeHead(status, { 'content-type': 'text/xml; charset=utf-8' });
  res.end(xml);
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 2_000_000) reject(new Error('请求体过大'));
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 2_000_000) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

const rateBuckets = new Map();
function checkRateLimit(ip, { limit = 180, windowMs = 60000 } = {}) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(ip, { count: 1, resetAt: now + windowMs });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, bucket] of rateBuckets) if (now > bucket.resetAt) rateBuckets.delete(ip);
}, 120000).unref?.();

export function createServer() {
  const pathsInfo = paths();
  let config = loadConfig();
  const store = createStore();
  const gateway = new ModelGateway(config.models);
  const sendEmail = async (message) => {
    const password = process.env[config.email.passEnv || 'OPENCARY_SMTP_PASS'];
    const result = await sendSmtpEmail(config.email, message, password);
    store.insert('outbox', { id: `mail_${Date.now()}`, at: new Date().toISOString(), ...message, result });
    return result;
  };
  const engine = new TaskEngine(store, {
    artifactsDir: pathsInfo.artifacts,
    sendEmail,
    gateway,
    config,
    extraTools: createPlannerTool(),
  });
  const cron = new CronScheduler(store, engine, config);
  const channels = new ChannelManager(store, engine, config);
  const recovery = new RecoveryMonitor(engine);
  const retention = new RetentionManager(store, { pathsInfo, config });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${config.server.host}:${config.server.port}`);
    const route = `${req.method} ${url.pathname}`;

    try {
      if (req.method === 'GET' && url.pathname === '/') {
        const file = path.join(publicDir, 'index.html');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return fs.createReadStream(file).pipe(res);
      }

      if (url.pathname.startsWith('/public/')) {
        const file = path.join(publicDir, path.basename(url.pathname));
        if (!fs.existsSync(file)) return json(res, 404, { error: 'not_found' });
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        return fs.createReadStream(file).pipe(res);
      }

      if (url.pathname.startsWith('/api/')) {
        const clientIp = req.socket.remoteAddress || 'unknown';
        if (!checkRateLimit(clientIp)) {
          return json(res, 429, { error: 'rate_limited' });
        }
      }

      if (url.pathname === '/api/health' && req.method === 'GET') {
        return json(res, 200, { ok: true, version: packageVersion, time: new Date().toISOString() });
      }

      if (url.pathname === '/api/ready' && req.method === 'GET') {
        return json(res, 200, {
          ready: true,
          schemaVersion: store.raw.schemaVersion,
          tasks: store.list('tasks').length,
          modelTargets: gateway.targets('L3').length,
          time: new Date().toISOString(),
        });
      }

      const bridgeMatch = url.pathname.match(/^\/api\/bridge\/([a-z0-9_-]+)$/i);
      if (bridgeMatch && req.method === 'POST') {
        if (!config.bridge?.enabled) return json(res, 404, { error: 'bridge_disabled' });
        const expected = process.env[config.bridge.tokenEnv || 'OPENCARY_BRIDGE_TOKEN'];
        const provided = req.headers['x-opencary-bridge-token'];
        if (!expected || typeof provided !== 'string' || provided.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) {
          return json(res, 401, { error: 'unauthorized' });
        }
        const body = await readBody(req);
        const result = await channels.router.handle({
          channel: bridgeMatch[1],
          messageId: body.messageId,
          chatId: body.chatId,
          senderId: body.senderId,
          senderName: body.senderName,
          text: body.text,
          replyEndpoint: body.replyEndpoint,
          raw: body.raw,
        });
        return json(res, 200, result);
      }

      if (url.pathname === '/api/channels/wecom/callback') {
        const wc = config.channels?.wecom || {};
        if (!wc.enabled) return json(res, 404, { error: 'wecom_disabled' });
        if (!wc.corpId || !wc.token || !wc.encodingAesKey) {
          return json(res, 503, { error: 'wecom_not_configured' });
        }

        const timestamp = url.searchParams.get('timestamp') || '';
        const nonce = url.searchParams.get('nonce') || '';
        const signature = url.searchParams.get('msg_signature') || '';

        if (req.method === 'GET') {
          const echostr = url.searchParams.get('echostr') || '';
          if (!verifyWecomSignature({ token: wc.token, timestamp, nonce, signature, encrypted: echostr })) {
            return json(res, 401, { error: 'invalid_signature' });
          }
          try {
            const echo = decryptWecomMessage(wc.encodingAesKey, wc.corpId, echostr);
            res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
            return res.end(echo);
          } catch (error) {
            return json(res, 400, { error: 'decrypt_failed', message: error.message });
          }
        }

        if (req.method === 'POST') {
          const raw = await readRawBody(req);
          const envelope = parseWecomXml(raw);
          if (!envelope.Encrypt || !verifyWecomSignature({
            token: wc.token, timestamp, nonce, signature, encrypted: envelope.Encrypt,
          })) {
            return json(res, 401, { error: 'invalid_signature' });
          }

          let innerXml;
          try {
            innerXml = decryptWecomMessage(wc.encodingAesKey, wc.corpId, envelope.Encrypt);
          } catch (error) {
            return json(res, 400, { error: 'decrypt_failed', message: error.message });
          }

          const message = parseWecomXml(innerXml);
          let reply = '';
          if (message.MsgType === 'text' && message.Content) {
            const result = await channels.router.handle({
              channel: 'wecom',
              messageId: message.MsgId,
              chatId: message.FromUserName,
              senderId: message.FromUserName,
              replyEndpoint: message.FromUserName,
              text: message.Content,
              raw: message,
            });
            reply = result.reply || '';
          }

          if (!reply) {
            res.writeHead(200, { 'content-type': 'text/plain' });
            return res.end('');
          }

          const responseXml = buildWecomPassiveReply({
            token: wc.token,
            encodingAesKey: wc.encodingAesKey,
            receiveId: wc.corpId,
            nonce,
            timestamp,
          }, reply.slice(0, 2000));
          return sendXml(res, 200, responseXml);
        }
      }

      if (config.auth?.enabled && url.pathname.startsWith('/api/')) {
        const expected = process.env[config.auth.tokenEnv || 'OPENCARY_ADMIN_TOKEN'];
        const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : '';
        const provided = bearer || req.headers['x-opencary-token'] || '';
        if (!expected) return json(res, 503, { error: 'admin_token_not_configured' });
        if (typeof provided !== 'string' || provided.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) {
          return json(res, 401, { error: 'unauthorized' });
        }
      }

      if (url.pathname === '/api/config' && req.method === 'GET') {
        return json(res, 200, publicConfig(config));
      }

      if (url.pathname === '/api/setup' && req.method === 'POST') {
        const body = await readBody(req);
        const merged = mergeSecrets(config, body);
        config = saveConfig(merged);
        gateway.config = config.models;
        cron.config = config;
        engine.config = config;
        channels.config = config;
        channels.router.config = config;
        retention.config = config;
        audit(store, 'config.updated', { sections: Object.keys(body) });
        return json(res, 200, { ok: true, config: publicConfig(config) });
      }

      if (url.pathname === '/api/capabilities' && req.method === 'GET') {
        const level = url.searchParams.get('level') || config.models.requiredLevelForWork || 'L3';
        const providers = config.models.providers.map((p) => ({
          id: p.id,
          name: p.name,
          models: (p.models || []).map((m) => {
            const modelId = typeof m === 'string' ? m : m.id;
            const caps = inferCapabilities(modelId, typeof m === 'object' ? m.capabilities : []);
            return evaluateModel(modelId, caps, level);
          }),
        }));
        return json(res, 200, { levels: LEVELS, requiredLevel: level, providers, pool: gateway.status() });
      }

      if (url.pathname === '/api/model/preflight' && req.method === 'GET') {
        const level = url.searchParams.get('level') || config.models.requiredLevelForWork || 'L3';
        return json(res, 200, gateway.preflight(level));
      }

      if (url.pathname === '/api/model/errors' && req.method === 'GET') {
        return json(res, 200, { categories: MODEL_ERROR_CATALOG });
      }

      if (url.pathname === '/api/model/check' && req.method === 'POST') {
        const body = await readBody(req);
        const level = body.level || 'L1';
        try {
          const result = await gateway.chat({
            messages: [{ role: 'user', content: body.message || 'ping' }],
            level,
          });
          return json(res, 200, { ok: true, model: result.model, provider: result.provider, mocked: result.mocked, content: result.content });
        } catch (error) {
          const status = error.category === 'quota_exhausted' || error.category === 'invalid_key' ? 409 : 503;
          return json(res, status, {
            ok: false,
            error: error.category || 'model_unavailable',
            category: error.category || 'model_unavailable',
            message: error.userMessage || error.message,
            failures: error.failures || [],
          });
        }
      }

      if (url.pathname === '/api/chat' && req.method === 'POST') {
        const body = await readBody(req);
        const result = await channels.router.handle({
          channel: 'web',
          chatId: body.chatId || 'web',
          senderId: body.senderId || 'web-user',
          text: body.text,
          messageId: body.messageId,
        });
        return json(res, 200, result);
      }

      if (url.pathname === '/api/tasks' && req.method === 'GET') {
        return json(res, 200, store.list('tasks').sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      }

      if (url.pathname === '/api/tasks' && req.method === 'POST') {
        const body = await readBody(req);
        if (body.template === 'agent_request') {
          const block = gateway.hardBlocker(config.models.requiredLevelForWork || 'L3');
          if (block) {
            return json(res, block.category === 'capability' ? 422 : 503, {
              ok: false,
              error: block.code,
              category: block.category,
              message: block.message,
            });
          }
        }
        const task = engine.create(body);
        engine.enqueue(task.id);
        return json(res, 201, task);
      }

      const artifactListMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/artifacts$/);
      if (artifactListMatch && req.method === 'GET') {
        const taskId = artifactListMatch[1];
        if (!store.get('tasks', taskId)) return json(res, 404, { error: 'task_not_found' });
        const dir = path.join(pathsInfo.artifacts, taskId);
        const files = fs.existsSync(dir)
          ? fs.readdirSync(dir, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => {
              const filePath = path.join(entry.parentPath || entry.path, entry.name);
              const stat = fs.statSync(filePath);
              return {
                name: path.relative(dir, filePath),
                size: stat.size,
                updatedAt: stat.mtime.toISOString(),
              };
            })
          : [];
        return json(res, 200, files);
      }

      const artifactFileMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/artifacts\/(.+)$/);
      if (artifactFileMatch && req.method === 'GET') {
        const [, taskId, encodedName] = artifactFileMatch;
        if (!store.get('tasks', taskId)) return json(res, 404, { error: 'task_not_found' });
        const fileName = decodeURIComponent(encodedName);
        const taskDir = path.resolve(pathsInfo.artifacts, taskId);
        const filePath = path.resolve(taskDir, fileName);
        if (!filePath.startsWith(`${taskDir}${path.sep}`) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
          return json(res, 404, { error: 'artifact_not_found' });
        }
        const baseName = path.basename(filePath);
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': fs.statSync(filePath).size,
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName)}`,
        });
        return fs.createReadStream(filePath).pipe(res);
      }

      const taskMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)(?:\/(approve|reject|resume|cancel))?$/);
      if (taskMatch) {
        const [, taskId, action] = taskMatch;
        if (req.method === 'GET' && !action) return json(res, 200, store.get('tasks', taskId));
        if (req.method === 'POST' && action) {
          const body = await readBody(req);
          let task;
          if (action === 'approve') task = await engine.approve(taskId, body.stepId, body.approver);
          if (action === 'reject') task = engine.reject(taskId, body.stepId, body.approver, body.reason);
          if (action === 'resume') task = engine.resume(taskId);
          if (action === 'cancel') task = engine.cancel(taskId);
          if (!task) return json(res, 404, { error: 'task_or_step_not_found' });
          return json(res, 200, task);
        }
      }

      if (url.pathname === '/api/cron' && req.method === 'GET') return json(res, 200, cron.list());
      if (url.pathname === '/api/cron' && req.method === 'POST') {
        const body = await readBody(req);
        return json(res, 201, cron.add(body));
      }

      const cronMatch = url.pathname.match(/^\/api\/cron\/([^/]+)(?:\/(run|enable|disable))?$/);
      if (cronMatch) {
        const [, jobId, action] = cronMatch;
        if (req.method === 'PATCH') {
          const body = await readBody(req);
          return json(res, 200, cron.update(jobId, body));
        }
        if (req.method === 'DELETE') return json(res, 200, { ok: cron.remove(jobId) });
        if (req.method === 'POST') {
          if (action === 'run') return json(res, 200, await cron.runJob(jobId, 'api'));
          if (action === 'enable') return json(res, 200, cron.update(jobId, { enabled: true }));
          if (action === 'disable') return json(res, 200, cron.update(jobId, { enabled: false }));
        }
      }

      if (url.pathname === '/api/channels' && req.method === 'GET') return json(res, 200, channelDoctor(config));
      if (url.pathname === '/api/diagnostics' && req.method === 'GET') {
        return json(res, 200, collectDiagnostics(config, pathsInfo));
      }
      if (url.pathname === '/api/tools' && req.method === 'GET') return json(res, 200, listTools());
      if (url.pathname === '/api/audit' && req.method === 'GET') {
        return json(res, 200, store.list('audit').slice(-200).reverse());
      }

      if (url.pathname === '/api/maintenance/retention' && req.method === 'GET') {
        return json(res, 200, { settings: retention.settings });
      }

      if (url.pathname === '/api/maintenance/cleanup' && req.method === 'POST') {
        const body = await readBody(req);
        const report = await retention.runOnce({ dryRun: Boolean(body.dryRun) });
        return json(res, 200, report);
      }

      if (url.pathname === '/api/email/test' && req.method === 'POST') {
        const body = await readBody(req);
        const result = await sendEmail({ to: body.to, subject: 'OpenCary 测试邮件', text: body.text || 'OpenCary SMTP 配置测试成功。' });
        return json(res, 200, result);
      }

      return json(res, 404, { error: 'not_found', route });
    } catch (error) {
      return json(res, 500, { error: error.message, code: error.code });
    }
  });

  return { server, config, store, engine, cron, channels, recovery, retention, paths: pathsInfo };
}

export function startServer() {
  const app = createServer();
  const { server, config, cron, channels, recovery, retention } = app;
  const loopbackHosts = new Set(['127.0.0.1', '::1', 'localhost']);

  if (!loopbackHosts.has(config.server.host) && !config.auth?.enabled && process.env.OPENCARY_ALLOW_INSECURE_REMOTE !== '1') {
    throw new Error('拒绝在非回环地址无认证启动。请设置 OPENCARY_ADMIN_TOKEN 并启用 auth，或显式设置 OPENCARY_ALLOW_INSECURE_REMOTE=1。');
  }
  if (config.auth?.enabled && !process.env[config.auth.tokenEnv || 'OPENCARY_ADMIN_TOKEN']) {
    throw new Error(`已启用管理认证，但环境变量 ${config.auth.tokenEnv || 'OPENCARY_ADMIN_TOKEN'} 未设置。`);
  }

  cron.start();
  recovery.start();
  retention.start();
  channels.start().catch((error) => console.error('[channels]', error.message));

  const shutdown = async () => {
    cron.stop();
    recovery.stop();
    retention.stop();
    channels.stop();
    await browserManager.closeAll().catch(() => {});
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  return new Promise((resolve) => {
    server.listen(config.server.port, config.server.host, () => {
      console.log(`OpenCary listening on http://${config.server.host}:${config.server.port}`);
      resolve(app);
    });
  });
}
