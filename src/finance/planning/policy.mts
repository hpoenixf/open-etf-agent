import { z } from 'zod';
import { createActionConfirmations } from '../../actions/confirmation.mts';
import { watchJournal } from '../../schedule/watch-journal.mts';
import { digest } from '../../portfolio-ledger/model.mts';
import { cents, id } from './budget.mts';

const day = z.iso.date().refine((d) => d >= '1900-01-01' && d <= '2300-12-31');
const person = z.string().regex(/^member-[A-Z]{1,3}$/);
const fields = z.strictObject({
  holder: person,
  insured: person,
  beneficiary: person,
  currency: z.literal('CNY'),
  payFrom: day,
  payThrough: day,
  coverFrom: day,
  coverThrough: day,
  frequency: z.enum(['monthly', 'quarterly', 'annual', 'once']),
  premiumCents: z
    .string()
    .regex(/^[1-9][0-9]{0,11}$/)
    .transform(Number)
    .pipe(cents)
});
const field = fields.keyof();
const correction = z.strictObject({ field, page: z.int().positive(), value: z.string().max(100) });
const request = z.strictObject({
  policy: id,
  previous: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  pages: z.array(z.string().max(12000).nullable()).min(1).max(24),
  corrections: z.array(correction).max(10).default([]),
  suggestions: z.array(correction).max(32).default([]),
  reminderReview: z.boolean().default(false)
});
type Entry = z.infer<typeof correction>;
function dueDates(start: string, end: string, step: number) {
  const [year, month, day] = start.split('-').map(Number);
  const dates: string[] = [];
  for (let offset = 0; dates.length <= 1200; offset += step) {
    const last = new Date(Date.UTC(year, month + offset, 0)).getUTCDate();
    const due = new Date(Date.UTC(year, month - 1 + offset, Math.min(day, last)))
      .toISOString()
      .slice(0, 10);
    if (due > end) return dates;
    dates.push(due);
    if (!step) return dates;
  }
  throw Error('Payment term too long');
}
// Never persist a page, free text, or an unverified model value in an action card.
export function reviewPolicy(raw: unknown) {
  const input = request.parse(raw);
  const document = digest(input.pages);
  const found: Entry[] = [];
  const manualPages: number[] = [];
  for (const [index, text] of input.pages.entries()) {
    if (!text?.trim()) {
      manualPages.push(index + 1);
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^([^:：=]+)[:：=](.+)$/.exec(line.trim());
      if (!m) continue;
      const key = field.safeParse(m[1].trim());
      if (key.success) found.push({ field: key.data, page: index + 1, value: m[2].trim() });
    }
  }
  const issues: string[] = [];
  const evidence = [];
  const values: Record<string, string> = {};
  for (const name of field.options) {
    const matches = found.filter((r) => r.field === name);
    const fixes = input.corrections.filter((r) => r.field === name);
    const chosen = fixes[0] ?? matches[0];
    const ungrounded = input.suggestions.some(
      (s) => s.field === name && !matches.some((m) => m.page === s.page && m.value === s.value)
    );
    if (
      fixes.length > 1 ||
      (!fixes.length && (ungrounded || new Set(matches.map((r) => r.value)).size > 1))
    ) {
      issues.push(name + ':conflict');
      continue;
    }
    if (
      !chosen ||
      chosen.page > input.pages.length ||
      !fields.shape[name].safeParse(chosen.value).success
    ) {
      issues.push(name + ':manual-review');
      continue;
    }
    values[name] = chosen.value;
    evidence.push({
      field: name,
      document,
      page: chosen.page,
      method: fixes.length ? 'manual' : 'text',
      candidatePages: matches.map((r) => r.page)
    });
  }
  const base = { document, policy: input.policy, previous: input.previous, manualPages, evidence };
  const result = fields.safeParse(values);
  if (!result.success) return { ...base, status: 'needs-review' as const, issues };
  const f = result.data;
  if (
    f.payThrough < f.payFrom ||
    f.coverThrough < f.coverFrom ||
    (f.frequency === 'once' && f.payFrom !== f.payThrough)
  )
    return { ...base, status: 'needs-review' as const, issues: ['period:manual-review'] };
  const revision = digest({
    document,
    fields: f,
    evidence,
    policy: input.policy,
    previous: input.previous,
    reminderReview: input.reminderReview
  });
  return {
    ...base,
    status: 'ready' as const,
    revision,
    fields: f,
    reminderReview: input.reminderReview
  };
}
type Ready = Extract<ReturnType<typeof reviewPolicy>, { status: 'ready' }>;
type Receipt = { revision: string; card: Ready };
export function calendar(card: Ready) {
  const f = card.fields;
  const step = { once: 0, monthly: 1, quarterly: 3, annual: 12 }[f.frequency];
  return dueDates(f.payFrom, f.payThrough, step).map((due) => ({
    id: card.policy + '@' + due,
    due,
    cents: f.premiumCents,
    currency: f.currency,
    revision: card.revision,
    reminder: card.reminderReview ? 'requires-separate-confirmation' : 'off'
  }));
}
export function policyBook(directory: string, workspaceId: string) {
  const journal = watchJournal<Receipt>(directory, 'policy:' + id.parse(workspaceId));
  const latest = (rows: Receipt[], policy: string) =>
    rows.findLast((r) => r.card.policy === policy)?.card;
  const result = (card: Ready) => ({
    policy: card.policy,
    version: card.revision,
    periods: calendar(card).length
  });
  const actions = createActionConfirmations<Ready, Ready, ReturnType<typeof result>>({
    directory,
    workspaceId,
    conversationId: 'policy-book',
    adapter: {
      id: 'premium-calendar',
      preview: (card) => card,
      execute: ({ card, revision }) =>
        journal.update((rows) => {
          if ((latest(rows, card.policy)?.revision ?? null) !== card.previous) throw Error('Stale');
          return { append: { revision, card }, result: result(card) };
        }),
      lookup: ({ revision }) => {
        const entry = journal.read().find((r) => r.revision === revision);
        return entry ? { revision, result: result(entry.card) } : null;
      },
      rejectionCode: () => 'POLICY_REVISION_CONFLICT'
    }
  });
  return {
    async propose(requestId: string, raw: unknown) {
      const card = reviewPolicy(raw);
      if (card.status === 'needs-review') return card;
      calendar(card);
      return actions.propose({ id: requestId, intent: card });
    },
    decide: actions.decide,
    inspect: actions.inspect,
    read(policy: string) {
      const card = latest(journal.read(), id.parse(policy));
      if (!card) return null;
      return { card, calendar: calendar(card), deliveries: 0 };
    }
  };
}
