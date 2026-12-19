import { createHash } from 'node:crypto';
import {
  isPublicSofrRun,
  openPublicSofrRun,
  TOOL as SOFR_TOOL
} from '../data/public-sofr-profile.mjs';
import {
  visualPacket,
  visualStage,
  checkVisualProposal,
  type SelectedImage
} from './visual-page-request.mts';
import { wireToolDefinitions } from './tool-encoding.mts';
import type { RecentContextProjector } from '../recent-context/dispatch.mts';
import {
  CHAT_REQUEST_MAX_BYTES,
  DEFAULT_PROVIDER_RESPONSE_BYTES,
  normalizeChatCompletion,
  isProviderIdleTransport,
  runProviderIdleTransport
} from './chat.mts';
import { captureProviderUsage } from './request-usage.mts';
import { failoverRouteDescriptor } from './failover-plan.mts';
import type {
  Fields,
  GatewayGrant,
  GatewayInput,
  GatewayRequest,
  Proposal,
  ReasoningItem,
  TransportOptions
} from './contracts.mts';
type ResponsesConfig = TransportOptions & {
  selectedImage?: SelectedImage;
  apiKey?: string;
  authorization?: GatewayGrant;
  maxOutputTokens?: number;
  maxInputBytes?: number;
  finalOnlyMaxInputBytes?: number;
  ownerRecentContext?: RecentContextProjector;
  requireExactUsage?: true;
  observeUsageShape?: (fact: OpenAIResponsesUsageDiagnostic) => void;
  standardTier?: true;
  pinnedTextModel?: string;
  comparisonTextModel?: string;
  publicSofrRun?: ReturnType<typeof openPublicSofrRun>;
};
type InputItem =
  | ReasoningItem
  | { role: 'user' | 'system' | 'assistant'; content: string }
  | { type: 'function_call'; call_id: string; name: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; output: string };
const isList = (v: unknown): v is unknown[] => Array.isArray(v);

export const OPENAI_RESPONSES_MODEL = 'gpt-6.1-terra';
// Exact documented public snapshot, not a mutable alias. This is intentionally
// restricted to the new text-only route; PDF and fallback identities stay fixed.
const publicTextModel = 'gpt-5.4-mini-2026-03-17';
export const OPENAI_ASTRA_TEXT_MODEL = 'gpt-6.3-astra';
const isComparisonModel = (model: unknown): model is string =>
  model === 'gpt-6-luna' || model === OPENAI_RESPONSES_MODEL || model === OPENAI_ASTRA_TEXT_MODEL;
const isPinnedTextModel = (value: unknown) =>
  value === publicTextModel || value === OPENAI_ASTRA_TEXT_MODEL;
export const OPENAI_OWNER_REQUEST_BYTES = 500 * 1024;
// Use the registered wire identity, not the failover policy. A primary Responses
// route never selects an alternate or consumes a Go credential.
const route = failoverRouteDescriptor('openai', { model: OPENAI_RESPONSES_MODEL });
export const OPENAI_RESPONSES_ENDPOINT = route.endpoint;
const TEXT_LIMIT = 262144;
const KEY_NAME = route.credentialRef;
const callId = (v: unknown): v is string =>
  typeof v === 'string' && /^call_[a-zA-Z0-9_-]{1,128}$/.test(v);
const opaqueId = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(v);
const bounded = (v: unknown, max: number): v is string =>
  typeof v === 'string' && Buffer.byteLength(v) <= max;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const closed = (v: unknown): v is Fields =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const tokenCount = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
const fieldState = (object: Fields, field: string) =>
  !Object.hasOwn(object, field)
    ? ('missing' as const)
    : object[field] === null
      ? ('null' as const)
      : tokenCount(object[field]) === null
        ? ('invalid' as const)
        : ('valid' as const);

