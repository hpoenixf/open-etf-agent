import assert from 'node:assert/strict';
import test from 'node:test';
import { PUBLICATION_TEXT_MAX_BYTES } from '../src/artifacts/publication.mts';
import { validateProposal } from '../src/runtime/proposal.mts';

test('runtime accepts final text at the UTF-8 byte limit', () => {
  const text = 'é'.repeat(Math.floor(PUBLICATION_TEXT_MAX_BYTES / 2));
  const atLimit = text + 'x'.repeat(PUBLICATION_TEXT_MAX_BYTES - Buffer.byteLength(text));
  assert.equal(validateProposal({ kind: 'final', text: atLimit }), undefined);
  assert.throws(() => validateProposal({ kind: 'final', text: atLimit + 'x' }), {
    code: 'INVALID_PROPOSAL'
  });
});

test('runtime preserves call limits and the distinction between proposal and call errors', () => {
  const call = Object.freeze({ id: 'x'.repeat(200), name: '', arguments: Object.freeze({}) });
  const calls = Object.freeze(Array.from({ length: 16 }, () => call));
  assert.equal(validateProposal(Object.freeze({ kind: 'calls', calls })), undefined);
  for (const value of [
    null,
    { kind: 'calls', calls: [] },
    { kind: 'calls', calls: [...calls, call] }
  ]) {
    assert.throws(() => validateProposal(value), { code: 'INVALID_PROPOSAL' });
  }
  for (const invalid of [null, { ...call, id: 'x'.repeat(201) }, { ...call, arguments: [] }]) {
    assert.throws(() => validateProposal({ kind: 'calls', calls: [invalid] }), {
      code: 'INVALID_CALL'
    });
  }
});
