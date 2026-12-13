import {
  readKnowledgeQueryReceiptEffects,
  dispatchKnowledgeQueryEffects,
  reserveKnowledgeQueryEffects,
  completeKnowledgeQueryEffects,
  readKnowledgeQueryBudgetEffects
} from '../../src/knowledge-query-session.mjs';
import type { Metadata, Call, Statements, KnowledgeBudget } from '../../src/session/contracts.mts';
import type { RunRow } from '../../src/session/row-view.mts';
declare const db: Metadata;
declare const row: RunRow;
declare const call: Call;
const budget: Statements<KnowledgeBudget | null> = readKnowledgeQueryBudgetEffects(db, row.run_id);
const reserve = reserveKnowledgeQueryEffects(db, row, call);
const dispatch = dispatchKnowledgeQueryEffects(db, row, call.id, 'tokenize');
const complete = completeKnowledgeQueryEffects(db, row, call.id, {});
const receipt = readKnowledgeQueryReceiptEffects(db, row.run_id, call.id);
const item = receipt.next();
if (item.done && item.value) {
  if (item.value.status === 'completed') {
    const count: 2 = item.value.dispatchedPhysicalOperations;
    const vector: readonly number[] = item.value.encoded.vector;
  } else {
    // @ts-expect-error a reservation does not carry a completed encoding
    item.value.encoded.vector;
  }
}
// @ts-expect-error a bare claim is not the fenced run row
reserveKnowledgeQueryEffects(db, { run_id: 'other' }, call);
