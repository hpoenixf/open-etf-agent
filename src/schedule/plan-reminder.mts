import { join } from 'node:path';
import { z } from 'zod';
import { createActionConfirmations } from '../actions/confirmation.mts';
import { actionReminder, inspectReminderExecution } from '../actions/reminders.mts';
import { hash } from '../schedule-delivery/model.mts';
import { createOnceScheduleConfirmer, type Port } from './draft-confirm.mts';
import { instant, tag } from './watch-calendar.mts';
import { watchJournal } from './watch-journal.mts';

const selection = z.strictObject({
  eventId: tag,
  revision: z.number().int().positive(),
  grantVersion: tag,
  purpose: z.enum(['expense', 'review']),
  due: instant,
  channel: z.literal('inbox'),
  transitionRule: tag.nullable(),
  opportunitySource: tag.nullable()
});
type Card = z.infer<typeof selection>;
const signal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('date') }),
  z.strictObject({
    kind: z.literal('level'),
    at: instant,
    rule: tag,
    level: z.enum(['normal', 'breach', 'missing'])
  }),
  z.strictObject({
    kind: z.literal('window'),
    source: tag,
    version: tag,
    at: instant,
    until: instant,
    verified: z.boolean()
  })
]);
type Signal = z.infer<typeof signal>;
type Host = {
  directory: string;
  session: { role: string; ownerId: string; workspaceId: string };
  conversationId: string;
  // Always re-resolve the owner's selected event, its policy and current grant.
  current: (eventId: string) => unknown;
  confirmOnce: Port<{ runId: string }>;
  clock?: () => number;
};
type Attempt = { key: string; due: string; kind: Signal['kind'] };
type Fact = {
  type: 'check';
  id: string;
  at: string;
  reason: string;
  attempt?: Attempt;
  level?: 'normal' | 'breach';
};
type RecordEntry = Fact | { type: 'cancel' } | { type: 'accepted'; key: string; receipt: string };
const messages = {
  date: '您预约的事项已到期，请在站内核对。',
  level: '您确认的计划已越界，请在站内复核。',
  window: '已核实的关注窗口有更新，请在站内复核。'
};
function instruction(card: Card, check: Signal, entries: RecordEntry[], now: string): Fact {
  const checks = entries.filter((e): e is Fact => e.type === 'check');
  const at = check.kind === 'date' ? card.due : check.at;
  const id = hash([
    card,
    check.kind === 'window' &&
    check.verified &&
    check.source === card.opportunitySource &&
    at <= now &&
    now < check.until
      ? [check.source, check.version]
      : check
  ]);
  const result = (reason: string, level?: Fact['level']): Fact => ({
    type: 'check',
    id,
    at,
    reason,
    ...(level ? { level } : {})
  });
  const send = (): Fact => ({
    ...result('reserved', check.kind === 'level' ? 'breach' : undefined),
    attempt: { key: id, due: at, kind: check.kind }
  });
  if (checks.some((e) => e.id === id)) return result('replay');
  if (check.kind === 'date') return send();
  if (check.kind === 'window') {
    if (
      !check.verified ||
      check.source !== card.opportunitySource ||
      at > now ||
      now >= check.until
    )
      return result('unverified-or-expired');
    return send();
  }
  if (!card.transitionRule || card.transitionRule !== check.rule || at > now)
    return result('rule-or-time');
  const last = checks.findLast((e) => e.level);
  if (last && last.at >= at) return result('out-of-order');
  if (check.level === 'missing') return result('no-data');
  if (check.level === 'normal')
    return result(last?.level === 'breach' ? 'recovered' : 'normal', 'normal');
  return last?.level === 'breach' ? result('still-outside', 'breach') : send();
}

