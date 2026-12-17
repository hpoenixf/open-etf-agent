import { createHash } from 'node:crypto';
import fs from 'node:fs';

type Identity = { watchId: string; date: string };
type Role = 'combined' | 'scheduled-worker';
type Generation = 'completed' | 'failed' | 'cancelled' | 'unknown';
type Original = 'receipt-present' | 'no-canonical-report' | 'unknown';
type NotAttempted = 'generation-not-completed' | 'primary-email-off' | 'primary-email-unconfigured';

// Serialize at most this small queue of already-projected lines. Raw fd
// writes report failure through the callback, not a process stream's error
// event. A blocked/broken stderr may drop diagnostics but does not delay work.
const pending: string[] = [];
let writing = false;
function drain() {
  if (writing) return;
  const line = pending.shift();
  if (!line) return;
  writing = true;
  const finished = () => {
    writing = false;
    drain();
  };
  try {
    fs.write(2, line, finished);
  } catch {
    finished();
  }
}
function writeDiagnostic(line: string) {
  if (pending.length < 16) pending.push(line);
  drain();
}

function approvedModelId(value: string | undefined) {
  return value && /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,95}$/u.test(value) && !value.includes('://')
    ? value
    : undefined;
}

// This projects existing scheduler, Run, model-transport and outbox evidence.
// Its only sink is the local Worker stderr. It never grants or changes a state.
export function dailyBriefDiagnostics(
  { watchId, date }: Identity,
  label: unknown,
  role: Role,
  approvedModel?: string,
  write = writeDiagnostic
) {
  if (label !== '早报' && label !== '晚报') return;
  const occurrence = createHash('sha256')
    .update(JSON.stringify(['daily-brief-diagnostic@1', watchId, date]))
    .digest('hex')
    .slice(0, 24);
  const edition = label === '早报' ? 'morning' : 'evening';
  const model = approvedModelId(approvedModel);
  const emit = (event: object) => {
    try {
      write(JSON.stringify({ event: 'daily-brief', role, edition, occurrence, ...event }) + '\n');
    } catch {
      // A diagnostic sink failure cannot settle or dispatch an occurrence.
    }
  };
  return {
    claimed() {
      emit({ stage: 'schedule', status: 'claimed' });
    },
    observeTransport(fact: unknown) {
      if (
        typeof fact !== 'object' ||
        fact === null ||
        !('type' in fact) ||
        fact.type !== 'model-transport'
      )
        return;
      if (!('status' in fact) || (fact.status !== 'http-error' && fact.status !== 'response-error'))
        return;
      if (!('code' in fact) || typeof fact.code !== 'string') return;
      const match = /^(?:PROVIDER_HTTP_|OPENAI_RESPONSES_HTTP_)([45]\d{2})$/u.exec(fact.code);
      if (!match) return;
      emit({
        stage: 'model',
        status: 'provider-rejected',
        reason: 'provider-http-rejected',
        httpStatus: Number(match[1]),
        ...(model && 'model' in fact && fact.model === model ? { model } : {})
      });
    },
    generation(status: Generation, original: Original) {
      emit({ stage: 'generation', status, original });
    },
    notAttempted(reason: NotAttempted) {
      emit({ stage: 'delivery', status: 'not-attempted', reason });
    },
    primaryDelivery(outcome: string, attempts?: number) {
      const status =
        outcome === 'accepted'
          ? 'relay-accepted'
          : outcome === 'not-dispatched'
            ? 'not-dispatched'
            : outcome === 'unknown' &&
                typeof attempts === 'number' &&
                Number.isSafeInteger(attempts) &&
                attempts > 0
              ? 'attempted-unknown'
              : outcome === 'unknown'
                ? 'unknown'
                : 'unavailable';
      emit({ stage: 'delivery', status });
    }
  };
}