// Hash the exact outgoing JSON with just the model removed. Never include
// authorization headers, task text, response contents or other wire fields.
function comparisonDiagnostic(body: string, usage: Fields) {
  const { model, ...rest } = JSON.parse(body);
  const digest = (value: unknown) =>
    createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const details = closed(usage.input_tokens_details) ? usage.input_tokens_details : {};
  const cached = tokenCount(details.cached_tokens);
  const input = tokenCount(usage.input_tokens);
  return {
    model,
    requestWithoutModelSha256: digest(rest),
    systemSha256: digest(rest.input.filter((m: Fields) => m.role === 'system')),
    toolsSha256: digest(rest.tools),
    reasoningSha256: rest.reasoning === undefined ? null : digest(rest.reasoning),
    cachedInputTokens: cached !== null && input !== null && cached <= input ? cached : null
  };
}
function usageDiagnostic(
  reply: unknown,
  projected: unknown,
  ordinal?: number,
  comparisonBody?: string
) {
  const root = closed(reply) ? reply : {};
  const raw = root.usage;
  const usage = closed(raw) ? raw : {};
  const projection = closed(projected) ? projected : {};
  return {
    ...(comparisonBody ? { comparison: comparisonDiagnostic(comparisonBody, usage) } : {}),
    protocol: 'responses' as const,
    stream: false as const,
    ordinal: ordinal ?? null,
    wire: {
      container: !Object.hasOwn(root, 'usage')
        ? ('missing' as const)
        : raw === null
          ? ('null' as const)
          : closed(raw)
            ? ('object' as const)
            : ('non-object' as const),
      input: fieldState(usage, 'input_tokens'),
      output: fieldState(usage, 'output_tokens'),
      total: fieldState(usage, 'total_tokens')
    },
    normalized: {
      input: tokenCount(projection.prompt_tokens),
      output: tokenCount(projection.completion_tokens),
      total: tokenCount(projection.total_tokens)
    }
  };
}
export type OpenAIResponsesUsageDiagnostic = ReturnType<typeof usageDiagnostic>;
function sameRoute(gateway: unknown, model = route.model): gateway is Fields {
  return (
    closed(gateway) &&
    gateway.mode === 'live' &&
    gateway.protocol === route.protocol &&
    gateway.model === model &&
    gateway.provider === route.provider
  );
}

export function matchesOpenAIResponsesRoute(
  gateway: unknown,
  textRoute: 'default' | 'pinned-public' | 'astra' | 'comparison' = 'default'
) {
  const expected =
    textRoute === 'astra'
      ? OPENAI_ASTRA_TEXT_MODEL
      : textRoute === 'pinned-public'
        ? publicTextModel
        : OPENAI_RESPONSES_MODEL;
  return (
    closed(gateway) &&
    (textRoute === 'comparison'
      ? isComparisonModel(gateway.model) && sameRoute(gateway, gateway.model)
      : sameRoute(gateway, expected)) &&
    gateway.endpoint === route.endpoint &&
    gateway.apiKeyEnv === route.credentialRef &&
    gateway.stream !== true
  );
}

// Session stores the Project gateway version (a hash of the complete route),
// not the endpoint or credentials. Only the bound primary may resume opaque
// function-call context without a recorded switch to the backup gateway.
export function hasPrimaryResponsesBinding(bindings: unknown) {
  return (
    closed(bindings) &&
    closed(bindings.gateway) &&
    typeof bindings.gateway.version === 'string' &&
    ((/^project-[a-f0-9]{64}$/.test(bindings.gateway.version) && sameRoute(bindings.gateway)) ||
      (/^project-astra-public-sofr@[1]-[a-f0-9]{64}$/.test(bindings.gateway.version) &&
        sameRoute(bindings.gateway, OPENAI_ASTRA_TEXT_MODEL)))
  );
}

const nativeGateways = new WeakSet<object>();
export const isOpenAIResponsesGateway = (gateway: unknown) => nativeGateways.has(gateway as object);

export function openAIResponsesCredential(env: Fields) {
  const key = Object.hasOwn(env, KEY_NAME) ? env[KEY_NAME] : null;
  if (typeof key !== 'string' || !key.trim() || key !== key.trim() || /[\r\n]/.test(key))
    fail('OPENAI_RESPONSES_KEY_MISSING');
  return key;
}