// This is called by the existing scheduler and trusted plan checker. It
// starts no timer and accepts neither an external destination nor message text.
export function openPlanReminder(host: Host) {
  const { directory, session, conversationId, confirmOnce, clock = Date.now } = host;
  if (session.role !== 'owner') throw Error('REMINDER_OWNER_REQUIRED');
  const workspaceId = tag.parse(session.workspaceId);
  const owner = hash([workspaceId, tag.parse(session.ownerId)]);
  const store = join(directory, 'plan-inbox-' + owner);
  function current(card: Card) {
    const live = selection.safeParse(host.current(card.eventId));
    return live.success && hash(live.data) === hash(card);
  }
  const journal = (card: Card) =>
    watchJournal<RecordEntry>(directory, 'plan:' + hash([owner, card.eventId, card.revision]));
  const keyFor = (card: Card) => 'plan-' + hash([owner, card.eventId, card.revision]);
  const actions = createActionConfirmations<Card, Card, { runId: string }>({
    directory: join(directory, 'plan-actions-' + owner),
    workspaceId,
    conversationId,
    clock,
    adapter: {
      id: 'plan-inbox@1',
      preview(card, { createdAt }) {
        if (
          !current(card) ||
          Date.parse(card.due) <= createdAt ||
          (card.purpose === 'expense' && card.transitionRule)
        )
          throw Error('INVALID_SELECTION');
        return card;
      },
      async execute({ id, card }) {
        if (id !== keyFor(card) || !current(card) || Date.parse(card.due) <= clock())
          throw Error('REMINDER_CHANGED');
        const confirm = createOnceScheduleConfirmer({
          maxLatenessMs: 86400000,
          confirmOnce,
          readDraft: (scope) => ({
            ...scope,
            revision: card.revision,
            kind: 'once',
            state: 'draft',
            emailEnabled: false,
            question: messages.date,
            timeZone: 'UTC',
            scheduledAt: card.due
          })
        });
        const result = await confirm({
          session,
          confirmation: { confirm: true, conversationId, draftId: id, revision: card.revision }
        });
        return { runId: tag.parse(result.runId) };
      },
      rejectionCode: (error) =>
        error instanceof Error && error.message === 'REMINDER_CHANGED' ? 'REMINDER_CHANGED' : null
    }
  });
  async function selected(id: string) {
    const draft = await actions.inspect(id);
    if (keyFor(draft.card) !== id || draft.state !== 'executed')
      throw Error('REMINDER_NOT_CONFIRMED');
    return draft.card;
  }
  function request(a: Attempt) {
    return {
      store,
      command: 'add',
      options: { text: messages[a.kind], due: a.due, reference: a.key }
    };
  }
  async function reconcile(card: Card) {
    const log = journal(card),
      entries = log.read();
    for (const check of entries) {
      if (check.type !== 'check' || !check.attempt) continue;
      const attempt = check.attempt,
        key = attempt.key;
      if (entries.some((e) => e.type === 'accepted' && e.key === key)) continue;
      const receipt = await inspectReminderExecution({ ...request(attempt), revision: key }).catch(
        () => null
      );
      if (receipt)
        log.update((e) => ({
          ...(e.some((a) => a.type === 'accepted' && a.key === key)
            ? {}
            : { append: { type: 'accepted', key, receipt: receipt.result.id } }),
          result: null
        }));
    }
  }
  const unresolved = (entries: RecordEntry[], kind: Signal['kind']) =>
    entries.some(
      (e) =>
        e.type === 'check' &&
        e.attempt?.kind === kind &&
        !entries.some((x) => x.type === 'accepted' && x.key === e.id)
    );
  return {
    propose(eventId: string) {
      const card = selection.parse(host.current(tag.parse(eventId)));
      if (card.eventId !== eventId) throw Error('INVALID_SELECTION');
      return actions.propose({ id: keyFor(card), intent: card });
    },
    decide: actions.decide,
    async cancel(id: string) {
      const card = await selected(id);
      journal(card).update((entries) => ({
        ...(entries.some((e) => e.type === 'cancel') ? {} : { append: { type: 'cancel' } }),
        result: null
      }));
    },
    async check(id: string, raw: unknown) {
      const card = await selected(id),
        s = signal.parse(raw),
        log = journal(card);
      if (!current(card)) return 'revoked-or-changed';
      const now = new Date(clock()).toISOString();
      if (s.kind === 'date' && now < card.due) return 'not-due';
      await reconcile(card);
      const claim = log.update<Fact | string>((entries) => {
        if (entries.some((e) => e.type === 'cancel')) return { result: 'cancelled' };
        if (!current(card)) return { result: 'revoked-or-changed' };
        if (unresolved(entries, s.kind)) return { result: 'reconcile-first' };
        const fact = instruction(card, s, entries, now);
        return { result: fact, ...(fact.reason === 'replay' ? {} : { append: fact }) };
      });
      if (typeof claim === 'string') return claim;
      if (!claim.attempt) return claim.reason;
      const a = claim.attempt;
      if (!current(card) || log.read().some((e) => e.type === 'cancel')) return 'stopped';
      try {
        await actionReminder({ ...request(a), confirmationRevision: a.key });
      } catch {
        /* Reconcile native receipts, including lost acknowledgments. */
      }
      await reconcile(card);
      return log.read().some((e) => e.type === 'accepted' && e.key === a.key)
        ? 'accepted'
        : 'reconcile-first';
    },
    async history(id: string) {
      const card = await selected(id);
      if (!current(card)) throw Error('REMINDER_CHANGED');
      await reconcile(card);
      const entries = journal(card).read();
      const inbox = await actionReminder({ store, command: 'list', options: {} }).catch(() => ({
        items: []
      }));
      if (!('items' in inbox)) throw Error('REMINDER_UNAVAILABLE');
      return entries
        .filter((e): e is Fact => e.type === 'check')
        .map((e) => {
          const receipt = entries.find((r) => r.type === 'accepted' && r.key === e.id);
          const item =
            receipt?.type === 'accepted' ? inbox.items.find((i) => i.id === receipt.receipt) : null;
          return {
            at: e.at,
            reason: e.reason,
            receiptId: item?.id ?? null,
            delivery: !e.attempt ? 'suppressed' : item ? 'accepted' : 'unknown',
            read: item?.state === 'acknowledged'
          };
        });
    },
    async acknowledge(id: string, receiptId: string) {
      const history = await this.history(id);
      if (!receiptId || !history.some((e) => e.receiptId === receiptId))
        throw Error('REMINDER_NOT_FOUND');
      return actionReminder({
        store,
        command: 'acknowledge',
        options: { id: receiptId, occurrence: 1 }
      });
    }
  };
}
