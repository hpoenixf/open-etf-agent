import { validateArtifactProtection } from '../artifacts/store.mts';
import { DOCUMENT_REVOCATION_PROFILE, validateDocumentAuthority } from '../artifacts/source.mts';
import { readSessionRowViewAsync } from './row-view.mts';
import { validateProtectedHostSnapshot } from '../tools/host.mts';

export const DOCUMENT_AUTHORITY_ROWS_SQL = 'SELECT * FROM document_authority';

import type { RunRow, RootRow, Validators } from './row-view.mts';

type Scope = { readonly authorityId: string; readonly libraryId: string };
type Authority = Scope & { readonly schemaVersion: 'document-authority@1' };
type ScopeRow = Pick<RunRow, 'run_id' | 'root_id' | 'parent_run_id'>;
type Definition = { readonly config: { readonly documentProtection?: Scope } };
type Snapshot = { readonly host?: unknown };
type AuthorityRow = { readonly singleton: unknown; readonly fact: string };
type Parse = (bytes: string, maximum: number) => unknown;

interface ProtectedTransaction<T extends RootRow> {
  query(sql: typeof DOCUMENT_AUTHORITY_ROWS_SQL): Promise<{ rows: AuthorityRow[] }>;
  query(sql: string, params: [string]): Promise<{ rows: T[] }>;
}

function refuse(code: string): never {
  throw Object.assign(new Error(code), { code });
}

export function validateDocumentAuthorityRows(
  rows: readonly AuthorityRow[],
  parse: Parse
): Authority {
  if (rows.length !== 1 || rows[0].singleton !== 1) refuse('DOCUMENT_AUTHORITY_UNAVAILABLE');
  return validateDocumentAuthority(parse(rows[0].fact, 4096));
}

export function validateProtectedSessionScope(
  row: ScopeRow,
  definition: Definition,
  authority: Scope
) {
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

export function protectedSessionArtifactScope(row: ScopeRow, authority: Scope) {
  return validateArtifactProtection({
    profile: DOCUMENT_REVOCATION_PROFILE,
    authorityId: authority.authorityId,
    libraryId: authority.libraryId,
    rootId: row.root_id,
    runId: row.run_id
  });
}

export function validateProtectedSessionView(
  row: ScopeRow,
  state: { definition: Definition; snapshot: Snapshot },
  authority: Scope
) {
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
export function readProtectedSessionViewAsync<
  R extends RunRow,
  T extends RootRow,
  D extends Definition,
  S extends Snapshot
>(
  transaction: ProtectedTransaction<T>,
  row: R,
  {
    validators,
    parse,
    validateCheckpoint
  }: {
    validators: Validators<R, T, D, S>;
    parse: Parse;
    validateCheckpoint: (snapshot: S, definition: D) => void;
  }
) {
  return readSessionRowViewAsync(transaction, row, validators, async (tx, storedRun, state) => {
    validateCheckpoint(state.snapshot, state.definition);
    const { rows } = await tx.query(DOCUMENT_AUTHORITY_ROWS_SQL);
    validateProtectedSessionView(storedRun, state, validateDocumentAuthorityRows(rows, parse));
  });
}