// Native Responses output stays separate from the model-readable transcript.
// The opaque reasoning fragments belong only to same-route tool continuation;
// they must never be logged, published or transferred to another provider.
export function validateOpenAIReasoning(items: unknown): asserts items is readonly ReasoningItem[] {
  if (
    !isList(items) ||
    items.length > 16 ||
    items.some(
      (i) =>
        !closed(i) ||
        Object.keys(i).sort().join(',') !== 'encrypted_content,id,summary,type' ||
        i.type !== 'reasoning' ||
        !opaqueId(i.id) ||
        !Array.isArray(i.summary) ||
        i.summary.length !== 0 ||
        !bounded(i.encrypted_content, TEXT_LIMIT) ||
        !i.encrypted_content ||
        !/^[a-zA-Z0-9_=+/-]+$/.test(i.encrypted_content)
    ) ||
    Buffer.byteLength(JSON.stringify(items)) > TEXT_LIMIT ||
    new Set(items.map((i) => (closed(i) ? i.id : undefined))).size !== items.length
  )
    fail('OPENAI_RESPONSES_REASONING_INVALID');
}

function encode(
  { messages, tools, reasoningByCall = {}, finalOnly = false }: GatewayInput,
  maxOutputTokens: number | undefined,
  model: string,
  standardTier?: true,
  selectedImage?: SelectedImage,
  comparison = false,
  publicSofr = false
) {
  const pinned = comparison || (!publicSofr && model !== OPENAI_RESPONSES_MODEL);
  if (
    pinned &&
    (tools.length ||
      Object.keys(reasoningByCall).length ||
      messages.some((m) => m.role === 'tool' || (m.role === 'assistant' && m.calls)))
  )
    fail('OPENAI_RESPONSES_PINNED_TEXT_ONLY');
  const input: InputItem[] = [];
  const seenCalls = new Set<string>(),
    seenOutputs = new Set<string>();
  let pending: Set<string> | null = null;
  for (const m of messages) {
    if (m.role === 'assistant' && m.calls) {
      if (pending?.size) fail('OPENAI_RESPONSES_INPUT_INVALID');
      if (!Array.isArray(m.calls) || !m.calls.length) fail('OPENAI_RESPONSES_INPUT_INVALID');
      pending = new Set<string>();
      const items = m.openAIReasoning ?? reasoningByCall[m.calls[0]?.id];
      if (items !== undefined) {
        validateOpenAIReasoning(items);
        input.push(...items);
      }
      for (const c of m.calls) {
        if (
          !opaqueId(c.id) ||
          seenCalls.has(c.id) ||
          typeof c.name !== 'string' ||
          !closed(c.arguments)
        )
          fail('OPENAI_RESPONSES_INPUT_INVALID');
        seenCalls.add(c.id);
        pending.add(c.id);
        input.push({
          type: 'function_call',
          call_id: c.id,
          name: c.name,
          arguments: JSON.stringify(c.arguments)
        });
      }
    } else if (m.role === 'tool') {
      if (!pending?.has(m.callId) || seenOutputs.has(m.callId) || !closed(m.result))
        fail('OPENAI_RESPONSES_INPUT_INVALID');
      seenOutputs.add(m.callId);
      pending.delete(m.callId);
      input.push({
        type: 'function_call_output',
        call_id: m.callId,
        output: JSON.stringify(m.result)
      });
    } else if (['user', 'system', 'assistant'].includes(m.role) && typeof m.content === 'string') {
      if (pending?.size) fail('OPENAI_RESPONSES_INPUT_INVALID');
      input.push({ role: m.role, content: m.content });
    } else fail('OPENAI_RESPONSES_INPUT_INVALID');
  }
  if (pending?.size) fail('OPENAI_RESPONSES_INPUT_INVALID');
  return JSON.stringify({
    model,
    store: false,
    stream: false,
    ...(pinned ? {} : { include: ['reasoning.encrypted_content'] }),
    ...(!comparison && model === OPENAI_ASTRA_TEXT_MODEL ? { reasoning: { effort: 'low' } } : {}),
    max_output_tokens: maxOutputTokens,
    ...(standardTier ? { service_tier: 'default' } : {}),
    input,
    ...(finalOnly ? { tool_choice: 'none' } : {}),
    ...(selectedImage ? visualPacket(selectedImage, messages, input) : {}),
    tools: wireToolDefinitions(finalOnly ? [] : tools).map(({ name, description, parameters }) => ({
      type: 'function',
      name,
      description,
      parameters,
      strict: false
    }))
  });
}

