import { validateSource } from '../artifacts/source.mts';
import { ORIGINAL_READ_CORRECTION } from './run-control.mts';
type Fields = Record<string, unknown>;
type Awaitable<T> = T | PromiseLike<T>;
type ControlProof = {
  schemaVersion?: unknown;
  code?: unknown;
  repairable?: unknown;
  requestHash?: unknown;
};
type ToolResult = Fields & {
  callId?: unknown;
  status?: unknown;
  value?: unknown;
  validation?: ControlProof | null;
};
type Call = Fields & { id: string; arguments?: Fields | null };
type ContextMessage = Fields & {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content?: unknown;
  calls?: readonly Call[] | null;
  callId?: unknown;
  result?: ToolResult | null;
};
type History = readonly ContextMessage[];
type ResultPair = ContextMessage & {
  role: 'tool';
  callId: string;
  result: ToolResult & { callId: string; status: string };
};
type SourceReference = Fields & { resultRef: string };
type ObservedCapacity = Readonly<{
  schemaVersion: 'context-fit@1';
  beforeBytes: number;
  afterBytes: number;
  softProjectedResults: number;
}>;
export type ContextProjectionOptions = {
  messages: History;
  maxBytes: number;
  lookupSource: (sourceId: string) => Awaitable<SourceReference | null | undefined>;
  additionalBudget?: { maxBytes: number; measure: (messages: History) => number };
  projectOwnedResult?: (call: Call | undefined, result: ToolResult) => Awaitable<unknown>;
  projectOwnedCall?: (
    call: Call | undefined,
    result: ToolResult
  ) => Awaitable<Call | null | undefined>;
  olderReadBytes?: number;
  onFit?: (fact: ObservedCapacity) => unknown;
  allowUnfitted?: boolean;
};
type CapacityOptions = {
  messages?: unknown;
  tools?: unknown;
  maxBytes?: number;
  inputBudget?: {
    maxBytes: number;
    measure: (input: Readonly<{ messages: unknown; tools: unknown }>) => number;
  };
};
type MeasuredCapacity = { rawBytes: number; encodedBytes: number | null };

const isRecord = (value: unknown): value is Fields => value !== null && typeof value === 'object';
const safeInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  !!value && typeof (value as { then?: unknown }).then === 'function';
const resultRefOf = (value: unknown): unknown =>
  (value as { resultRef?: unknown } | null | undefined)?.resultRef;
const proofVersions = new Set<unknown>([
  'builtin-report-reference-validation@1',
  'specialist-group-refusal@1',
  ORIGINAL_READ_CORRECTION
]);

function fail(message: string): never {
  throw new Error(message);
}
const citationAdvice =
  'The report text contains a numbered citation without an acquired source or registered calculation. Every literal numbered marker is checked, including examples and statements that a citation was not used. Remove or correct unsupported markers in text. Keep already-valid sourceIds unchanged: documentId is not sourceId; do not remove its version/page suffix or replace it with a resultRef. This explanation does not grant another attempt or change the Host correction limit.';
