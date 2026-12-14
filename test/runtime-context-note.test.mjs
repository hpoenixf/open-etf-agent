import test from 'node:test';
import assert from 'node:assert/strict';
import * as publicContext from '../src/runtime/context.mts';
import * as strictContext from '../src/runtime/context.mts';
import * as publicNote from '../src/runtime/working-note.mts';
import * as strictNote from '../src/runtime/working-note.mts';

test('legacy context and note imports resolve to the production TypeScript functions', () => {
  for (const key of Object.keys(publicContext))
    assert.equal(publicContext[key], strictContext[key]);
  for (const key of Object.keys(publicNote)) assert.equal(publicNote[key], strictNote[key]);
});

test('model-facing context never leaks or rewrites the saved proof authority', async () => {
  const storedProof = {
    schemaVersion: 'builtin-report-reference-validation@1',
    code: 'REPORT_CITATION_OUT_OF_RANGE',
    repairable: true,
    requestHash: 'synthetic-hash',
    hiddenBasis: { which: 'internal only' }
  };
  const original = [
    { role: 'user', content: 'Preserve this question.' },
    { role: 'assistant', calls: [{ id: 'report', name: 'save_report', arguments: {} }] },
    {
      role: 'tool',
      callId: 'report',
      result: {
        callId: 'report',
        status: 'rejected',
        dispatched: false,
        error: storedProof.code,
        validation: storedProof
      }
    }
  ];
  const raw = JSON.stringify(original);
  let observed;
  const view = await publicContext.projectContext({
    messages: original,
    maxBytes: 6000,
    lookupSource() {
      assert.fail('No source lookup is needed for a rejected call');
    },
    onFit(fact) {
      observed = fact;
    }
  });
  assert.equal(JSON.stringify(original), raw);
  assert.equal(view[2].result.validation.system, undefined);
  assert.equal(Object.hasOwn(view[2].result.validation, 'hiddenBasis'), false);
  assert.equal(view[2].result.validation.requestHash, storedProof.requestHash);
  assert.match(view[2].result.repairAdvice, /without an acquired source/);
  assert.equal(observed.schemaVersion, 'context-fit@1');
  assert.ok(Object.isFrozen(observed));
});

test('legacy note identity and immutable source associations stay byte-compatible', () => {
  const original = {
    kind: 'derived-working-note',
    origin: 'derived-summary',
    semanticStatus: 'unreviewed',
    text: 'Unreviewed synthetic note.',
    basisHash: 'a'.repeat(64),
    sourceRefs: [{ sourceId: 'synthetic-doc@r1:p1', resultRef: 'result:sha256:' + 'b'.repeat(64) }],
    memoryRefs: [{ libraryId: 'synthetic-library', id: 'visible-preference', revision: 2 }],
    callIds: ['read-a']
  };
  const json = JSON.stringify(original);
  const checked = publicNote.validateNote(original);
  assert.notEqual(checked, original);
  assert.equal(JSON.stringify(checked), json);
  assert.equal(publicNote.noteRef(checked), publicNote.noteRef(original));
  assert.throws(
    () => publicNote.validateNote({ ...original, callIds: ['read-a', 'read-a'] }),
    /Invalid derived working note/
  );
  assert.throws(
    () => publicNote.validateNote({ ...original, memoryRefs: [], sourceRefs: [] }),
    /needs Host-associated/
  );
  assert.throws(
    () => publicNote.validateNote({ ...original, extra: true }),
    /Invalid working note fields/
  );
});
