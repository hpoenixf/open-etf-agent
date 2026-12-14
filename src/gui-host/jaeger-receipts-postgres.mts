import {
  withPostgresRuntimeScope,
  type PostgresTransaction
} from '../postgres/async-transaction.mts';
import { postgresOwnerScope, validPostgresScopeName } from '../postgres/owner-scope.mts';
import { jaegerReceiptTables } from '../postgres/schema.mts';
import {
  maxReceipts,
  receiptRetentionMs,
  receiptSweepIntervalMs,
  validId,
  validTime,
  type TraceSettlement
} from './jaeger-receipt-contract.mts';

type Workspace = { workspace: string; connectionString: string; identity: string };
type Clock = { started: number; high: number; swept: number; allocated: number };
const code = (name: string) => Object.assign(new Error(name), { code: name });

export function createPostgresJaegerReceipts(
  { workspace, connectionString, identity }: Workspace,
  now: () => number = Date.now
) {
  if (!validPostgresScopeName(workspace) || !connectionString) throw code('JAEGER_RECEIPT_SCOPE');
  if (typeof identity !== 'string' || !/^[a-f0-9]{64}$/.test(identity))
    throw code('JAEGER_RECEIPT_IDENTITY_CONFIG');
  let protocol;
  try {
    protocol = new URL(connectionString).protocol;
  } catch {
    throw code('JAEGER_RECEIPT_DATABASE_CONFIG');
  }
  if (!['postgres:', 'postgresql:'].includes(protocol))
    throw code('JAEGER_RECEIPT_DATABASE_CONFIG');
  const scope = postgresOwnerScope({ workspace, namespace: 'owner' }, 'jaeger-receipts');
  function transaction<T>(act: (tx: PostgresTransaction) => Promise<T>) {
    return withPostgresRuntimeScope(connectionString, { scope }, (tx, tables) => {
      if (!jaegerReceiptTables.every((table) => tables.includes(table)))
        throw code('JAEGER_RECEIPT_SCHEMA_REQUIRED');
      return act(tx);
    });
  }
  async function currentIdentity(tx: PostgresTransaction) {
    return (await tx.query<{ identity: string }>('SELECT identity FROM jaeger_receipt_owner'))
      .rows[0]?.identity;
  }
  function currentTime() {
    const value = now();
    if (!validTime(value)) throw code('JAEGER_RECEIPT_CLOCK');
    return value;
  }
  async function apply<T>(
    forceSweep: boolean,
    work: (tx: PostgresTransaction, clock: Clock, trusted: boolean) => Promise<T>
  ) {
    const time = currentTime();
    return transaction(async (tx) => {
      const {
        rows: [clock]
      } = await tx.query<Clock>('SELECT started, high, swept, allocated FROM jaeger_receipt_clock');
      // Missing binding is not permission to replay. Only an explicitly new
      // workspace should initialize; runtime calls never initialize.
      if (!clock) throw code('JAEGER_RECEIPT_BINDING_REQUIRED');
      if ((await currentIdentity(tx)) !== identity) throw code('JAEGER_RECEIPT_IDENTITY_MISMATCH');
      const high = Math.max(time, clock.high);
      const sweep = forceSweep || high - clock.swept >= receiptSweepIntervalMs;
      if (sweep)
        await tx.query(
          'UPDATE jaeger_receipt_slots SET trace_id=NULL, recorded=NULL, state=NULL WHERE recorded <= $1',
          [high - receiptRetentionMs]
        );
      if (high !== clock.high || sweep)
        await tx.query('UPDATE jaeger_receipt_clock SET high=$1, swept=$2', [
          high,
          sweep ? high : clock.swept
        ]);
      return work(tx, { ...clock, high }, time === high);
    });
  }
  return {
    // A trusted setup step for a fresh binding only. An old file-backed
    // Workspace needs an explicit cutover strategy; this API does not read it.
    async initializeFresh() {
      const time = currentTime();
      await transaction(async (tx) => {
        const known = await currentIdentity(tx);
        if (known !== identity) {
          const existing = await tx.query('SELECT 1 FROM jaeger_receipt_clock');
          if (known !== undefined || existing.rowCount)
            throw code('JAEGER_RECEIPT_IDENTITY_MISMATCH');
          await tx.query('INSERT INTO jaeger_receipt_owner (identity) VALUES ($1)', [identity]);
        } else if (known !== undefined) {
          // A lost clock must not be recreated from an identity alone.
          const existing = await tx.query('SELECT 1 FROM jaeger_receipt_clock');
          if (!existing.rowCount) throw code('JAEGER_RECEIPT_BINDING_REQUIRED');
        }
        await tx.query(
          'INSERT INTO jaeger_receipt_clock (started, high, swept, allocated) VALUES ($1, $1, 0, 0) ON CONFLICT(scope) DO NOTHING',
          [time]
        );
      });
    },
    async sweep() {
      await apply(true, async () => undefined);
    },
    async begin(traceId: string, admittedAt: unknown) {
      if (!validId(traceId) || !validTime(admittedAt)) return false;
      return apply(false, async (tx, { started, high, allocated }, trusted) => {
        if (
          !trusted ||
          admittedAt < started ||
          admittedAt > high ||
          admittedAt <= high - receiptRetentionMs
        )
          return false;
        const duplicate = await tx.query(
          'SELECT slot FROM jaeger_receipt_slots WHERE trace_id=$1',
          [traceId]
        );
        if (duplicate.rowCount) return false;
        const {
          rows: [reuse]
        } = await tx.query<{ slot: number }>(
          'SELECT slot FROM jaeger_receipt_slots WHERE trace_id IS NULL ORDER BY slot LIMIT 1'
        );
        if (reuse)
          await tx.query(
            "UPDATE jaeger_receipt_slots SET trace_id=$1, recorded=$2, state='unknown' WHERE slot=$3",
            [traceId, high, reuse.slot]
          );
        else {
          if (allocated >= maxReceipts) return false;
          const next = allocated + 1;
          await tx.query(
            "INSERT INTO jaeger_receipt_slots (slot, trace_id, recorded, state) VALUES ($1, $2, $3, 'unknown')",
            [next, traceId, high]
          );
          await tx.query('UPDATE jaeger_receipt_clock SET allocated=$1', [next]);
        }
        return true;
      });
    },
    async settle(traceId: string, state: TraceSettlement) {
      if (!validId(traceId) || !['transport-accepted', 'rejected', 'partial'].includes(state))
        return;
      await apply(false, async (tx, { high }) => {
        await tx.query(
          "UPDATE jaeger_receipt_slots SET state=$1 WHERE trace_id=$2 AND state='unknown' AND recorded>$3",
          [state, traceId, high - receiptRetentionMs]
        );
      });
    }
  };
}
