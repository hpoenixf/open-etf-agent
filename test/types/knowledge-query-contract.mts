import {
  readKnowledgeQueryReceiptEffects,
  dispatchKnowledgeQueryEffects,
  reserveKnowledgeQueryEffects,
  completeKnowledgeQueryEffects,
  readKnowledgeQueryBudgetEffects
} from '../../src/knowledge/query-session.mts';
import type { Metadata, Call, Statements, KnowledgeBudget } from '../../src/session/contracts.mts';
import type { RunRow } from '../../src/session/row-view.mts';
declare const db: Metadata;
declare const row: RunRow;
declare const call: Call;
const budget: Statements<KnowledgeBudget | null> = readKnowledgeQueryBudgetEffects(db, row.run_id);
const reserve = reserveKnowledgeQueryEffects(db, row, call);
const dispatch = dispatchKnowledgeQueryEffects(db, row, call.id, 'tokenize');
const complete = completeKnowledgeQueryEffects(db, row, call.id, {});
void [budget, reserve, dispatch, complete];
const receipt = readKnowledgeQueryReceiptEffects(db, row.run_id, call.id);
const item = receipt.next();
if (item.done && item.value) {
  if (item.value.status === 'completed') {
    const count: 2 = item.value.dispatchedPhysicalOperations;
    const vector: readonly number[] = item.value.encoded.vector;
    void [count, vector];
  } else {
    // @ts-expect-error a reservation does not carry a completed encoding
    item.value.encoded.vector;
  }
}
// @ts-expect-error a bare claim is not the fenced run row
reserveKnowledgeQueryEffects(db, { run_id: 'other' }, call);

import { createDynamicKnowledgeTool } from '../../src/knowledge/query-tool.mts';
import type { ToolExtension } from '../../src/tools/host-contract.mts';
declare const options: Parameters<typeof createDynamicKnowledgeTool>[0];
const query = createDynamicKnowledgeTool(options);
const extension: ToolExtension = query.tool;
const schema: 'local-knowledge-query@1' = query.profile.schemaVersion;
void [extension, schema];
query.tool.execute(
  { query: 'cash', documentMode: 'only', documentIds: ['cash'] },
  { callId: call.id }
);
// @ts-expect-error the query text is not optional for actual encoding
query.tool.execute({ limit: 1 }, { callId: call.id });
// @ts-expect-error an invocation needs a call id to locate its reservation
query.tool.execute({ query: 'cash' }, {});
