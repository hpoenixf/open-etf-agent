import assert from 'node:assert/strict';
import test from 'node:test';
import { DOCUMENT_REVOCATION_PROFILE } from '../src/artifacts/source.mts';
import {
  DOCUMENT_AUTHORITY_ROWS_SQL,
  readProtectedSessionViewAsync,
  validateDocumentAuthorityRows,
  validateProtectedSessionView
} from '../src/session/protected-view.mts';

const authority = {
  schemaVersion: 'document-authority@1',
  authorityId: 'authority-a',
  libraryId: 'library-a'
};
const authorityRows = [{ singleton: 1, fact: JSON.stringify(authority) }];
const scope = { authorityId: authority.authorityId, libraryId: authority.libraryId };
const definition = { config: { documentProtection: scope } };
const root = { status: 'active', model_used: 1, tool_used: 2 };
const host = {
  schemaVersion: 'tool-host-protected@1',
  protection: {
    profile: DOCUMENT_REVOCATION_PROFILE,
    ...scope,
    rootId: 'protected-run',
    runId: 'protected-run'
  },
  definitionsHash: 'a'.repeat(64),
  results: [],
  methods: [],
  saveAttempted: false,
  receipt: null
};
const run = {
  run_id: 'protected-run',
  root_id: 'protected-run',
  parent_run_id: null,
  definition: JSON.stringify(definition),
  snapshot: JSON.stringify({ host }),
  status: 'active'
};
const reader = {
  validators: { definition: JSON.parse, snapshot: JSON.parse, correspondence: () => {} },
  parse: JSON.parse,
  validateCheckpoint: (snapshot, storedDefinition) => {
    assert.ok(snapshot && storedDefinition.config);
  }
};

function fixture(rows = authorityRows) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push([sql, params ?? []]);
      if (sql === DOCUMENT_AUTHORITY_ROWS_SQL) return { rows };
      assert.deepEqual(params, [run.root_id]);
      return { rows: [root] };
    }
  };
}

test('protected view uses a single stored authority read and shares scope and Host validation', async () => {
  const transaction = fixture();
  const result = await readProtectedSessionViewAsync(transaction, run, reader);
  assert.deepEqual(result.snapshot, { host });
  assert.deepEqual(transaction.calls, [
    ['SELECT * FROM roots WHERE root_id=$1', [run.root_id]],
    [DOCUMENT_AUTHORITY_ROWS_SQL, []]
  ]);
  assert.doesNotThrow(() =>
    validateProtectedSessionView(
      run,
      result,
      validateDocumentAuthorityRows(authorityRows, JSON.parse)
    )
  );
});

test('protected view fails closed on absent, duplicate and cross-authority rows, child rows and mismatched Host', async () => {
  await assert.rejects(readProtectedSessionViewAsync(fixture([]), run, reader), {
    code: 'DOCUMENT_AUTHORITY_UNAVAILABLE'
  });
  await assert.rejects(
    readProtectedSessionViewAsync(fixture([...authorityRows, ...authorityRows]), run, reader),
    { code: 'DOCUMENT_AUTHORITY_UNAVAILABLE' }
  );
  await assert.rejects(
    readProtectedSessionViewAsync(
      fixture([
        {
          singleton: 1,
          fact: JSON.stringify({
            ...authority,
            libraryId: 'library-b'
          })
        }
      ]),
      run,
      reader
    ),
    { code: 'PROTECTED_SCOPE_MISMATCH' }
  );
  await assert.rejects(
    readProtectedSessionViewAsync(fixture(), { ...run, parent_run_id: 'other-run' }, reader),
    { code: 'PROTECTED_SCOPE_MISMATCH' }
  );
  await assert.rejects(
    readProtectedSessionViewAsync(
      fixture(),
      {
        ...run,
        snapshot: JSON.stringify({
          host: { ...host, protection: { ...host.protection, authorityId: 'other-authority' } }
        })
      },
      reader
    ),
    { message: 'Invalid protected Host snapshot' }
  );
});

test('an invalid checkpoint fails before reading authority and cannot yield a protected view', async () => {
  const transaction = fixture();
  await assert.rejects(
    readProtectedSessionViewAsync(transaction, run, {
      ...reader,
      validateCheckpoint() {
        throw new Error('invalid checkpoint');
      }
    }),
    { message: 'invalid checkpoint' }
  );
  assert.equal(transaction.calls.length, 1);
});