export function projectControlProofs<T extends History>(messages: T): T {
  const projected = structuredClone(messages);
  for (const m of projected)
    if (m.role === 'tool' && proofVersions.has(m.result?.validation?.schemaVersion)) {
      // Recognizing the proof version required both optional records.
      const result = m.result as ToolResult;
      const v = result.validation as ControlProof;
      // Model-facing explanation only. The persisted proof and its private basis
      // remain unchanged; only the original Host/Runtime decides correction scope.
      if (
        v.schemaVersion === 'builtin-report-reference-validation@1' &&
        v.code === 'REPORT_CITATION_OUT_OF_RANGE' &&
        v.repairable === true &&
        result.error === v.code &&
        m.callId === result.callId &&
        result.status === 'rejected' &&
        result.dispatched === false
      )
        result.repairAdvice = citationAdvice;
      if (
        m === projected.at(-1) &&
        v.schemaVersion === ORIGINAL_READ_CORRECTION &&
        v.code === 'READ_RESULT_ORIGINAL_SELECTION' &&
        v.repairable === true &&
        result.error === v.code &&
        m.callId === result.callId &&
        result.status === 'rejected' &&
        result.dispatched === false
      ) {
        result.repairAdvice =
          'Reissue only read_result with the same resultRef and omit selection. Original sources can only be reread as a whole.';
      }
      result.validation = {
        schemaVersion: v.schemaVersion,
        code: v.code,
        repairable: v.repairable,
        requestHash: v.requestHash
      };
    }
  return projected;
}
export function projectContext(options: ContextProjectionOptions): Promise<History>;
export async function projectContext({
  messages,
  maxBytes,
  lookupSource,
  additionalBudget,
  projectOwnedResult,
  projectOwnedCall,
  olderReadBytes,
  onFit,
  allowUnfitted = false
}: Partial<ContextProjectionOptions> = {}): Promise<History> {
  if (
    !Array.isArray(messages) ||
    !messages.length ||
    messages[0].role !== 'user' ||
    !safeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > 1048576 ||
    typeof lookupSource !== 'function'
  )
    fail('Invalid context budget/configuration');
  if (
    additionalBudget !== undefined &&
    (!Number.isSafeInteger(additionalBudget?.maxBytes) ||
      additionalBudget.maxBytes < 1 ||
      typeof additionalBudget.measure !== 'function')
  )
    fail('Invalid encoded context budget');
  if (
    olderReadBytes !== undefined &&
    (!Number.isSafeInteger(olderReadBytes) || olderReadBytes < 1 || olderReadBytes > 1048576)
  )
    fail('Invalid context working-set target');
  if (typeof allowUnfitted !== 'boolean') fail('Invalid context fitting mode');
  if (onFit !== undefined && typeof onFit !== 'function') fail('Invalid context observation');
  const originalHistory: History = messages;
  const projected = projectControlProofs(originalHistory);
  const beforeBytes = Buffer.byteLength(JSON.stringify(projected));
  let softProjectedResults = 0;
  const finish = (): History => {
    const fact: ObservedCapacity = {
      schemaVersion: 'context-fit@1',
      beforeBytes,
      afterBytes: Buffer.byteLength(JSON.stringify(projected)),
      softProjectedResults
    };
    try {
      const pending = onFit?.(Object.freeze(fact));
      if (isThenable(pending)) Promise.resolve(pending).catch(() => {});
    } catch {}
    return projected;
  };
  const groups: number[][] = [];
  const used = new Set<string>();
  for (let i = 0; i < projected.length; i++) {
    const message = projected[i];
    if (message.role === 'tool') fail('Unpaired tool group');
    if (message.role === 'assistant' && message.calls) {
      if (!Array.isArray(message.calls) || !message.calls.length) fail('Invalid call group');
      const indices: number[] = [];
      for (const call of message.calls) {
        if (!call || typeof call.id !== 'string' || used.has(call.id)) fail('Duplicate call pair');
        used.add(call.id);
        const index = ++i;
        const result = projected[index];
        if (
          !result ||
          result.role !== 'tool' ||
          result.callId !== call.id ||
          result.result?.callId !== call.id ||
          typeof result.result?.status !== 'string'
        )
          fail('Incomplete or invalid settled call pair group');
        indices.push(index);
      }
      groups.push(indices);
    } else if (
      (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'system') ||
      typeof message.content !== 'string'
    )
      fail('Invalid context message');
  }
  const limit: number = maxBytes;
  const fits = () => {
    if (Buffer.byteLength(JSON.stringify(projected)) > limit) return false;
    if (!additionalBudget) return true;
    const size = additionalBudget.measure(structuredClone(projected));
    if (!Number.isSafeInteger(size) || size < 0) fail('Invalid encoded context measurement');
    return size <= additionalBudget.maxBytes;
  };

  const resolveSource = lookupSource;
  async function replace(value: unknown): Promise<unknown> {
    if (!isRecord(value)) return value;
    if (
      typeof value.sourceId === 'string' &&
      typeof value.text === 'string' &&
      typeof value.resultRef === 'string' &&
      /^result:sha256:[a-f0-9]{64}$/.test(value.resultRef)
    ) {
      const source: Fields = validateSource(value);
      const ref = await resolveSource(value.sourceId);
      if (!ref) return value;
      if (
        ref.resultRef !== value.resultRef ||
        ['sourceId', 'documentId', 'name', 'version', 'page', 'sha256', 'mediaType'].some(
          (key) => source[key] !== ref[key]
        )
      )
        fail('Context source identity mismatch');
      return {
        ...ref,
        kind: 'stored-source-ref',
        ...(value.mcp ? { acquisition: structuredClone(value.mcp) } : {}),
        readWith: { name: 'read_result', arguments: { resultRef: ref.resultRef } }
      };
    }
    if (Array.isArray(value.sources))
      return { ...value, sources: await Promise.all(value.sources.map(replace)) };
    return value;
  }
  // Advisory residency only: never remove a message or touch the newest two groups.
  // Failed/unbound/opaque results do not drive unrelated valid reads out.
  if (olderReadBytes !== undefined) {
    const candidates: { index: number; value: unknown; before: number; after: number }[] = [];
    for (const group of groups.slice(0, -2))
      for (const index of group) {
        const original = originalHistory[index] as ResultPair,
          call = originalHistory
            .flatMap((m) => m.calls ?? [])
            .find((c) => c.id === original.callId);
        if (call?.name !== 'read_result' || original.result.status !== 'succeeded') continue;
        const owned = projectOwnedResult
          ? await projectOwnedResult(structuredClone(call), structuredClone(original.result))
          : null;
        if (!owned && call.arguments?.resultRef !== resultRefOf(original.result.value)) continue;
        const value = await replace(owned ?? structuredClone(original.result.value));
        const before = Buffer.byteLength(JSON.stringify(original.result.value)),
          after = Buffer.byteLength(JSON.stringify(value));
        if (after < before) candidates.push({ index, value, before, after });
      }
    let retained = candidates.reduce((n, c) => n + c.before, 0);
    for (const c of candidates) {
      if (retained <= olderReadBytes) break;
      const pair = projected[c.index] as ResultPair;
      const original = pair.result.value;
      const before = additionalBudget?.measure(structuredClone(projected));
      pair.result.value = c.value;
      const after = additionalBudget?.measure(structuredClone(projected));
      if (additionalBudget) {
        if (!safeInteger(before) || before < 0 || !safeInteger(after) || after < 0)
          fail('Invalid encoded context measurement');
        if (after > before) {
          pair.result.value = original;
          continue;
        }
      }
      retained -= c.before - c.after;
      softProjectedResults++;
    }
  }
  if (fits()) return finish();
  for (const group of projectOwnedResult ? groups : groups.slice(0, -1)) {
    for (const index of group) {
      const pair = projected[index] as ResultPair; // Validated above.
      if (pair.result.status === 'succeeded') {
        const original = originalHistory[index] as ResultPair,
          call = originalHistory
            .flatMap((m) => m.calls ?? [])
            .find((c) => c.id === original.callId);
        // A requested latest page must actually reach the model. Do not return a
        // same-selection reference that invites an endless reread cycle.
        if (group === groups.at(-1) && call?.name === 'read_result') continue;
        const owned = projectOwnedResult
          ? await projectOwnedResult(structuredClone(call), structuredClone(original.result))
          : null;
        pair.result.value = await replace(owned ?? pair.result.value);
      }
    }
    if (fits()) return finish();
  }
  if (projectOwnedCall)
    for (const group of groups) {
      for (const index of group) {
        const original = originalHistory[index] as ResultPair,
          call = originalHistory
            .flatMap((m) => m.calls ?? [])
            .find((c) => c.id === original.callId);
        const owned = await projectOwnedCall(
          structuredClone(call),
          structuredClone(original.result)
        );
        if (owned) {
          // A Host-approved projection must refer back to the actual paired call.
          const matched = call as Call;
          const assistant = projected.find((m) =>
            m.calls?.some((c) => c.id === matched.id)
          ) as ContextMessage & { calls: Call[] };
          assistant.calls = assistant.calls.map((c) => (c.id === matched.id ? owned : c));
        }
      }
      if (fits()) return finish();
    }
  if (allowUnfitted) return projected; // Only for pressure inspection; caller must guard reservation.
  throw Object.assign(
    new Error(
      'Context byte budget cannot retain mandatory original question/tool identities; narrow the requested page selection or use a larger authorized context budget'
    ),
    { code: 'CONTEXT_CAPACITY_EXCEEDED' }
  );
}

