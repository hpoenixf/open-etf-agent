import { z } from 'zod';
import { hash, type EmailBinding } from '../schedule-delivery/model.mts';
import type { MailOutcome, ReceiptEvent } from '../schedule-delivery/store-contracts.mts';
import { followUp } from './watch-review.mts';
import { instant, tag } from './watch-calendar.mts';
import { watchJournal } from './watch-journal.mts';

const signal = z.strictObject({
  followUp,
  ruleVersion: tag,
  at: instant,
  validUntil: instant,
  level: z.enum(['notice', 'severe', 'clear', 'missing']),
  origin: z.enum(['follow-up', 'morning', 'evening']),
  evidence: tag
});
type Signal = z.infer<typeof signal>;
type Outcome = MailOutcome | Pick<ReceiptEvent, 'status' | 'receiptId'>;
type Status = 'not-dispatched' | 'accepted' | 'failed' | 'unknown';
type Fact = {
  kind: 'fact';
  scope: string;
  event: string;
  signal: Signal;
  cycle: number;
  action: 'start' | 'escalate' | 'clear' | 'retain' | 'missing' | 'historical';
  reserved: boolean;
};
type Entry = Fact | { kind: 'receipt'; event: string; status: Status; receiptId?: string };
type Host = {
  directory: string;
  owner: string;
  now: string;
  binding: (id: string, revision: number, ruleVersion: string) => EmailBinding | null;
  simulate?: (payload: { idempotencyKey: string; level: Signal['level'] }) => Promise<Outcome>;
};

function cycles(facts: Fact[]) {
  const history: {
    cycle: number;
    first: string;
    last: string;
    escalated: string | null;
    cleared: string | null;
  }[] = [];
  for (const fact of facts) {
    const at = fact.signal.at;
    if (fact.action === 'start')
      history.push({ cycle: fact.cycle, first: at, last: at, escalated: null, cleared: null });
    const active = history.at(-1);
    if (!active || active.cleared || fact.action === 'historical' || fact.action === 'missing')
      continue;
    if (fact.action === 'clear') active.cleared = at;
    else {
      active.last = at;
      if (fact.action === 'escalate' || fact.signal.level === 'severe') active.escalated ??= at;
    }
  }
  return history;
}
const scoped = (entries: Entry[], scope: string) =>
  entries.filter((e): e is Fact => e.kind === 'fact' && e.scope === scope);
const journalFor = (directory: string, owner: string) =>
  watchJournal<Entry>(directory, 'alert:' + tag.parse(owner));
export function alertHistory(directory: string, owner: string, id: string, ruleVersion: string) {
  const all = journalFor(directory, owner).read();
  const facts = scoped(all, hash([id, ruleVersion]));
  const receipts = new Map(all.filter((e) => e.kind === 'receipt').map((e) => [e.event, e]));
  return {
    cycles: cycles(facts),
    facts: facts.map((f) => ({
      ...f,
      delivery: receipts.get(f.event)?.status ?? (f.reserved ? 'unknown' : 'not-dispatched'),
      receiptId: receipts.get(f.event)?.receiptId ?? null
    }))
  };
}
export async function observeAlert(input: unknown, host: Host) {
  const s = signal.parse(input),
    now = instant.parse(host.now);
  if (s.at > now || s.at >= s.validUntil) throw Error('Invalid alert interval');
  const { id, revision, state } = s.followUp;
  const scope = hash([id, s.ruleVersion]);
  const journal = journalFor(host.directory, host.owner);
  const binding = () => {
    const b = state === 'open' ? host.binding(id, revision, s.ruleVersion) : null;
    return b?.verified === true && b.enabled === true && b.revision && b.recipientRef
      ? hash([b.revision, b.recipientRef])
      : null;
  };
  const confirmed = binding();
  const factId = hash([scope, s.at, s.origin, s.evidence, s.level]);
  const claim = journal.update<Fact | null>((entries) => {
    const prior = scoped(entries, scope);
    if (prior.some((f) => f.event === factId)) return { result: null };
    const history = cycles(prior),
      last = history.at(-1);
    const active = last && !last.cleared;
    const historical =
      now >= s.validUntil || prior.some((f) => f.action !== 'historical' && f.signal.at > s.at);
    const action = historical
      ? 'historical'
      : s.level === 'missing'
        ? 'missing'
        : s.level === 'clear'
          ? 'clear'
          : !active
            ? 'start'
            : s.level === 'severe' && !last.escalated
              ? 'escalate'
              : 'retain';
    const reserved =
      (action === 'start' || action === 'escalate') &&
      !!host.simulate &&
      !!confirmed &&
      binding() === confirmed;
    const entry: Fact = {
      kind: 'fact',
      scope,
      event: factId,
      signal: s,
      cycle: history.length + Number(action === 'start'),
      action,
      reserved
    };
    return { append: entry, result: entry };
  });
  if (claim?.reserved) {
    let receipt: Entry = { kind: 'receipt', event: claim.event, status: 'unknown' };
    try {
      if (binding() !== confirmed) receipt.status = 'not-dispatched';
      else {
        const outcome = await host.simulate!({
          idempotencyKey: hash([host.owner, scope, claim.cycle, claim.action]),
          level: s.level
        });
        if (outcome.status === 'not-dispatched') receipt.status = outcome.status;
        if (
          (outcome.status === 'accepted' || outcome.status === 'failed') &&
          tag.safeParse(outcome.receiptId).success
        ) {
          receipt = { ...receipt, status: outcome.status, receiptId: outcome.receiptId };
        }
      }
    } catch {
      /* A missing acknowledgement never grants a retry. */
    }
    journal.update(() => ({ append: receipt, result: null }));
  }
  return alertHistory(host.directory, host.owner, id, s.ruleVersion);
}

// A model response never supplies the severity or clears a confirmed breach.
export async function observeDiscipline(
  row: Awaited<ReturnType<typeof import('./watch-review.mts').reviewWatches>>[number],
  origin: Signal['origin'],
  host: Host
) {
  const fact = row.views?.reminderPreview;
  if (
    !fact ||
    fact.rule.kind !== 'hard' ||
    row.reason === 'disabled-or-revoked' ||
    !row.window.expires ||
    row.evaluatedAt >= row.window.expires
  )
    return null;
  return observeAlert(
    {
      followUp: row.binding,
      ruleVersion: fact.rule.version,
      at: row.evaluatedAt,
      validUntil: row.window.expires,
      level: fact.status === 'breach' ? 'notice' : fact.status === 'within' ? 'clear' : 'missing',
      origin,
      evidence: fact.snapshot.version
    },
    host
  );
}