function project(
  reply: unknown,
  key: string,
  model: string,
  strictMaximumOutput?: number,
  comparison = false,
  publicSofr = false
): Proposal {
  if (
    !closed(reply) ||
    reply.object !== 'response' ||
    reply.status !== 'completed' ||
    reply.error != null ||
    reply.incomplete_details != null ||
    !isList(reply.output) ||
    !reply.output.length ||
    reply.output.length > 32
  )
    fail('OPENAI_RESPONSES_OUTPUT_INVALID');
  if (reply.model !== model)
    fail(
      !comparison && model === OPENAI_RESPONSES_MODEL
        ? 'OPENAI_RESPONSES_OUTPUT_INVALID'
        : 'OPENAI_RESPONSES_MODEL_MISMATCH'
    );
  const calls: { id: string; type: 'function'; function: { name: unknown; arguments: unknown } }[] =
      [],
    texts: string[] = [],
    reasoning: Fields[] = [];
  for (const i of reply.output) {
    // A null wire item was an indeterminate transport failure, not a known rejection.
    if (i == null) throw new TypeError('Missing response output item');
    if (!closed(i)) fail('OPENAI_RESPONSES_OUTPUT_INVALID');
    if (i.type === 'reasoning') {
      if (calls.length) fail('OPENAI_RESPONSES_REASONING_ORDER');
      reasoning.push({
        type: 'reasoning',
        id: i.id,
        summary: [],
        encrypted_content: i.encrypted_content
      });
    } else if (i.type === 'function_call') {
      if (comparison || (!publicSofr && model !== OPENAI_RESPONSES_MODEL))
        fail('OPENAI_RESPONSES_PINNED_TEXT_ONLY');
      if (publicSofr && i.name !== SOFR_TOOL) fail('PUBLIC_DATA_CALL_SCOPE');
      if (i.status !== 'completed' || !callId(i.call_id)) fail('OPENAI_RESPONSES_OUTPUT_INVALID');
      calls.push({
        id: i.call_id,
        type: 'function',
        function: { name: i.name, arguments: i.arguments }
      });
    } else if (
      i.type === 'message' &&
      i.role === 'assistant' &&
      i.status === 'completed' &&
      isList(i.content) &&
      i.content.length
    ) {
      for (const c of i.content) {
        if (!closed(c) || c.type !== 'output_text' || !bounded(c.text, TEXT_LIMIT))
          fail('OPENAI_RESPONSES_OUTPUT_INVALID');
        texts.push(c.text);
      }
    } else fail('OPENAI_RESPONSES_OUTPUT_INVALID');
  }
  if ((calls.length && texts.some((x) => x.trim())) || (!calls.length && !texts.join('').trim()))
    fail('OPENAI_RESPONSES_MIXED_OR_EMPTY');
  let verifiedReasoning: readonly ReasoningItem[] | undefined;
  if (calls.length) {
    validateOpenAIReasoning(reasoning);
    verifiedReasoning = reasoning;
  }
  const counts = closed(reply.usage) ? reply.usage : {};
  const usage = reply.usage
    ? {
        prompt_tokens: tokenCount(counts.input_tokens),
        completion_tokens: tokenCount(counts.output_tokens),
        total_tokens: tokenCount(counts.total_tokens)
      }
    : null;
  if (
    strictMaximumOutput !== undefined &&
    (!usage ||
      usage.prompt_tokens === null ||
      usage.prompt_tokens === 0 ||
      usage.completion_tokens === null ||
      usage.completion_tokens === 0 ||
      usage.completion_tokens > strictMaximumOutput ||
      usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens)
  )
    fail('OPENAI_RESPONSES_USAGE_REQUIRED');
  const proposal = normalizeChatCompletion({
    choices: [
      {
        finish_reason: calls.length ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: texts.join(''),
          ...(calls.length ? { tool_calls: calls } : {})
        }
      }
    ],
    usage
  });
  if (JSON.stringify({ proposal, reasoning }).includes(key))
    fail('OPENAI_RESPONSES_CREDENTIAL_ECHO');
  if (proposal.kind === 'calls' && verifiedReasoning?.length)
    proposal.openAIReasoning = verifiedReasoning;
  return proposal;
}

