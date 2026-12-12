import { openAIResponsesCredential } from './openai-responses-gateway.mjs';
import { validateResearchConfig } from './research-project.mjs';
import {
  directDeepSeekProfile,
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from './gateway.mjs';

export const LOCAL_PDF_EVIDENCE = 'source-bound@1';

const shape = (value, allowed) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => allowed.includes(key));
function fail(code) {
  throw Object.assign(new Error(code), { code });
}

export function prepareGuiLiveConfig(input, env) {
  // The file selects only the existing Chat Completions adapter and native per-Run limits.
  // The trusted launcher passes an environment reference, not a credential in this file.
  if (
    !shape(input, [
      'gateway',
      'limits',
      'pdfEvidence',
      'connectivity',
      'reasoningEffortProfile',
      'goMimoFallback',
      'openAIBackup',
      'geminiFreeBackup'
    ]) ||
    !shape(input.gateway, ['provider', 'endpoint', 'model', 'apiKeyEnv', 'stream']) ||
    !shape(input.limits, ['model', 'tool', 'maxRounds', 'maxTools', 'timeoutMs']) ||
    !Object.hasOwn(input.limits, 'model')
  )
    fail('GUI_LIVE_CONFIG_INVALID');
  const localPdfEvidence = input.pdfEvidence === LOCAL_PDF_EVIDENCE;
  if (
    Object.hasOwn(input, 'pdfEvidence') &&
    (!localPdfEvidence ||
      input.gateway.provider === OPENCODE_GO_OWNER_PROVIDER ||
      [
        'connectivity',
        'reasoningEffortProfile',
        'goMimoFallback',
        'openAIBackup',
        'geminiFreeBackup'
      ].some((key) => Object.hasOwn(input, key)))
  )
    fail('GUI_PDF_EVIDENCE_CONFIG_INVALID');
  const config = validateResearchConfig({
    schemaVersion: 'research-project@1',
    gateway: { ...input.gateway, mode: 'live', protocol: 'chat-completions' },
    capabilities: localPdfEvidence ? ['report', 'pdf'] : ['report'],
    contextBytes: 1048576,
    limits: input.limits,
    ...(input.reasoningEffortProfile === undefined
      ? {}
      : { ownerReasoningEffort: input.reasoningEffortProfile }),
    ...(input.geminiFreeBackup === undefined ? {} : { ownerGeminiFree: input.geminiFreeBackup }),
    ...(input.openAIBackup === undefined ? {} : { ownerOpenAIResponses: input.openAIBackup }),
    ...(input.goMimoFallback === undefined ? {} : { ownerGoMimoFallback: input.goMimoFallback }),
    ...(input.connectivity === undefined ? {} : { ownerConnectivity: input.connectivity })
  });
  const { endpoint, provider, model, apiKeyEnv } = config.gateway;
  const identity = (value) =>
    typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value) &&
    !value.includes('://');
  if (!identity(provider) || !identity(model) || apiKeyEnv !== 'ETF_GUI_PROVIDER_KEY')
    fail('GUI_LIVE_CONFIG_INVALID');
  const url = new URL(endpoint);
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  // Reserve the current official Go endpoint for the sole-owner preview
  // profile. The existing gateway provides its own client and Root identity.
  if (provider === OPENCODE_GO_OWNER_PROVIDER) {
    if (endpoint !== OPENCODE_GO_CURRENT_ENDPOINT) fail('GUI_GO_OWNER_PROFILE_INVALID');
  } else if (
    host === 'opencode.ai' ||
    host.endsWith('.opencode.ai') ||
    /open[-_ ]?code/i.test(provider)
  ) {
    fail('GUI_GO_OWNER_PROFILE_REQUIRED');
  }
  if (/[?#]/.test(endpoint) || !url.pathname.endsWith('/chat/completions'))
    fail('GUI_LIVE_CONFIG_INVALID');
  directDeepSeekProfile(config.gateway);
  const apiKey = Object.hasOwn(env, apiKeyEnv) ? env[apiKeyEnv] : null;
  if (typeof apiKey !== 'string' || !apiKey.trim() || /[\r\n]/.test(apiKey))
    fail('GUI_LIVE_API_KEY_ENV_REQUIRED');
  let openAIKey;
  if (config.ownerOpenAIResponses) {
    try {
      openAIKey = openAIResponsesCredential(env);
    } catch (error) {
      if (!config.ownerGeminiFree || error.code !== 'OPENAI_RESPONSES_KEY_MISSING') throw error;
    }
  }
  let geminiFreeKey;
  if (config.ownerGeminiFree) {
    if (
      env.ETF_GUI_GEMINI_FREE_PROJECT_VERIFIED !== '1' ||
      typeof env.ETF_GUI_GEMINI_FREE_API_KEY !== 'string' ||
      !/^(?:AIza[A-Za-z0-9_-]{20,120}|AQ\.[A-Za-z0-9_-]{26,175})$/.test(
        env.ETF_GUI_GEMINI_FREE_API_KEY
      )
    )
      fail('GUI_GEMINI_FREE_CONFIG_INVALID');
    geminiFreeKey = env.ETF_GUI_GEMINI_FREE_API_KEY;
  }
  return {
    config,
    apiKey,
    ...(localPdfEvidence ? { localPdfEvidence: true } : {}),
    ...(openAIKey ? { openAIKey } : {}),
    ...(geminiFreeKey ? { geminiFreeKey } : {})
  };
}
