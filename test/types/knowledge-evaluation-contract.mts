import { evaluateKnowledgeRetrieval } from '../../src/evaluation/knowledge.mts';

declare const catalogue: unknown;
const output = evaluateKnowledgeRetrieval({
  catalog: catalogue,
  allowedDocuments: [],
  evaluation: {}
});
const confidence: 'not-certified' = output.qualification;
void confidence;
if (output.schemaVersion === 'knowledge-retrieval-evaluation-result@3') {
  const rate: number | null = output.metrics.hybrid.candidateReturnRateOnInsufficient;
  void rate;
} else {
  // @ts-expect-error Historical relevance-only outputs did not measure answerability.
  void output.answerabilityCounts;
}
