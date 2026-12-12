import type { ResponseFact } from './contracts.mts';
import { validateInteractionFacts } from '../human-interaction.mjs';
import { validateResponseAbsence, validateResponseFact } from '../human-response.mjs';

export const RESPONSE_ROW_SQL = 'SELECT * FROM ordinary_responses WHERE run_id=$1';
export const INTERACTION_ROWS_SQL =
  'SELECT * FROM human_interactions WHERE run_id=$1 ORDER BY ordinal';

interface ResponseRow {
  readonly fact: string;
  readonly question_id: unknown;
  readonly response_id: unknown;
}

interface InteractionRow extends ResponseRow {
  readonly ordinal: unknown;
}

interface SessionResponseState {
  readonly runId: string;
  readonly rootId: string;
  readonly parentRunId: string | null;
  readonly snapshot: unknown;
  readonly definition: unknown;
}

type ParseStoredFact = (bytes: string) => unknown;

interface ResponseReader {
  query(sql: typeof INTERACTION_ROWS_SQL, params: [string]): Promise<{ rows: InteractionRow[] }>;
  query(sql: typeof RESPONSE_ROW_SQL, params: [string]): Promise<{ rows: ResponseRow[] }>;
}

function refuse(code: string): never {
  throw Object.assign(new Error(code), { code });
}

function questionMatches(row: ResponseRow, fact: object): boolean {
  const receipt = 'receipt' in fact ? fact.receipt : null;
  const responseId =
    typeof receipt === 'object' && receipt !== null && 'responseId' in receipt
      ? (receipt.responseId ?? null)
      : null;
  return (
    'questionId' in fact && row.question_id === fact.questionId && row.response_id === responseId
  );
}

export function validateStoredResponse(
  slot: ResponseRow | undefined,
  state: SessionResponseState,
  parse: ParseStoredFact
): ResponseFact | null {
  if (!slot) {
    validateResponseAbsence(state.snapshot);
    return null;
  }
  // The existing semantic validator owns the ordinary fact contract.
  const fact: unknown = validateResponseFact(parse(slot.fact), state);
  if (typeof fact !== 'object' || fact === null || !questionMatches(slot, fact)) {
    refuse('INVALID_ORDINARY_RESPONSE');
  }
  return fact as ResponseFact;
}

export function validateStoredInteractions(
  slots: readonly InteractionRow[],
  state: SessionResponseState,
  parse: ParseStoredFact
): ResponseFact[] {
  const facts = slots.map((slot) => {
    const fact = parse(slot.fact);
    if (
      typeof fact !== 'object' ||
      fact === null ||
      !('ordinal' in fact) ||
      slot.ordinal !== fact.ordinal ||
      !questionMatches(slot, fact)
    ) {
      refuse('INVALID_HUMAN_INTERACTION');
    }
    return fact;
  });
  validateInteractionFacts(facts, state);
  return facts as ResponseFact[];
}

// Called inside the same qualified Session transaction as the Run and Root reads.
// The persisted rows, not caller-provided facts, determine response consistency.
export async function readSessionResponseAsync(
  transaction: ResponseReader,
  state: SessionResponseState,
  { interaction, parse }: { interaction: boolean; parse: ParseStoredFact }
): Promise<unknown> {
  if (interaction) {
    const { rows } = await transaction.query(INTERACTION_ROWS_SQL, [state.runId]);
    return validateStoredInteractions(rows, state, parse).at(-1) ?? null;
  }
  const { rows } = await transaction.query(RESPONSE_ROW_SQL, [state.runId]);
  return validateStoredResponse(rows[0], state, parse);
}
