import type { FileHandle } from 'node:fs/promises';

type Awaitable<T> = T | PromiseLike<T>;
type Scope = { workspaceId: string; conversationId: string };
type PreviewContext = Scope & { id: string; createdAt: number };
export type ActionDraft<Card = unknown> = Scope & {
  schemaVersion: 'action-confirmation@1';
  id: string;
  adapterId: string;
  createdAt: number;
  expiresAt: number;
  ttlMs: number;
  intentHash: string;
  card: Card;
  revision: string;
};
export type ActionAdapter<Intent, Card, Result> = {
  id: string;
  preview(intent: Intent, context: PreviewContext): Awaitable<Card | null | undefined>;
  execute(draft: ActionDraft<Card>): Awaitable<Result>;
  lookup?(draft: ActionDraft<Card>): Awaitable<unknown>;
  rejectionCode?(error: unknown): unknown;
};
type ActionOptions<Intent, Card, Result> = Scope & {
  directory: string;
  adapter: ActionAdapter<Intent, Card, Result>;
  clock?: () => number;
};
type Choice = 'confirm' | 'cancel' | 'expired';
type Decision = { revision: string; choice: Choice };
type Outcome<Result> =
  { state: 'executed'; result: Result } | { state: 'failed'; code: string } | { state: 'expired' };
type Recorded<T> = { value: T; won: true } | { value: unknown; won: false };
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const fileCode = (e: unknown) => (e as { code?: string } | null)?.code;

import { constants, open } from 'node:fs/promises';
import { join } from 'node:path';
import { responseCanonical, responseHash, responseId } from '../human/response.mts';
import { ensureSafeDirectory, publishImmutable, safeDirectory } from '../storage-files.mjs';

const MAX_BYTES = 64 * 1024;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const digest = (value: unknown) => responseHash(responseCanonical(value));

function boundedJson(value: unknown) {
  const text = responseCanonical(value);
  if (!text || Buffer.byteLength(text) > MAX_BYTES) fail('ACTION_RECORD_TOO_LARGE');
  return text;
}

async function readRecord(directory: string, name: string): Promise<unknown> {
  let file: FileHandle | undefined;
  try {
    await safeDirectory(directory);
    file = await open(
      join(directory, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) fail('ACTION_RECORD_INVALID');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) fail('ACTION_RECORD_INVALID');
      offset += bytesRead;
    }
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
  } catch (error) {
    if (fileCode(error) === 'ENOENT') return null;
    throw error;
  } finally {
    await file?.close();
  }
}

// The hard-link winner owns the decision even if it dies before it can record
// the effect. A losing process can recover only through a read-only native receipt.
async function firstRecord<T>(directory: string, name: string, value: T): Promise<Recorded<T>> {
  try {
    await publishImmutable(directory, name, boundedJson(value));
    return { value, won: true };
  } catch (error) {
    if (fileCode(error) !== 'EEXIST') throw error;
    const prior = await readRecord(directory, name);
    if (!prior) fail('ACTION_RECORD_INVALID');
    return { value: prior, won: false };
  }
}

