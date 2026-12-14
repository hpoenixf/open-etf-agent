import test from 'node:test';
import assert from 'node:assert/strict';
import { CLAIM_COMPARISON_METHOD, childMethodQuestion } from '../src/child/runner.mts';
import { sha256 } from '../src/artifacts/source.mts';
const projection = 'host-context@1';
const input = {
  method: CLAIM_COMPARISON_METHOD,
  question: 'Original immutable question',
  localQuestion: 'Local exact question',
  documents: ['a'],
  callId: 'delegate-1'
};
test('legacy frozen method prompt remains byte-for-byte original', () => {
  const m = input.method;
  assert.equal(
    childMethodQuestion(input),
    m.text +
      '\n' +
      JSON.stringify({
        method: m,
        originalQuestion: input.question,
        localQuestion: input.localQuestion,
        documents: input.documents,
        executionBudget: m.limits,
        budgetInstruction:
          'Use only the granted reader and documents within the total tool allowance. Return a concise derived summary that preserves evidence and uncertainty; Main owns Memory writes and final publication.',
        delegationCallId: input.callId
      })
  );
});
test('new Host projection emits authored expert text once without rewriting method identity', () => {
  const text = 'X'.repeat(7999),
    method = { ...CLAIM_COMPARISON_METHOD, text, contentSha256: sha256(text) },
    before = JSON.stringify(method);
  const result = childMethodQuestion({ ...input, method, projection });
  assert.equal(result.split(text).length - 1, 1);
  assert.equal(JSON.stringify(method), before);
  const envelope = JSON.parse(result);
  assert.deepEqual(Object.keys(envelope.method).sort(), [
    'allowedTools',
    'contentSha256',
    'id',
    'text',
    'version'
  ]);
  assert.deepEqual(envelope.executionBudget, method.limits);
  assert.equal(Object.hasOwn(envelope.method, 'input'), false);
  assert.equal(Object.hasOwn(envelope.method, 'output'), false);
  assert.ok(result.includes(input.question));
  assert.ok(result.includes(input.localQuestion));
  assert.ok(result.includes(input.callId));
});
test('new projection accepts full multilingual task and more than historical two documents', () => {
  const localQuestion = '中文😀\\"\n'.repeat(600),
    documents = ['a', 'b', 'c'];
  const result = childMethodQuestion({ ...input, localQuestion, documents, projection });
  assert.ok(typeof result === 'string');
  assert.ok(result.includes(JSON.stringify(localQuestion)));
  assert.ok(result.includes(JSON.stringify(documents)));
  assert.throws(() => childMethodQuestion({ ...input, localQuestion, documents }));
});
test('unknown projection cannot silently choose a new prompt', () => {
  assert.throws(() => childMethodQuestion({ ...input, projection: 'model-invented' }));
});
