import assert from 'node:assert/strict';
import test from 'node:test';
import { readOwnerSavedResearch } from '../src/gui-host/owner-saved-research.mts';

let touched = 0;
const owner = {
  get projectDir() {
    touched++;
    assert.fail('route matching must not inspect a Project');
  },
  get projectId() {
    touched++;
    assert.fail('route matching must not inspect a Project');
  }
};
const base = '/api/saved-research';
const ref = 'a~' + 'a'.repeat(64);

test('saved research leaves its prefix siblings unclaimed', async () => {
  for (const path of [base + '-other', base + 'ed', base + '.json', base + 'x'.repeat(1200)])
    assert.equal(await readOwnerSavedResearch(path + '?q=ignored', owner), undefined);
});

test('only the raw, exact detail path is claimed as a saved report reference', async () => {
  for (const suffix of ['not-a-ref', 'part/../' + ref, 'part/%2e%2e/' + ref, ref + '?extra=1'])
    assert.deepEqual(await readOwnerSavedResearch(base + '/' + suffix, owner), {
      status: 404,
      body: { error: 'NOT_FOUND' }
    });
  assert.equal(touched, 0, 'an aliased raw detail route must not attempt owner read');
});
