import { validateInteractionFacts } from './human-interaction.mjs';
import { validateResponseAbsence, validateResponseFact } from './human-response.mjs';

export const RESPONSE_ROW_SQL = 'SELECT * FROM ordinary_responses WHERE run_id=$1';
export const INTERACTION_ROWS_SQL =
  'SELECT * FROM human_interactions WHERE run_id=$1 ORDER BY ordinal';

function refuse(code) {
  throw Object.assign(new Error(code), { code });
}

export function validateStoredResponse(slot, state, parse) {
  if (!slot) {
    validateResponseAbsence(state.snapshot);
    return null;
  }
  const fact = validateResponseFact(parse(slot.fact), state);
  if (
    slot.question_id !== fact.questionId ||
    slot.response_id !== (fact.receipt?.responseId ?? null)
  ) {
    refuse('INVALID_ORDINARY_RESPONSE');
  }
  return fact;
}

export function validateStoredInteractions(slots, state, parse) {
  const facts = slots.map((slot) => {
    const fact = parse(slot.fact);
    if (
      slot.ordinal !== fact.ordinal ||
      slot.question_id !== fact.questionId ||
      slot.response_id !== (fact.receipt?.responseId ?? null)
    ) {
      refuse('INVALID_HUMAN_INTERACTION');
    }
    return fact;
  });
  return validateInteractionFacts(facts, state);
}

// Called inside the same qualified Session transaction as the Run and Root reads.
// The persisted rows, not caller-provided facts, determine response consistency.
export async function readSessionResponseAsync(transaction, state, { interaction, parse }) {
  const sql = interaction ? INTERACTION_ROWS_SQL : RESPONSE_ROW_SQL;
  const { rows } = await transaction.query(sql, [state.runId]);
  return interaction
    ? (validateStoredInteractions(rows, state, parse).at(-1) ?? null)
    : validateStoredResponse(rows[0], state, parse);
}
