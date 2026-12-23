import test from 'node:test';
import assert from 'node:assert/strict';

const { ModelGateway, classifyProviderFailure } = await import('../src/models.js');

function gatewayWith(models, apiKeys = ['key-1'], extra = {}) {
  return new ModelGateway({
    requiredLevelForWork: 'L3',
    defaultModelId: extra.defaultModelId || '',
    providers: [{
      id: 'p1',
      type: 'openai-compatible',
      baseUrl: 'https://model.example/v1',
      apiKeys,
      models,
    }],
  });
}

test('classifies common provider failures with actionable categories', () => {
  assert.equal(classifyProviderFailure(402, 'insufficient_quota').category, 'quota_exhausted');
  assert.equal(classifyProviderFailure(403, '账户余额不足').category, 'quota_exhausted');
  assert.equal(classifyProviderFailure(401, 'invalid api key').category, 'invalid_key');
  assert.equal(classifyProviderFailure(429, 'rate limit').category, 'rate_limited');
  assert.equal(classifyProviderFailure(404, 'model not found').category, 'model_not_found');
  assert.equal(classifyProviderFailure(400, 'maximum context length').category, 'context_length');
  assert.equal(classifyProviderFailure(0, 'ECONNREFUSED').category, 'network_error');
  assert.match(classifyProviderFailure(429, 'rate limit').userMessage, /限流/);
});

test('preflight blocks weak model and explains missing planning capability', () => {
  const gateway = gatewayWith([{ id: 'weak-model', capabilities: ['chat'] }]);
  const result = gateway.preflight('L3');
  assert.equal(result.ok, false);
  assert.equal(result.capableCount, 0);
  assert.equal(result.blockers[0].category, 'capability');
  assert.match(result.blockers[0].message, /planning/);
});

test('preflight reports quota failure after provider rejects key', () => {
  const gateway = gatewayWith([{ id: 'glm-4-flash', capabilities: ['chat', 'toolCalling', 'planning'] }]);
  const target = gateway.targets('L3')[0];
  gateway.reportFailure(target, 402, 'insufficient balance');
  const block = gateway.hardBlocker('L3');
  assert.equal(block.category, 'quota_exhausted');
  assert.match(block.message, /余额|额度/);
});

test('preflight blocks active rate limiting instead of silently creating failing work', () => {
  const gateway = gatewayWith([{ id: 'glm-4-flash', capabilities: ['chat', 'toolCalling', 'planning'] }]);
  const target = gateway.targets('L3')[0];
  gateway.reportFailure(target, 429, 'rate limit reached', 60000);
  const block = gateway.hardBlocker('L3');
  assert.equal(block.category, 'rate_limited');
  assert.equal(block.retryable, true);
});

test('default model is ordered first in work targets', () => {
  const gateway = gatewayWith(
    [
      { id: 'model-a', capabilities: ['chat', 'toolCalling', 'planning'] },
      { id: 'model-b', capabilities: ['chat', 'toolCalling', 'planning'] },
    ],
    ['key-1'],
    { defaultModelId: 'model-b' },
  );
  assert.equal(gateway.targets('L3')[0].modelId, 'model-b');
});
