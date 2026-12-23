import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ModelGateway } from './models.js';
import { channelDoctor } from './channels.js';
import { resolveBrowserConfig, redactBrowserEndpoint } from './capabilities/browser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function canExecute(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function commandPath(command) {
  try {
    return execFileSync('sh', ['-lc', `command -v ${command}`], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function checkWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, '.write-test');
    fs.writeFileSync(file, 'ok');
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

function checkBrowser(config) {
  const browserConfig = resolveBrowserConfig(config.browser || {});
  if (browserConfig.mode !== 'local') {
    const endpoint = browserConfig.mode === 'remote-ws'
      ? redactBrowserEndpoint(browserConfig.wsUrl)
      : redactBrowserEndpoint(browserConfig.cdpUrl);
    return {
      id: 'browser',
      ok: true,
      mode: browserConfig.mode,
      endpoint,
      chineseFonts: null,
      message: `已配置远程/云端浏览器端点（${browserConfig.mode}）：${endpoint}；连通性将在首次浏览器任务时验证。`,
    };
  }

  const configured = browserConfig.executablePath;
  const candidates = [
    configured,
    process.env.OPENCARY_CHROMIUM_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ].filter(Boolean);
  const foundPath = candidates.find(canExecute) || commandPath('chromium') || commandPath('google-chrome');

  let chineseFonts = null;
  try {
    const output = execFileSync('fc-list', [':lang=zh'], { encoding: 'utf8', timeout: 3000 });
    chineseFonts = output.split('\n').filter(Boolean).length;
  } catch {
    chineseFonts = null;
  }

  return {
    id: 'browser',
    ok: Boolean(foundPath),
    mode: 'local',
    executable: foundPath || '',
    chineseFonts,
    message: foundPath
      ? `浏览器可执行文件：${foundPath}${chineseFonts === 0 ? '；未检测到中文字体，PDF 可能出现方块。' : ''}`
      : '未检测到 Chromium/Chrome；可运行 sudo bash scripts/install-browser.sh。',
  };
}

export function collectDiagnostics(config, pathsInfo) {
  const gateway = new ModelGateway(config.models);
  const packageInfo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const dataWritable = checkWritable(pathsInfo.root);
  const browser = checkBrowser(config);
  const channels = channelDoctor(config);

  const checks = [
    {
      id: 'node',
      ok: Number(process.versions.node.split('.')[0]) >= 20,
      message: `Node.js ${process.version}`,
    },
    {
      id: 'data-dir',
      ok: dataWritable,
      message: dataWritable ? `数据目录可写：${pathsInfo.root}` : `数据目录不可写：${pathsInfo.root}`,
    },
    browser,
    {
      id: 'smtp-password',
      ok: !config.email?.enabled || Boolean(process.env[config.email?.passEnv || 'OPENCARY_SMTP_PASS']),
      message: config.email?.enabled
        ? (process.env[config.email.passEnv || 'OPENCARY_SMTP_PASS'] ? 'SMTP 密码环境变量已设置。' : 'SMTP 已启用但密码环境变量缺失。')
        : 'SMTP 未启用。',
    },
    {
      id: 'admin-auth',
      ok: config.server?.host === '127.0.0.1' || config.auth?.enabled || process.env.OPENCARY_ALLOW_INSECURE_REMOTE === '1',
      message: config.auth?.enabled
        ? '管理 API 认证已启用。'
        : config.server?.host === '127.0.0.1'
          ? '仅监听本机回环地址。'
          : '非回环监听未启用认证，公网部署存在风险。',
    },
  ];

  return {
    ok: checks.every((x) => x.ok !== false),
    version: packageInfo.version,
    time: new Date().toISOString(),
    dataDir: pathsInfo.root,
    requiredWorkLevel: config.models.requiredLevelForWork,
    models: gateway.status(),
    channels,
    search: {
      provider: config.search.provider,
      configured: Boolean(config.search.apiKey || process.env.TAVILY_API_KEY),
    },
    checks,
    tools: [
      'system.inspect', 'notes.write', 'files.read', 'files.write', 'files.parse',
      'web.search', 'web.fetch', 'browser.navigate', 'browser.extract', 'browser.click',
      'browser.type', 'browser.wait', 'browser.screenshot', 'document.markdown',
      'document.html', 'document.pdf', 'email.send',
    ],
  };
}
