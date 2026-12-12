import {
  preparePostgresOwner,
  withExistingPostgresSession,
  withPostgresDispatchProof,
  type PostgresTransaction
} from '../../src/postgres/async-transaction.mts';
import type { PostgresBinding } from '../../src/postgres/owner-scope.mts';

declare const session: PostgresBinding;
declare const admission: PostgresBinding;
declare const tx: PostgresTransaction;

const result: Promise<number> = withExistingPostgresSession(
  session,
  { profileVersions: [3, 6] },
  async (scope, tables, version) => {
    // @ts-expect-error the connection's qualified table list cannot be mutated
    tables.push('extra');
    const receipt = await scope.query<{ sequence: number }>('SELECT sequence FROM requests');
    return receipt.rows[0]?.sequence ?? version;
  }
);
const proof: Promise<string> = withPostgresDispatchProof(
  session,
  admission,
  async () => ({ token: 'proof' }),
  (_admission, state) => {
    // @ts-expect-error admission cannot assume a field absent from the Session projection
    void state.charge;
    return state.token;
  }
);
void [result, proof];

// @ts-expect-error a native statement never exposes synchronous rows
void tx.query('SELECT 1').rows;
void withExistingPostgresSession(
  session,
  // @ts-expect-error one profile constraint is required, not both
  { profileVersion: 2, profileVersions: [2] },
  () => undefined
);
// @ts-expect-error raw strings are not a qualified Session binding
void withExistingPostgresSession('scope', { profileVersion: 2 }, () => undefined);
// @ts-expect-error owner records distinguish admission from session, not turn locks
void preparePostgresOwner(session, { kind: 'conversation-turn-order' });
