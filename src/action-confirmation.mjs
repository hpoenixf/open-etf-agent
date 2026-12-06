import { constants, open } from 'node:fs/promises';
import { join } from 'node:path';
import { responseCanonical, responseHash, responseId } from './human-response.mjs';
import { ensureSafeDirectory, publishImmutable, safeDirectory } from './storage-files.mjs';

const MAX_BYTES = 64 * 1024;
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const digest = (value) => responseHash(responseCanonical(value));

function boundedJson(value) {
  const text = responseCanonical(value);
  if (!text || Buffer.byteLength(text) > MAX_BYTES) fail('ACTION_RECORD_TOO_LARGE');
  return text;
}

async function readRecord(directory, name) {
  let file;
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
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally {
    await file?.close();
  }
}

// The hard-link winner owns the decision even if it dies before it can record
// the effect. A losing process can recover only through a read-only native receipt.
async function firstRecord(directory, name, value) {
  try {
    await publishImmutable(directory, name, boundedJson(value));
    return { value, won: true };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const prior = await readRecord(directory, name);
    if (!prior) fail('ACTION_RECORD_INVALID');
    return { value: prior, won: false };
  }
}

// The trusted host supplies its identity, an existing intent/card producer and
// its existing operation executor. The decision API takes no operation arguments.
export function createActionConfirmations({
  directory,
  workspaceId,
  conversationId,
  adapter,
  clock = Date.now
}) {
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
  const location = (id) =>
    join(directory, 'action-confirmations', digest([workspaceId, conversationId, responseId(id)]));
  const now = () => {
    const time = clock();
    if (!Number.isSafeInteger(time) || time < 0) fail('ACTION_CLOCK_INVALID');
    return time;
  };

  async function draftFor(id) {
    const draft = await readRecord(location(id), 'draft.json');
    if (!draft) fail('ACTION_DRAFT_NOT_FOUND');
    const { revision, ...body } = draft;
    if (
      digest(body) !== revision ||
      body.id !== id ||
      body.workspaceId !== workspaceId ||
      body.conversationId !== conversationId ||
      body.adapterId !== adapter.id
    )
      fail('ACTION_DRAFT_MISMATCH');
    return draft;
  }

  async function recordOutcome(path, revision, outcome) {
    const result = { revision, outcome };
    const entry = await firstRecord(path, 'outcome.json', result);
    if (digest(entry.value) !== digest(result)) fail('ACTION_OUTCOME_MISMATCH');
    return result;
  }

  async function view(draft) {
    const path = location(draft.id);
    const { revision } = draft;
    let decision = await readRecord(path, 'decision.json');
    if (!decision && now() >= draft.expiresAt) {
      decision = (await firstRecord(path, 'decision.json', { revision, choice: 'expired' })).value;
    }
    if (!decision) return { ...draft, state: 'draft' };
    if (
      decision.revision !== revision ||
      !['confirm', 'cancel', 'expired'].includes(decision.choice)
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
      result.revision !== revision ||
      !['executed', 'failed', 'expired'].includes(result.outcome?.state)
    )
      fail('ACTION_OUTCOME_MISMATCH');
    return { ...draft, ...result.outcome };
  }

  return {
    async propose({ id, intent, ttlMs = 900_000 }) {
      const path = location(id);
      if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) fail('ACTION_EXPIRY_INVALID');
      const frozenIntent = JSON.parse(boundedJson(intent));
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
      const card = JSON.parse(boundedJson(preview));
      const body = {
        schemaVersion: 'action-confirmation@1',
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

    async inspect(id) {
      return view(await draftFor(id));
    },

    async decide(input) {
      if (
        !input ||
        Object.keys(input).sort().join(',') !== 'choice,id,revision' ||
        !['confirm', 'cancel'].includes(input.choice)
      )
        fail('ACTION_EXPLICIT_DECISION_REQUIRED');
      const { id, revision, choice } = input;
      const path = location(id);
      const draft = await draftFor(id);
      if (draft.revision !== revision) fail('ACTION_STALE_REVISION');
      const decision = await firstRecord(path, 'decision.json', {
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
