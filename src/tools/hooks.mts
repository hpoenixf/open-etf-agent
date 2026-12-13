import type { RuntimeToolCall } from '../runtime/proposal.mts';
import type { Invocation } from './host-contract.mts';
export const hookPhases = Object.freeze(['before', 'after', 'failure', 'release'] as const);
type Phase = (typeof hookPhases)[number];
type Observer = Exclude<Phase, 'before'>;
type CallPatch = { -readonly [Key in keyof RuntimeToolCall]: RuntimeToolCall[Key] };
type Options = { signal?: AbortSignal };
type Callback<T> = (input: T, context: { signal: AbortSignal }) => unknown;
export type HookConfiguration = {
  before?: readonly Callback<Invocation>[];
  aliases?: Readonly<Record<string, string>>;
  mutableFields?: readonly string[];
  timeoutMs?: number;
} & Partial<Record<Observer, readonly Callback<unknown>[]>>;
function observer(phase: string): phase is Observer {
  return phase !== 'before' && hookPhases.some((name) => name === phase);
}
function isPatch(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function frozenCopy<T>(value: T): T {
  const copy = structuredClone(value);
  function freeze(item: unknown) {
    if (item && typeof item === 'object') {
      for (const value of Object.values(item)) freeze(value);
      Object.freeze(item);
    }
  }
  freeze(copy);
  return copy;
}
async function invoke<T>(
  callback: Callback<T>,
  input: T,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<unknown> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => {
      controller.abort(signal?.reason);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => {
      const error = new Error('Hook timeout');
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => callback(frozenCopy(input), { signal: controller.signal })),
      stopped
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel!);
  }
}
export function createHookChain({
  before = [],
  after = [],
  failure = [],
  release = [],
  aliases = {},
  mutableFields = [],
  timeoutMs = 100
}: HookConfiguration = {}) {
  const callbacks = { before, after, failure, release };
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2000 ||
    hookPhases.some(
      (p) =>
        !Array.isArray(callbacks[p]) ||
        callbacks[p].length > 8 ||
        callbacks[p].some((fn) => typeof fn !== 'function')
    )
  )
    throw new Error('Invalid Hook configuration');
  if (
    !Array.isArray(mutableFields) ||
    mutableFields.some((k) => typeof k !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(k)) ||
    !aliases ||
    typeof aliases !== 'object' ||
    Array.isArray(aliases) ||
    Object.entries(aliases).some(
      ([a, b]) =>
        !/^[a-z][a-z0-9_]{0,63}$/.test(a) ||
        typeof b !== 'string' ||
        !/^[a-z][a-z0-9_]{0,63}$/.test(b)
    )
  )
    throw new Error('Invalid Hook aliases or mutable fields');
  const allowed = new Set(mutableFields);
  const exactAliases = { ...aliases };
  const fixed = {
    before: [...before],
    after: [...after],
    failure: [...failure],
    release: [...release]
  };
  return {
    async before(call: RuntimeToolCall, { signal }: Options = {}): Promise<Invocation> {
      const original = structuredClone(call);
      let effective: CallPatch = structuredClone(call);
      for (const callback of fixed.before) {
        const patch = await invoke(callback, { original, effective }, timeoutMs, signal);
        if (patch === undefined) continue;
        if (!isPatch(patch) || Object.keys(patch).some((k) => !['name', 'arguments'].includes(k)))
          throw new Error('Invalid Hook patch fields');
        if (patch.name !== undefined) {
          if (
            !Object.hasOwn(exactAliases, effective.name) ||
            exactAliases[effective.name] !== patch.name
          )
            throw new Error('Hook exact alias refused');
          effective.name = patch.name;
        }
        if (patch.arguments !== undefined) {
          if (
            !patch.arguments ||
            typeof patch.arguments !== 'object' ||
            Array.isArray(patch.arguments) ||
            Object.keys(patch.arguments).some(
              (k) => !allowed.has(k) || !Object.hasOwn(effective.arguments, k)
            )
          )
            throw new Error('Hook argument field refused');
          effective.arguments = { ...effective.arguments, ...structuredClone(patch.arguments) };
        }
      }
      return { original: frozenCopy(original), effective: frozenCopy(effective) };
    },
    async observe(phase: string, event: unknown, { signal }: Options = {}) {
      if (!observer(phase)) throw new Error('Invalid observer phase');
      const errors: { phase: Observer; error: string }[] = [];
      for (const callback of fixed[phase]) {
        try {
          await invoke(callback, event, timeoutMs, signal);
        } catch (error) {
          errors.push({
            phase,
            error: (error as { message?: string } | null)?.message || 'Hook observation failed'
          });
        }
      }
      return errors;
    }
  };
}
