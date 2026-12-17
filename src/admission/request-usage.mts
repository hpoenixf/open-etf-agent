import { readRows, type Steps } from './effects.mts';
import type { State, TicketView } from './contracts.mts';
import type { ProviderUsage } from '../providers/request-usage.mts';

type Receipt = { kind: 'never-sent' } | ({ kind: 'reported' } & ProviderUsage);
export type UsageTicket = TicketView & { usageReceipt?: Receipt };

// The conditional ticket transition and its receipt share the original owner
// transaction. A remote abort can also end in "cancelled"; it is not a refusal.
export function* saveRequestUsage(
  id: string,
  from: State,
  to: State,
  usage?: ProviderUsage
): Steps<void> {
  const refused = (from === 'queued' || from === 'admitted') && to === 'cancelled';
  if (!refused && !(from === 'dispatched' && to === 'completed' && usage)) return;
  if (!(yield ['hasTable', 'request_usage'])) return;
  if (refused) {
    yield ['change', "INSERT INTO request_usage(request_id,kind) VALUES ($1,'never-sent')", id];
  } else if (usage) {
    yield [
      'change',
      `INSERT INTO request_usage
      (request_id,kind,protocol,model_key,input_tokens,output_tokens,total_tokens)
      VALUES ($1,'reported',$2,$3,$4,$5,$6)`,
      id,
      usage.protocol,
      usage.modelKey,
      usage.input,
      usage.output,
      usage.total
    ];
  }
}

export function* expireWaiting(cutoff: number, native: boolean): Steps<void> {
  const expire =
    "UPDATE requests SET state='cancelled',updated_at=$1 WHERE state IN ('queued','admitted') AND deadline_at<=$2";
  const sql =
    native && (yield ['hasTable', 'request_usage'])
      ? `WITH expired AS (${expire} RETURNING request_id)
       INSERT INTO request_usage(request_id,kind) SELECT request_id,'never-sent' FROM expired`
      : expire;
  yield ['change', sql, cutoff, cutoff];
}

type Row = ProviderUsage & { ticketId: string; kind: Receipt['kind'] };
export function* attachRequestUsage(tickets: (UsageTicket | null)[]): Steps<void> {
  const ids = tickets.flatMap((t) => (t ? [t.ticketId] : []));
  if (!ids.length || !(yield ['hasTable', 'request_usage'])) return;
  const rows = yield* readRows<Row>(
    `SELECT request_id AS "ticketId", kind, protocol, model_key AS "modelKey",
       input_tokens AS input, output_tokens AS output, total_tokens AS total
     FROM request_usage WHERE request_id = ANY($1::text[])`,
    ids
  );
  const byId = new Map(rows.map((row) => [row.ticketId, row]));
  for (const ticket of tickets) {
    const row = ticket && byId.get(ticket.ticketId);
    if (!row || !ticket) continue;
    if (row.kind === 'never-sent' && ticket.state === 'cancelled') {
      ticket.usageReceipt = { kind: row.kind };
    } else if (row.kind === 'reported' && ticket.state === 'completed') {
      const { protocol, modelKey, input, output, total } = row;
      ticket.usageReceipt = { kind: row.kind, protocol, modelKey, input, output, total };
    } else throw new Error('ADMISSION_USAGE_STATE');
  }
}
