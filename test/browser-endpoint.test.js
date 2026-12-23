import test from 'node:test';
import assert from 'node:assert/strict';

const { resolveBrowserConfig, redactBrowserEndpoint } = await import('../src/capabilities/browser.js');
const { publicConfig } = await import('../src/core.js');

test('browser config prefers direct WebSocket endpoint and reads environment', () => {
  const previous = {
    cdp: process.env.OPENCARY_CDP_URL,
    ws: process.env.OPENCARY_BROWSER_WS_URL,
  };
  process.env.OPENCARY_CDP_URL = 'http://127.0.0.1:9222';
  process.env.OPENCARY_BROWSER_WS_URL = 'wss://cloud.example.com/devtools?token=secret-token';

  try {
    const resolved = resolveBrowserConfig({ timeoutMs: 12000 });
    assert.equal(resolved.mode, 'remote-ws');
    assert.equal(resolved.cdpUrl, 'http://127.0.0.1:9222');
    assert.match(resolved.wsUrl, /token=secret-token/);
    assert.equal(resolved.timeoutMs, 12000);
  } finally {
    if (previous.cdp === undefined) delete process.env.OPENCARY_CDP_URL;
    else process.env.OPENCARY_CDP_URL = previous.cdp;
    if (previous.ws === undefined) delete process.env.OPENCARY_BROWSER_WS_URL;
    else process.env.OPENCARY_BROWSER_WS_URL = previous.ws;
  }
});

test('browser config uses HTTP CDP when direct WebSocket is absent', () => {
  const resolved = resolveBrowserConfig({ cdpUrl: 'https://browser.example.com/' });
  assert.equal(resolved.mode, 'remote-cdp');
  assert.equal(resolved.cdpUrl, 'https://browser.example.com/');
});

test('browser endpoint redacts credentials and token query parameters', () => {
  const redacted = redactBrowserEndpoint('wss://user:pass@browser.example.com/ws?token=abc&region=cn');
  assert.doesNotMatch(redacted, /pass|abc/);
  assert.match(redacted, /redacted/);
  assert.match(redacted, /region=cn/);
});

test('public config never exposes raw browser endpoint credentials', () => {
  const cfg = publicConfig({
    models: { providers: [] },
    channels: {},
    email: {},
    search: {},
    browser: {
      cdpUrl: 'https://user:secret@browser.example.com/json?api_key=hidden',
      wsUrl: '',
    },
  });
  assert.doesNotMatch(JSON.stringify(cfg.browser), /secret|hidden/);
  assert.match(cfg.browser.cdpUrl, /redacted/);
  assert.equal(cfg.browser.hasCdpUrl, true);
});