// The trusted host supplies its identity, an existing intent/card producer and
// its existing operation executor. The decision API takes no operation arguments.
export function createActionConfirmations<Intent, Card, Result>({
  directory,
  workspaceId,
  conversationId,
  adapter,
  clock = Date.now
}: ActionOptions<Intent, Card, Result>) {
  if (
    typeof directory !== 'string' ||
    !directory ||
    typeof clock !== 'function' ||
    typeof adapter?.preview !== 'function' ||
    typeof adapter.execute !== 'function' ||
    (adapter.lookup !== undefined && typeof adapter.lookup !== 'function') ||
    (adapter.rejectionCode !== undefined && typeof adapter.rejectionCode !== 'function')
  )
    fail('ACTION_ADAPTER_INVALID');
  responseId(workspaceId);
  responseId(conversationId);
  responseId(adapter.id);
  const scope = { workspaceId, conversationId };
  const location = (id: unknown) =>
    join(directory, 'action-confirmations', digest([workspaceId, conversationId, responseId(id)]));
  const now = () => {
    const time = clock();
    if (!Number.isSafeInteger(time) || time < 0) fail('ACTION_CLOCK_INVALID');
    return time;
  };

  async function draftFor(id: string): Promise<ActionDraft<Card>> {
    const draft = await readRecord(location(id), 'draft.json');
    if (!draft) fail('ACTION_DRAFT_NOT_FOUND');
    if (!record(draft)) fail('ACTION_DRAFT_MISMATCH');
    const { revision, ...body } = draft;
    if (
      digest(body) !== revision ||
      body.schemaVersion !== 'action-confirmation@1' ||
      typeof body.createdAt !== 'number' ||
      !Number.isSafeInteger(body.createdAt) ||
      typeof body.expiresAt !== 'number' ||
      !Number.isSafeInteger(body.expiresAt) ||
      typeof body.ttlMs !== 'number' ||
      !Number.isSafeInteger(body.ttlMs) ||
      typeof body.intentHash !== 'string' ||
      !Object.hasOwn(body, 'card') ||
      body.id !== id ||
      body.workspaceId !== workspaceId ||
      body.conversationId !== conversationId ||
      body.adapterId !== adapter.id
    )
      fail('ACTION_DRAFT_MISMATCH');
    // The scoped, revision-bound card came from this adapter and remains JSON.
    return draft as ActionDraft<Card>;
  }

  async function recordOutcome<Effect>(path: string, revision: string, outcome: Outcome<Effect>) {
    const result = { revision, outcome };
    const entry = await firstRecord(path, 'outcome.json', result);
    if (digest(entry.value) !== digest(result)) fail('ACTION_OUTCOME_MISMATCH');
    return result;
  }

  async function view(draft: ActionDraft<Card>) {
    const path = location(draft.id);
    const { revision } = draft;
    let decision = await readRecord(path, 'decision.json');
    if (!decision && now() >= draft.expiresAt) {
      decision = (await firstRecord(path, 'decision.json', { revision, choice: 'expired' })).value;
    }
    if (!decision) return { ...draft, state: 'draft' };
    if (
      !record(decision) ||
      decision.revision !== revision ||
      (decision.choice !== 'confirm' &&
        decision.choice !== 'cancel' &&
        decision.choice !== 'expired')
    ) {
      fail('ACTION_DECISION_MISMATCH');
    }
    if (decision.choice !== 'confirm')
      return { ...draft, state: decision.choice === 'cancel' ? 'cancelled' : 'expired' };

    let result = await readRecord(path, 'outcome.json');
    if (!result && adapter.lookup) {
      let receipt;
      try {
        receipt = await adapter.lookup(draft);
      } catch {
        return { ...draft, state: 'execution-unconfirmed', recovery: 'native-read-unavailable' };
      }
      if (receipt != null) {
        if (
          !record(receipt) ||
          receipt.revision !== revision ||
          !Object.hasOwn(receipt, 'result') ||
          receipt.result == null
        ) {
          fail('ACTION_EXECUTION_RECEIPT_MISMATCH');
        }
        result = await recordOutcome(path, revision, { state: 'executed', result: receipt.result });
      }
    }
    if (!result) return { ...draft, state: 'execution-unconfirmed' };
    if (
      !record(result) ||
      result.revision !== revision ||
      !record(result.outcome) ||
      (result.outcome.state !== 'executed' &&
        result.outcome.state !== 'failed' &&
        result.outcome.state !== 'expired')
    )
      fail('ACTION_OUTCOME_MISMATCH');
    return { ...draft, ...result.outcome, state: result.outcome.state };
  }

  return {
    async propose({
      id: requested,
      intent,
      ttlMs = 900_000
    }: {
      id: unknown;
      intent: Intent;
      ttlMs?: number;
    }) {
      const id = responseId(requested);
      const path = location(id);
      if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) fail('ACTION_EXPIRY_INVALID');
      const frozenIntent = JSON.parse(boundedJson(intent)) as Intent;
      const intentHash = digest(frozenIntent);
      // Relative-time cards must retain the original preview and deadline when
      // the same creating request is retried after an interrupted response.
      const previous = await readRecord(path, 'draft.json');
      if (previous) {
        const existing = await draftFor(id);
        if (existing.intentHash !== intentHash || existing.ttlMs !== ttlMs)
          fail('ACTION_DRAFT_CONFLICT');
        return view(existing);
      }
      const createdAt = now();
      const expiresAt = createdAt + ttlMs;
      if (!Number.isSafeInteger(expiresAt)) fail('ACTION_EXPIRY_INVALID');
      const preview = await adapter.preview(frozenIntent, { ...scope, id, createdAt });
      if (preview == null) fail('ACTION_INTENT_UNSUPPORTED');
      const card = JSON.parse(boundedJson(preview)) as Card;
      const body = {
        schemaVersion: 'action-confirmation@1' as const,
        ...scope,
        id,
        adapterId: adapter.id,
        createdAt,
        expiresAt,
        ttlMs,
        intentHash,
        card
      };
      await ensureSafeDirectory(path);
      await firstRecord(path, 'draft.json', { ...body, revision: digest(body) });
      const draft = await draftFor(id);
      if (draft.intentHash !== intentHash || draft.ttlMs !== ttlMs) fail('ACTION_DRAFT_CONFLICT');
      return view(draft);
    },

    async inspect(id: unknown) {
      return view(await draftFor(responseId(id)));
    },

    async decide(input: unknown) {
      if (
        !record(input) ||
        Object.keys(input).sort().join(',') !== 'choice,id,revision' ||
        (input.choice !== 'confirm' && input.choice !== 'cancel')
      )
        fail('ACTION_EXPLICIT_DECISION_REQUIRED');
      const id = responseId(input.id);
      const { revision, choice } = input;
      const path = location(id);
      const draft = await draftFor(id);
      if (draft.revision !== revision) fail('ACTION_STALE_REVISION');
      const decision = await firstRecord<Decision>(path, 'decision.json', {
        revision,
        choice: now() >= draft.expiresAt ? 'expired' : choice
      });
      if (decision.won && decision.value.choice === 'confirm') {
        // The decision write itself may have crossed the deadline.
        if (now() >= draft.expiresAt) await recordOutcome(path, revision, { state: 'expired' });
        else {
          let result;
          try {
            result = await adapter.execute(draft);
          } catch (error) {
            const code = adapter.rejectionCode?.(error);
            if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(code)) {
              await recordOutcome(path, revision, { state: 'failed', code });
            }
            return view(draft);
          }
          if (result == null) fail('ACTION_RESULT_REQUIRED');
          await recordOutcome(path, revision, { state: 'executed', result });
        }
      }
      return view(draft);
    }
  };
}