// Recheck the final selected envelope before reservation, including recovered inputs.
export function assertContextCapacity({
  messages,
  tools,
  maxBytes,
  inputBudget
}: CapacityOptions = {}): MeasuredCapacity {
  if (maxBytes !== undefined && (!safeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1048576))
    throw new Error('Invalid context byte limit');
  if (
    inputBudget !== undefined &&
    (!Number.isSafeInteger(inputBudget?.maxBytes) ||
      inputBudget.maxBytes < 1 ||
      typeof inputBudget.measure !== 'function')
  )
    throw new Error('Invalid encoded context budget');
  const raw = Buffer.byteLength(JSON.stringify(messages));
  const encoded = inputBudget?.measure({
    messages: structuredClone(messages),
    tools: structuredClone(tools)
  });
  if (inputBudget && (!safeInteger(encoded) || encoded < 0))
    throw new Error('Invalid encoded context measurement');
  if (
    (maxBytes !== undefined && raw > maxBytes) ||
    (inputBudget && (encoded as number) > inputBudget.maxBytes)
  )
    throw Object.assign(
      new Error('Final context exceeds the selected byte envelope before model reservation'),
      { code: 'CONTEXT_CAPACITY_EXCEEDED' }
    );
  return { rawBytes: raw, encodedBytes: encoded ?? null };
}
