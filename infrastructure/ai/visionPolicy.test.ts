import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchProviderModelCatalog } from './cattyProviderModels';
import { isVisionUnsupportedProviderError } from './visionCapability';
import { orbitVision, providerVision, rememberOrbitRejection, rememberProviderRejection } from './visionPolicy';
import type { ProviderConfig } from './types';

const provider: ProviderConfig = {
  id: 'vision-test', name: 'fixture', providerId: 'openai', enabled: true,
  baseURL: 'https://fixture.invalid/v1', apiKey: 'fixture-key', defaultModel: 'gpt-4o',
};

test('discovered image support overrides family guesses in picker and send checks', async () => {
  const catalog = await fetchProviderModelCatalog(provider, {
    aiFetch: async () => ({ ok: true, data: JSON.stringify({ data: [
      { id: 'gpt-4o', input_modalities: ['text'] },
      { id: 'deepseek-chat', architecture: { input_modalities: ['text', 'image'] } },
    ] }) }),
  });
  assert.equal(catalog.models.find(m => m.id === 'gpt-4o')?.supportsVision, false);
  assert.equal(providerVision(provider, 'gpt-4o'), 'no');
  assert.equal(providerVision(provider, 'deepseek-chat'), 'yes');
  assert.equal(providerVision(provider, 'custom'), 'unknown');
});

test('only explicit image-input failures qualify, including wrapped SDK errors', () => {
  for (const value of [
    { statusCode: 400, data: { error: { code: 'unsupported_image_input' } } },
    { lastError: { responseBody: '{"error":{"message":"该模型不支持图片输入"}}' } },
    new Error('Invalid content type. image_url is only supported by certain models.'),
  ]) assert.equal(isVisionUnsupportedProviderError(value), true);
  for (const value of [
    { statusCode: 429, message: 'Model does not support images' },
    { requestBody: { message: 'Model does not support images' } },
    'model does not support image format webp', '不支持图片格式', 'network failed',
    'image size is not supported', 'Invalid image data',
  ]) assert.equal(isVisionUnsupportedProviderError(value), false);
});

test('rejection expires and stays local to one provider, endpoint, model or cloud profile', t => {
  const q = { session: 'test', remaining: 10, model: 'custom', screenshotProfile: 'one', screenshotAvailable: true, available: true };
  const now = Date.now();
  rememberProviderRejection(provider, 'custom');
  assert.equal(providerVision(provider, 'custom', true), 'no');
  assert.equal(providerVision(provider, 'other'), 'unknown');
  assert.equal(providerVision({...provider, id:'another'}, 'custom'), 'unknown');
  assert.equal(providerVision({...provider, baseURL:'https://other.invalid'}, 'custom'), 'unknown');
  assert.equal(orbitVision(q), 'yes');
  rememberOrbitRejection(q);
  assert.equal(orbitVision(q), 'no');
  assert.equal(orbitVision({...q, screenshotProfile:'two'}), 'yes');
  t.mock.method(Date, 'now', () => now + 86401000);
  assert.equal(providerVision(provider, 'custom'), 'unknown');
  assert.equal(orbitVision(q), 'yes');
});
