import { sha256 } from '../artifacts/source.mts';

type Fields = Record<string, unknown>;
export type MemoryIdentity = Readonly<{ libraryId: string; id: string }>;
type Current =
  | { libraryId?: unknown; id?: unknown; active?: unknown; revision?: unknown; sha256?: unknown }
  | null
  | undefined;
type Lookup = (ref: MemoryIdentity) => Current | PromiseLike<Current>;
type Call = { id: string; arguments?: Fields | null };
type Result = {
  callId?: unknown;
  status?: unknown;
  original?: Call;
  effective?: Call;
  value?: unknown;
  memoryTextProjected?: boolean;
};
type Message = { role: string; calls?: readonly Call[] | null; result?: unknown; callId?: unknown };
const fields = (value: unknown): value is Fields => !!value && typeof value === 'object';
// Preserve the caller's envelope; only edit a clone's typed receipt projections.
export async function projectMemory<T extends readonly Message[]>(options: {
  messages: T | undefined;
  lookupState: Lookup;
}): Promise<T> {
  const { messages, lookupState } = options ?? {};
  if (!Array.isArray(messages) || typeof lookupState !== 'function')
    throw new Error('Invalid Memory projection configuration');
  const projected: T = structuredClone(messages);
  const stateCache = new Map<string, Current>();
  async function active(ref: unknown) {
    if (
      !fields(ref) ||
      typeof ref.libraryId !== 'string' ||
      typeof ref.id !== 'string' ||
      typeof ref.revision !== 'number' ||
      !Number.isSafeInteger(ref.revision) ||
      ref.revision < 1
    )
      return false;
    const key = JSON.stringify([ref.libraryId, ref.id]);
    if (!stateCache.has(key))
      stateCache.set(key, await lookupState({ libraryId: ref.libraryId, id: ref.id }));
    const state = stateCache.get(key);
    return (
      !!state &&
      state.libraryId === ref.libraryId &&
      state.id === ref.id &&
      state.active === true &&
      state.revision === ref.revision &&
      (ref.sha256 === undefined || state.sha256 === ref.sha256)
    );
  }
  const marker = (value: Fields) => ({
    kind: 'unavailable-memory-projection',
    libraryId: value.libraryId,
    id: value.id,
    revision: value.revision,
    reason: 'forgotten, superseded or unavailable; original history retained'
  });
  async function transform(value: unknown): Promise<unknown> {
    if (!fields(value)) return value;
    if (value.kind === 'memory-entry') {
      if (
        typeof value.text !== 'string' ||
        sha256(value.text) !== value.sha256 ||
        !(await active(value))
      )
        return marker(value);
      return value;
    }
    if (value.kind === 'derived-working-note') {
      if (!Array.isArray(value.memoryRefs)) throw new Error('Invalid note Memory dependencies');
      for (const ref of value.memoryRefs)
        if (!(await active(ref)))
          return {
            kind: 'unavailable-derived-note',
            resultRef: value.resultRef,
            sourceRefs: value.sourceRefs || [],
            memoryRefs: value.memoryRefs,
            reason: 'Memory dependency forgotten or superseded'
          };
    }
    if (Array.isArray(value)) return Promise.all(value.map(transform));
    for (const key of Object.keys(value)) value[key] = await transform(value[key]);
    return value;
  }
  // Redact typed write arguments using the paired, actually acknowledged receipt.
  for (let i = 0; i < projected.length; i++) {
    const message = projected[i];
    if (message.role !== 'assistant' || !Array.isArray(message.calls)) continue;
    for (let n = 0; n < message.calls.length; n++) {
      const call: Call = message.calls[n];
      const paired = projected[i + n + 1];
      const result = paired?.result as Result | null | undefined;
      if (
        !paired ||
        paired.role !== 'tool' ||
        paired.callId !== call.id ||
        !result ||
        result.callId !== call.id
      )
        throw new Error('Invalid settled Memory call pair');
      const receipt = result.value;
      if (
        result.status === 'succeeded' &&
        fields(receipt) &&
        receipt.kind === 'memory-write-receipt' &&
        typeof receipt.operation === 'string' &&
        ['saved', 'revised'].includes(receipt.operation) &&
        !(await active(receipt))
      ) {
        for (const identity of [call, result.original, result.effective]) {
          if (!identity) continue;
          if (identity.id !== call.id) throw new Error('Invalid Memory write observation identity');
          if (
            identity.arguments &&
            typeof identity.arguments === 'object' &&
            Object.hasOwn(identity.arguments, 'text')
          )
            identity.arguments.text = '[projected redaction: forgotten or superseded Memory text]';
        }
        result.memoryTextProjected = true;
      }
    }
  }
  // Assistant call arguments are handled only through acknowledged pairs above;
  // recursively filter typed tool payloads and derived projection messages.
  for (const message of projected)
    if (message.role === 'tool') message.result = await transform(message.result);
  return projected;
}