export function createOpenAIResponsesGateway({
  apiKey,
  authorization,
  maxOutputTokens,
  maxInputBytes = CHAT_REQUEST_MAX_BYTES,
  finalOnlyMaxInputBytes = maxInputBytes,
  ownerIdleTimeout = false,
  fetchImpl = globalThis.fetch,
  observeTransport,
  ownerRecentContext,
  privateReference,
  selectedImage,
  requireExactUsage,
  observeUsageShape,
  standardTier,
  pinnedTextModel,
  comparisonTextModel,
  publicSofrRun
}: ResponsesConfig = {}) {
  if (
    (selectedImage &&
      (privateReference || ownerRecentContext || authorization?.dataApproved !== true)) ||
    authorization?.providerApproved !== true ||
    !(authorization?.syntheticDataApproved === true || authorization?.dataApproved === true) ||
    authorization?.costApproved !== true
  )
    fail('OPENAI_RESPONSES_BLOCKED');
  if (
    typeof apiKey !== 'string' ||
    !apiKey ||
    /[\r\n]/.test(apiKey) ||
    (!(comparisonTextModel !== undefined && maxOutputTokens === undefined) &&
      (typeof maxOutputTokens !== 'number' ||
        !Number.isSafeInteger(maxOutputTokens) ||
        maxOutputTokens < 256 ||
        maxOutputTokens > 32768)) ||
    !Number.isSafeInteger(maxInputBytes) ||
    maxInputBytes < 1 ||
    maxInputBytes > CHAT_REQUEST_MAX_BYTES ||
    !Number.isSafeInteger(finalOnlyMaxInputBytes) ||
    finalOnlyMaxInputBytes < maxInputBytes ||
    finalOnlyMaxInputBytes > CHAT_REQUEST_MAX_BYTES
  )
    fail('OPENAI_RESPONSES_CONFIG_INVALID');
  const publicSofr = publicSofrRun !== undefined;
  if (
    publicSofr &&
    (!isPublicSofrRun(publicSofrRun) ||
      !publicSofrRun.current() ||
      authorization?.dataApproved !== true ||
      pinnedTextModel !== undefined ||
      comparisonTextModel !== undefined ||
      selectedImage ||
      privateReference ||
      ownerRecentContext ||
      standardTier)
  )
    fail('PUBLIC_DATA_PROFILE_INVALID');
  const comparison = comparisonTextModel !== undefined;
  if (
    (comparison || pinnedTextModel !== undefined) &&
    ((comparison
      ? !isComparisonModel(comparisonTextModel) || pinnedTextModel !== undefined
      : !isPinnedTextModel(pinnedTextModel)) ||
      selectedImage ||
      privateReference ||
      ownerRecentContext ||
      standardTier)
  )
    fail('OPENAI_RESPONSES_PINNED_MODEL_INVALID');
  const model = publicSofr
    ? OPENAI_ASTRA_TEXT_MODEL
    : (comparisonTextModel ?? pinnedTextModel ?? OPENAI_RESPONSES_MODEL);
  const encodeRequest = (input: GatewayInput) =>
    encode(
      publicSofr && input.messages.some((m) => m.role === 'tool')
        ? { ...input, tools: [], finalOnly: true }
        : input,
      maxOutputTokens,
      model,
      standardTier,
      selectedImage,
      comparison,
      publicSofr
    );
  let sentPublicTurns = 0;
  let admittedPromptDigest: string | undefined;
  const gateway = {
    mode: 'live' as const,
    inputBudget: Object.freeze({
      maxBytes: maxInputBytes,
      measure: (input: GatewayInput) => Buffer.byteLength(encodeRequest(input))
    }),
    ...(finalOnlyMaxInputBytes > maxInputBytes
      ? {
          finalOnlyInputBudget: Object.freeze({
            maxBytes: finalOnlyMaxInputBytes,
            measure: (input: GatewayInput) =>
              Buffer.byteLength(encodeRequest({ ...input, finalOnly: true }))
          })
        }
      : {}),
    async next({
      messages,
      tools,
      signal: callerSignal,
      reservation,
      reasoningByCall,
      finalOnly
    }: GatewayRequest): Promise<Proposal> {
      callerSignal?.throwIfAborted();
      // Local encoding failures precede transport; do not classify them as
      // unknown provider outcomes or read optional private context first.
      const input = { messages, tools, reasoningByCall, finalOnly };
      if (
        selectedImage &&
        (!reservation ||
          reservation.rootId !== reservation.runId ||
          reservation.modelOrdinal !== visualStage(input, selectedImage.receipt) ||
          (reservation.purpose && reservation.purpose !== 'main') ||
          (finalOnly && reservation.modelOrdinal !== 3))
      )
        fail('PDF_VISUAL_RESERVATION');
      const publicPhase = publicSofrRun?.phase(input);
      const firstAssistant =
        publicPhase === 2 ? messages.findIndex((m) => m.role === 'assistant') : messages.length;
      const promptDigest = publicSofrRun
        ? createHash('sha256')
            .update(JSON.stringify(messages.slice(0, firstAssistant)))
            .digest('hex')
        : undefined;
      if (publicPhase === 2 && promptDigest !== admittedPromptDigest)
        fail('PUBLIC_DATA_ORIGINAL_PROMPT_CHANGED');
      if (
        publicSofrRun &&
        (!reservation ||
          reservation.rootId !== publicSofrRun.runId ||
          reservation.runId !== publicSofrRun.runId ||
          reservation.modelOrdinal !== publicPhase ||
          (reservation.purpose && reservation.purpose !== 'main') ||
          sentPublicTurns + 1 !== publicPhase)
      )
        fail('PUBLIC_DATA_RESERVATION_INVALID');
      let body = encodeRequest(input);
      const at = Date.now();
      let response: Response | undefined;
      try {
        return await runProviderIdleTransport(
          async (signal, progress) => {
            signal?.throwIfAborted();
            const limit = finalOnly === true ? finalOnlyMaxInputBytes : maxInputBytes;
            const prefix =
              privateReference &&
              (await privateReference({
                route: {
                  provider: 'openai',
                  endpoint: OPENAI_RESPONSES_ENDPOINT,
                  model
                },
                reservation,
                signal
              }));
            signal?.throwIfAborted();
            const projected = ownerRecentContext?.({ ...input, signal, reservation });
            let accepted = messages;
            if (projected?.current()) {
              const enriched = encodeRequest({ ...input, messages: projected.messages });
              // Optional untrusted text must not break the ordinary credential or size guards.
              if (Buffer.byteLength(enriched) <= limit && !enriched.includes(apiKey)) {
                body = enriched;
                accepted = projected.messages;
              }
            }
            if (prefix?.current()) {
              const enriched = encodeRequest({
                ...input,
                messages: [...prefix.messages, ...accepted]
              });
              if (Buffer.byteLength(enriched) <= limit && !enriched.includes(apiKey))
                body = enriched;
            }
            if (body.includes(apiKey)) fail('OPENAI_RESPONSES_CREDENTIAL_ECHO');
            if (
              Buffer.byteLength(body) >
              (finalOnly === true ? finalOnlyMaxInputBytes : maxInputBytes)
            )
              fail('PROVIDER_INPUT_BYTE_LIMIT');
            if (publicSofrRun) {
              if (!publicSofrRun.current() || sentPublicTurns + 1 !== publicPhase)
                fail('PUBLIC_DATA_RESERVATION_INVALID');
              if (publicPhase === 1) admittedPromptDigest = promptDigest;
              sentPublicTurns++;
            }
            response = await fetchImpl(
              new URL(OPENAI_RESPONSES_ENDPOINT),
              {
                method: 'POST',
                redirect: 'error',
                signal,
                headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
                body
              },
              reservation
            );
            signal?.throwIfAborted();
            progress();
            if (!response.ok) fail('OPENAI_RESPONSES_HTTP_' + response.status);
            if (
              !/^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type') ?? '')
            )
              fail('OPENAI_RESPONSES_CONTENT_TYPE');
            const reader = response.body?.getReader();
            if (!reader) fail('OPENAI_RESPONSES_OUTPUT_INVALID');
            const chunks = [];
            let size = 0;
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                signal?.throwIfAborted();
                if (value.some((b) => ![9, 10, 13, 32].includes(b))) progress();
                if ((size += value.byteLength) > DEFAULT_PROVIDER_RESPONSE_BYTES) {
                  await reader.cancel();
                  fail('PROVIDER_RESPONSE_TOO_LARGE');
                }
                chunks.push(value);
              }
            } finally {
              reader.releaseLock();
            }
            signal?.throwIfAborted();
            let reply: unknown;
            try {
              reply = JSON.parse(
                new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
              );
            } catch {
              fail('OPENAI_RESPONSES_OUTPUT_INVALID');
            }
            if (standardTier && (!closed(reply) || reply.service_tier !== 'default'))
              fail('OPENAI_RESPONSES_SERVICE_TIER_REQUIRED');
            const decoded = project(
              reply,
              apiKey,
              model,
              requireExactUsage ? maxOutputTokens : undefined,
              comparison,
              publicSofr
            );
            if (publicSofrRun) {
              if (
                !publicSofrRun.current() ||
                (publicPhase === 2 && decoded.kind !== 'final') ||
                (publicPhase === 1 &&
                  (decoded.kind !== 'calls' ||
                    decoded.calls.length !== 1 ||
                    decoded.calls[0]?.name !== SOFR_TOOL ||
                    Object.keys(decoded.calls[0].arguments).length !== 1 ||
                    decoded.calls[0].arguments.on !== publicSofrRun.requestedOn))
              )
                fail('PUBLIC_DATA_CALL_SCOPE');
            }
            // Admission consumes usage by identity of the returned proposal.
            const proposal = selectedImage
              ? checkVisualProposal(selectedImage.receipt, reservation!.modelOrdinal, decoded)
              : decoded;
            captureProviderUsage(proposal, reservation, 'responses', model, proposal.usage);
            try {
              observeUsageShape?.(
                usageDiagnostic(
                  reply,
                  proposal.usage,
                  reservation?.modelOrdinal,
                  comparison ? body : undefined
                )
              );
            } catch {}
            try {
              observeTransport?.({
                type: 'model-transport',
                model,
                ordinal: reservation?.modelOrdinal,
                at,
                end: Date.now(),
                status: 'responded',
                usage: proposal.usage
              });
            } catch {}
            return proposal;
          },
          callerSignal,
          ownerIdleTimeout
        );
      } catch (error) {
        if (isProviderIdleTransport(error)) throw error;
        const code =
          closed(error) &&
          typeof error.code === 'string' &&
          /^(OPENAI_RESPONSES_[A-Z0-9_]+|PROVIDER_(INPUT_BYTE_LIMIT|RESPONSE_TOO_LARGE|PROTOCOL_INVALID))$/.test(
            error.code
          )
            ? error.code
            : 'OPENAI_RESPONSES_OUTCOME_UNKNOWN';
        try {
          observeTransport?.({
            type: 'model-transport',
            model,
            ordinal: reservation?.modelOrdinal,
            at,
            end: Date.now(),
            status: response ? 'response-error' : 'unknown',
            code
          });
        } catch {}
        fail(code);
      }
    }
  };
  nativeGateways.add(gateway);
  return Object.freeze(gateway);
}
