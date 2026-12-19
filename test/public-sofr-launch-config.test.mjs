import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
const env = { ETF_OPENAI_API_KEY: 'synthetic-routing-placeholder' };
const setting = {
  gateway: {
    protocol: 'responses',
    provider: 'openai-direct',
    model: 'gpt-6.3-astra',
    endpoint: 'https://api.openai.com/v1/responses',
    apiKeyEnv: 'ETF_OPENAI_API_KEY',
    maxOutputTokens: 512
  },
  limits: { model: 2, maxRounds: 2, tool: 1, maxTools: 1 },
  publicSofr: { profile: 'astra-public-sofr@1', requestedOn: '2025-01-03' }
};
test('only the exact endpoint, named credential reference, profile, calendar day and limits are admitted', () => {
  assert.equal(prepareGuiLiveConfig(setting, env).config.publicSofrDate, '2025-01-03');
  for (const changes of [
    { endpoint: 'https://api.openai.com:443/v1/responses' },
    { endpoint: 'https://api.invalid/v1/responses' },
    { endpoint: 'https://api.openai.com/v1/responses?proxy=1' },
    { model: 'gpt-6.1-terra' },
    { apiKeyEnv: 'UNRELATED_KEY' },
    { stream: true }
  ]) {
    assert.throws(
      () => prepareGuiLiveConfig({ ...setting, gateway: { ...setting.gateway, ...changes } }, env),
      /PROJECT_OPENAI_RESPONSES_CONFIG|PROJECT_GATEWAY_CONFIG/
    );
  }
  for (const invalid of [
    { profile: 'unknown@1' },
    { requestedOn: '2025-02-29' },
    { source: 'https://api.invalid/custom' }
  ]) {
    assert.throws(
      () =>
        prepareGuiLiveConfig(
          { ...setting, publicSofr: { ...setting.publicSofr, ...invalid } },
          env
        ),
      /GUI_PUBLIC_SOFR_CONFIG_INVALID/
    );
  }
  const { publicSofr: _omitted, ...inactive } = setting;
  assert.throws(() => prepareGuiLiveConfig(inactive, env), /GUI_LIVE_CONFIG_INVALID/);
  assert.throws(
    () => prepareGuiLiveConfig({ ...setting, limits: { ...setting.limits, tool: 2 } }, env),
    /PROJECT_PUBLIC_SOFR_CONFIG/
  );
  assert.throws(() => prepareGuiLiveConfig(setting, {}), /OPENAI_RESPONSES_KEY_MISSING/);
});
