import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../src/artifacts/source.mts';
import { evaluateKnowledgeRetrieval } from '../src/evaluation/knowledge.mts';
const catalog = {
  schemaVersion: 'document-catalog@1',
  id: 'negative-cases',
  documents: [
    {
      id: 'fund',
      name: 'Synthetic fund',
      version: '1',
      pages: ['Cash reserves cover redemptions.']
    }
  ]
};
const vectorEvidence = {
  schemaVersion: 'knowledge-vector-evidence@1',
  provider: { id: 'synthetic', model: 'deliberately-wrong-negative', revision: '1' },
  dimensions: 2,
  pages: [{ sourceId: 'fund@1:p1', sha256: sha256(catalog.documents[0].pages[0]), vector: [1, 0] }],
  queries: [{ querySha256: sha256('insurance'), vector: [1, 0] }]
};
const positive = { query: 'cash', relevantSourceIds: ['fund@1:p1'] },
  negative = { query: 'insurance', relevantSourceIds: [] },
  missing = { query: 'warranty', relevantSourceIds: [] };
const run = (cases, version = 2) =>
  evaluateKnowledgeRetrieval({
    catalog,
    allowedDocuments: ['fund'],
    vectorEvidence,
    evaluation: {
      schemaVersion: `knowledge-retrieval-evaluation@${version}`,
      provenance: 'synthetic',
      k: 1,
      cases
    }
  });
test('v2 separates positive relevance from negative no-evidence and false positives', () => {
  const r = run([positive, negative, missing]);
  assert.equal(r.schemaVersion, 'knowledge-retrieval-evaluation-result@2');
  assert.equal(r.positiveQueries, 1);
  assert.equal(r.negativeQueries, 2);
  for (const name of ['lexical', 'bm25', 'hybrid']) assert.equal(r.metrics[name].recallAtK, 1);
  assert.equal(r.metrics.lexical.noEvidenceAccuracy, 1);
  assert.equal(r.metrics.hybrid.noEvidenceAccuracy, 0.5);
  assert.equal(r.metrics.hybrid.falsePositiveRate, 0.5);
  assert.equal(r.cases[1].profiles.hybrid.recall, null);
  assert.equal(r.cases[1].profiles.hybrid.falsePositive, true);
  assert.equal(r.cases[2].profiles.hybrid.vectorAvailable, false);
  assert.equal(r.qualification, 'not-certified');
});
test('all-negative or all-positive cohorts use null for undefined metrics', () => {
  const negatives = run([negative, missing]);
  for (const metric of Object.values(negatives.metrics)) {
    assert.equal(metric.recallAtK, null);
    assert.equal(metric.mrrAtK, null);
  }
  const positives = run([positive]);
  for (const metric of Object.values(positives.metrics)) {
    assert.equal(metric.noEvidenceAccuracy, null);
    assert.equal(metric.falsePositiveRate, null);
  }
  assert.doesNotMatch(JSON.stringify(negatives), /NaN|Infinity/);
});
test('v1 still refuses negative labels and v2 identity cannot collide with v1', () => {
  assert.throws(() => run([negative], 1), { code: 'KNOWLEDGE_EVALUATION_INPUT' });
  const old = run([positive], 1),
    next = run([positive]);
  assert.equal(old.schemaVersion, 'knowledge-retrieval-evaluation-result@1');
  assert.equal(Object.hasOwn(old.metrics.lexical, 'falsePositiveRate'), false);
  assert.equal(Object.hasOwn(old, 'positiveQueries'), false);
  assert.notEqual(old.evaluationSha256, next.evaluationSha256);
});
test('negative cases do not relax malformed labels, duplicates or sparse arrays', () => {
  for (const cases of [
    [{ query: 'x', relevantSourceIds: [,] }],
    [negative, negative],
    [, negative],
    [{ query: 'x', relevantSourceIds: ['outside'] }],
    [{ query: '', relevantSourceIds: [] }]
  ])
    assert.throws(() => run(cases), { code: 'KNOWLEDGE_EVALUATION_INPUT' });
});
test('legacy v1 full output stays byte-identical to pre-change golden', () => {
  assert.equal(
    sha256(JSON.stringify(run([positive], 1))),
    '646e8d2107581844fab4ea3d5cf21b911597422b7f93f669ec8e92e57752e4a9'
  );
});
