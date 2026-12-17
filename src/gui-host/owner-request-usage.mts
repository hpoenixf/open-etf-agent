import type { UsageTicket } from '../admission/request-usage.mts';
import type { ProviderUsage, Tokens } from '../providers/request-usage.mts';
import { readConversationTurn } from '../conversation/service.mts';
import { inspectResearchRequests } from '../research-project/project.mts';

const fields = ['input', 'output', 'total'] as const;
type Bucket = {
  protocol: ProviderUsage['protocol'];
  reported: number;
  tokens: Tokens;
  coverage: Record<keyof Tokens, number>;
};
type Row = { ordinal: number } & (
  | { state: 'unknown' | 'never-sent' | 'waiting' | 'unreported' }
  | { state: 'reported'; group: number; tokens: Tokens }
);

// A Runtime reservation can precede a ticket, so a gap is not proof of
// non-dispatch. Nor is a cancelled ticket without the pre-dispatch receipt.
export function projectRequestUsage(tickets: readonly (UsageTicket | null)[]) {
  const seen = new Map<string, string>();
  const indexes = new Map<string, number>();
  const groups: Bucket[] = [];
  const rows: Row[] = [];
  for (const [index, ticket] of tickets.entries()) {
    if (!ticket) {
      rows.push({ ordinal: index + 1, state: 'unknown' });
      continue;
    }
    const { reservationId, ticketId, modelOrdinal: ordinal, state, usageReceipt: receipt } = ticket;
    const original = JSON.stringify([ticketId, ordinal, state, receipt]);
    if (seen.has(reservationId)) {
      if (seen.get(reservationId) !== original) throw new Error('REQUEST_USAGE_CONFLICT');
      continue;
    }
    seen.set(reservationId, original);
    if (state === 'completed' && receipt?.kind === 'reported') {
      const { protocol, modelKey, input, output, total } = receipt;
      const key = protocol + ':' + modelKey;
      if (!indexes.has(key)) {
        indexes.set(key, groups.length);
        groups.push({
          protocol,
          reported: 0,
          tokens: { input: null, output: null, total: null },
          coverage: { input: 0, output: 0, total: 0 }
        });
      }
      const group = indexes.get(key)!;
      const bucket = groups[group];
      bucket.reported++;
      for (const field of fields) {
        const value = receipt[field];
        if (value === null) continue;
        const amount = (bucket.tokens[field] ?? 0) + value;
        if (!Number.isSafeInteger(amount)) throw new Error('REQUEST_USAGE_RANGE');
        bucket.tokens[field] = amount;
        bucket.coverage[field]++;
      }
      rows.push({ ordinal, state: 'reported', group: group + 1, tokens: { input, output, total } });
    } else {
      rows.push({
        ordinal,
        state:
          state === 'cancelled' && receipt?.kind === 'never-sent'
            ? 'never-sent'
            : state === 'completed'
              ? 'unreported'
              : state === 'queued' || state === 'admitted'
                ? 'waiting'
                : 'unknown'
      });
    }
  }
  return { rows, groups, reported: groups.reduce((sum, group) => sum + group.reported, 0) };
}

export async function readOwnerRequestUsage(
  projectDir: string,
  projectId: string,
  conversationId: string,
  messageId: string
) {
  const turn = await readConversationTurn({ projectDir, conversationId, messageId });
  if (!turn?.task || turn.task.definition.projectId !== projectId) return null;
  const { definition, run } = turn.task;
  const count = run.rootUsage.model;
  if (!Number.isSafeInteger(count) || count < 0 || count > 100)
    throw new Error('REQUEST_USAGE_RANGE');
  const tickets = await inspectResearchRequests(
    {
      projectDir,
      runId: definition.runId,
      reservations: Array.from({ length: count }, (_, i) => ({
        rootId: run.rootId,
        modelOrdinal: i + 1
      }))
    },
    true
  );
  return projectRequestUsage(tickets);
}
