import { PROFILE as PUBLIC_SOFR_PROFILE, isSofrDate } from '../data/public-sofr-profile.mjs';
import { openAIResponsesCredential } from '../providers/openai-responses.mts';
import { validateResearchConfig } from '../research-project/project.mts';
import {
  directDeepSeekProfile,
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../providers/chat.mts';

const shape = (value: unknown, allowed: readonly string[]): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => allowed.includes(key));
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

export function prepareGuiLiveConfig(input: unknown, env: NodeJS.ProcessEnv) {
  // The file selects an existing adapter and native per-Run limits.
  // The trusted launcher passes an environment reference, not a credential in this file.
  if (
    !shape(input, [
      'gateway',
      'limits',
      'pdfEvidence',
      'publicSofr',
      'connectivity',
      'reasoningEffortProfile',
      'goMimoFallback',
      'openAIBackup',
      'chatFirstHop',
      'geminiFreeBackup'
    ]) ||
    !shape(input.gateway, [
      'provider',
      'endpoint',
      'model',
      'apiKeyEnv',
      'stream',
      'protocol',
      'maxOutputTokens'
    ]) ||
    !shape(input.limits, ['model', 'tool', 'maxRounds', 'maxTools', 'timeoutMs']) ||
    !Object.hasOwn(input.limits, 'model')
  )
    fail('GUI_LIVE_CONFIG_INVALID');
  // A sourced PDF turn is not a freeform profile. No connectivity, backups
  // or owner-specific options may be inherited from another launch file.
  const pdfEvidence = Object.hasOwn(input, 'pdfEvidence');
  if (
    pdfEvidence &&
    (input.pdfEvidence !== 'source-bound@1' ||
      !shape(input, ['gateway', 'limits', 'pdfEvidence']) ||
      input.gateway.provider === OPENCODE_GO_OWNER_PROVIDER)
  )
    fail('GUI_PDF_EVIDENCE_CONFIG_INVALID');
  const publicSofr = Object.hasOwn(input, 'publicSofr');
  if (
    publicSofr &&
    (!shape(input, ['gateway', 'limits', 'publicSofr']) ||
      !shape(input.publicSofr, ['profile', 'requestedOn']) ||
      input.publicSofr.profile !== PUBLIC_SOFR_PROFILE ||
      !isSofrDate(input.publicSofr.requestedOn) ||
      input.gateway.protocol !== 'responses')
  )
    fail('GUI_PUBLIC_SOFR_CONFIG_INVALID');
  const responses = input.gateway.protocol === 'responses';
  if (
    responses
      ? !pdfEvidence && !publicSofr
      : Object.hasOwn(input.gateway, 'protocol') || Object.hasOwn(input.gateway, 'maxOutputTokens')
  )
    fail('GUI_LIVE_CONFIG_INVALID');
  const raw: Record<string, unknown> = {
    schemaVersion: 'research-project@1',
    gateway: {
      ...input.gateway,
      mode: 'live',
      protocol: responses ? 'responses' : 'chat-completions'
    },
    capabilities: pdfEvidence ? ['report', 'pdf'] : ['report'],
    contextBytes: 1048576,
    limits: input.limits,
    ...(publicSofr && shape(input.publicSofr, ['profile', 'requestedOn'])
      ? {
          openAIResponsesProfile: PUBLIC_SOFR_PROFILE,
          publicSofrDate: input.publicSofr.requestedOn
        }
      : {}),
    ...(input.reasoningEffortProfile === undefined
      ? {}
      : { ownerReasoningEffort: input.reasoningEffortProfile }),
    ...(input.geminiFreeBackup === undefined ? {} : { ownerGeminiFree: input.geminiFreeBackup }),
    ...(input.openAIBackup === undefined ? {} : { ownerOpenAIResponses: input.openAIBackup }),
    ...(input.goMimoFallback === undefined ? {} : { ownerGoMimoFallback: input.goMimoFallback }),
    ...(input.connectivity === undefined ? {} : { ownerConnectivity: input.connectivity })
  };
  // Project is the validating decoder for these untrusted operator values. Keep
  // its exact validation and refusal codes; no raw field is used as validated.
  const config = validateResearchConfig(raw as Parameters<typeof validateResearchConfig>[0]);
  if (config.gateway.protocol === 'responses')
    return { config, apiKey: openAIResponsesCredential(env) };
  const { endpoint, provider, model, apiKeyEnv } = config.gateway;
  const identity = (value: unknown): value is string =>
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
  let openAIKey: string | undefined;
  if (config.ownerOpenAIResponses) {
    try {
      openAIKey = openAIResponsesCredential(env);
    } catch (error) {
      if (
        !config.ownerGeminiFree ||
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'OPENAI_RESPONSES_KEY_MISSING'
      )
        throw error;
    }
  }
  // Launch policy, not a credential, a project-wide default or a new authorization.
  const openAIFirst = Object.hasOwn(input, 'chatFirstHop');
  if (openAIFirst && (input.chatFirstHop !== 'openai-responses@1' || !openAIKey))
    fail('GUI_CHAT_FIRST_HOP_INVALID');
  let geminiFreeKey: string | undefined;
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
    ...(openAIKey ? { openAIKey } : {}),
    ...(openAIFirst ? { chatFirstHop: 'openai-responses@1' as const } : {}),
    ...(geminiFreeKey ? { geminiFreeKey } : {})
  };
}
