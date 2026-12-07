import { validateArtifactProtection } from './artifacts.mjs';
import { DOCUMENT_REVOCATION_PROFILE, validateDocumentAuthority } from './source.mjs';
import { readSessionRowViewAsync } from './session-row-view.mjs';
import { validateProtectedHostSnapshot } from './tools.mjs';

export const DOCUMENT_AUTHORITY_ROWS_SQL = 'SELECT * FROM document_authority';

function refuse(code) {
  throw Object.assign(new Error(code), { code });
}

export function validateDocumentAuthorityRows(rows, parse) {
  if (rows.length !== 1 || rows[0].singleton !== 1) refuse('DOCUMENT_AUTHORITY_UNAVAILABLE');
  return validateDocumentAuthority(parse(rows[0].fact, 4096));
}

export function validateProtectedSessionScope(row, definition, authority) {
  const scope = definition.config.documentProtection;
  if (
    row.parent_run_id !== null ||
    row.root_id !== row.run_id ||
    !scope ||
    Object.keys(scope).length !== 2 ||
    !Object.hasOwn(scope, 'authorityId') ||
    !Object.hasOwn(scope, 'libraryId') ||
    scope.authorityId !== authority.authorityId ||
    scope.libraryId !== authority.libraryId
  )
    refuse('PROTECTED_SCOPE_MISMATCH');
}

export function protectedSessionArtifactScope(row, authority) {
  return validateArtifactProtection({
    profile: DOCUMENT_REVOCATION_PROFILE,
    authorityId: authority.authorityId,
    libraryId: authority.libraryId,
    rootId: row.root_id,
    runId: row.run_id
  });
}

export function validateProtectedSessionView(row, state, authority) {
  validateProtectedSessionScope(row, state.definition, authority);
  if (state.snapshot.host) {
    validateProtectedHostSnapshot(
      state.snapshot.host,
      protectedSessionArtifactScope(row, authority)
    );
  }
}

// Caller supplies the original Session's stored-row codecs and Runtime validator,
// and holds one qualified Session transaction for Run, Root and authority reads.
// This is a checkpoint view, not permission to consume a source or deliver an artifact.
export function readProtectedSessionViewAsync(
  transaction,
  row,
  { validators, parse, validateCheckpoint }
) {
  return readSessionRowViewAsync(transaction, row, validators, async (tx, storedRun, state) => {
    validateCheckpoint(state.snapshot, state.definition);
    const { rows } = await tx.query(DOCUMENT_AUTHORITY_ROWS_SQL);
    validateProtectedSessionView(storedRun, state, validateDocumentAuthorityRows(rows, parse));
  });
}
