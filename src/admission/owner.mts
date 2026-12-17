import {
  withTerminalAdmissionOwner,
  revokeActiveAdmissionOwner,
  fenceExpiredAdmissionOwner,
  withAdmissionDispatchOwner,
  withPostgresAdmissionSettlementOwner
} from '../session/owner.mts';
import { requireDeclaredPostgresBinding } from '../postgres/runtime-selection.mts';
import { readAdmissionReservation } from './reservation.mts';
import { originalProviderUsage, type ProviderUsage } from '../providers/request-usage.mts';
import {
  attachRequestUsage,
  expireWaiting,
  saveRequestUsage,
  type UsageTicket
} from './request-usage.mts';
import { admissionTransitionStatement } from './transition.mts';
import { localRows } from '../runtime/local-rows.mts';
import { assertAdmissionWorkspace } from '../postgres/owner-binding.mts';
import { preparePostgresOwner, withPostgresRuntimeScope } from '../postgres/async-transaction.mts';
import { postgresOwnerScope } from '../postgres/owner-scope.mts';
import { randomUUID, createHash } from 'node:crypto';
import { lstatSync, openSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureSafeDirectory, safeDirectory } from '../storage/files.mts';
import {
  projectExactGoModelDenial,
  isExactGoMimoGateway,
  GO_DEEPSEEK_MODEL,
  GO_MIMO_MODEL,
  GO_GLM_MODEL,
  projectProviderProtocolDiagnostic,
  PROVIDER_IDLE_CODE
} from '../providers/chat.mts';
import {
  isOpenAIResponsesGateway,
  OPENAI_RESPONSES_MODEL
} from '../providers/openai-responses.mts';
import { projectModelReservation } from '../composition/runtime.mts';

import type { PostgresTransaction } from '../postgres/async-transaction.mts';
import type { PostgresBinding } from '../postgres/owner-scope.mts';
import type {
  Reservation,
  ReservationKey,
  AdmissionOptions,
  CapacityRow,
  RequestRow,
  State,
  Ticket,
  TicketIdentity,
  StopRecord,
  ReleaseRecord,
  Expiry,
  ExpiryStop,
  StopView,
  StopRequest,
  TerminalProof,
  ReleasePolicy,
  ReleaseIntent,
  ReleaseEvent,
  TicketView,
  Snapshot,
  RunView,
  Session,
  ReleaseRequest,
  RecoveryRequest,
  Recovery,
  Maintenance,
  MaintenanceOp,
  MaintenanceItem,
  MaintenanceResult,
  Rejection,
  NextInput,
  Gateway,
  BindRun,
  WrapOptions,
  BoundGateway
} from './contracts.mts';
import { readRow, readRows, readCount, type Steps } from './effects.mts';

type ProjectedProof = Pick<
  TerminalProof,
  'runId' | 'rootId' | 'fence' | 'modelOrdinal' | 'snapshotSha256'
> & {
  status: string;
  rootStatus: string;
  leaseUntil: number;
  gatewayOutcome: string;
};
type AdmissionTransaction = {
  query(sql: string, params: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
};

function codeOf(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : '';
}
const isObject = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';
const APP_ID = 0x4f454144;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const canonical = (v: unknown) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]])
        )
      : x
  );
const digest = (v: unknown) => createHash('sha256').update(canonical(v)).digest('hex');
const knownPredispatch = new WeakSet<object>(),
  settledEmptyFinalStops = new WeakSet<object>(),
  directOwners = new WeakSet<object>();
const settledRejectionReasons = new WeakMap<object, Rejection['reason']>();
export const isSettledFinalRejection = (error: unknown) =>
  isObject(error) && finalOnlyFallback(settledRejectionReasons.get(error));
export const isSettledEmptyFinalStop = (error: unknown) =>
  isObject(error) && settledEmptyFinalStops.has(error);
export const projectSettledModelRejection = (error: unknown) =>
  isObject(error) ? (settledRejectionReasons.get(error) ?? null) : null;
const finalOnlyFallback = (reason: unknown) =>
  reason === 'empty-final-stop' || reason === 'tool-calls-on-final';
export const isKnownAdmissionNonDispatch = (error: unknown) =>
  isObject(error) && knownPredispatch.has(error);
function nonDispatchError(code: string) {
  const error = Object.assign(new Error(code), { code });
  knownPredispatch.add(error);
  return error;
}
const occupiedStates = ['admitted', 'dispatched', 'unknown'];
const active = "('" + occupiedStates.join("','") + "')";
const reservationId = ({ rootId, modelOrdinal }: ReservationKey) =>
  createHash('sha256')
    .update(JSON.stringify([rootId, 'model', modelOrdinal]))
    .digest('hex');

const capacitySql = 'SELECT route_id, max_queue, capacity_limit FROM capacity WHERE id = 1';

function validateCapacityGroup(
  group: CapacityRow,
  routeId: string,
  maxQueue: number,
  requestedCapacity?: number
) {
  if (
    group.route_id !== routeId ||
    group.max_queue !== maxQueue ||
    (requestedCapacity !== undefined &&
      group.capacity_limit !== null &&
      group.capacity_limit !== requestedCapacity)
  )
    fail('ADMISSION_GROUP_MISMATCH');
}

// Registration checks see the owner profile and its capacity group at one point in time.
export async function readPostgresAdmissionGroup(
  postgres: PostgresBinding,
  routeId: string,
  maxQueue = 8,
  requestedCapacity?: number
): Promise<CapacityRow> {
  let group: CapacityRow | undefined;
  await preparePostgresOwner(
    postgres,
    { kind: 'admission', profileVersion: 1, readOnly: true },
    async ({ query }) => {
      [group] = (await query<CapacityRow>(capacitySql)).rows;
      if (!group) fail('ADMISSION_OWNER_MISSING');
      validateCapacityGroup(group, routeId, maxQueue, requestedCapacity);
    }
  );
  if (!group) fail('ADMISSION_OWNER_MISSING');
  return group;
}

// One local capacity group, not a provider registry or a billing owner.
// A dispatched request stays occupied until its original Gateway returns.
export function createSharedAdmission(options: AdmissionOptions) {
  if (options?.postgres !== undefined)
    return options.readOnly === true
      ? openPostgresAdmissionReader(options)
      : openPostgresAdmissionWriter(options);
  return openAdmissionOwner(options);
}

export function openPostgresAdmissionReader(options: AdmissionOptions) {
  if (!options.postgres) fail('POSTGRES_CONFIG');
  return openAdmissionOwner({ ...options, readOnly: true, existingOnly: true }, 'native-reader');
}

export function openPostgresAdmissionWriter(options: AdmissionOptions) {
  if (!options.postgres || (options.readOnly !== undefined && options.readOnly !== false))
    fail('POSTGRES_CONFIG');
  return openAdmissionOwner(options, 'native-writer');
}

async function openAdmissionOwner(
  {
    directory,
    routeId,
    maxQueue = 8,
    pollMs = 20,
    queueTimeoutMs = 30000,
    readOnly = false,
    existingOnly = false,
    capacity: requestedCapacity,
    maxAttempts,
    postgres
  }: AdmissionOptions,
  implementation: 'compatibility' | 'native-reader' | 'native-writer' = 'compatibility'
) {
  const nativeReader = implementation === 'native-reader',
    nativeWriter = implementation === 'native-writer';
  let nativeClosed = false;
  let capacity = requestedCapacity ?? 1;
  if (
    typeof readOnly !== 'boolean' ||
    typeof existingOnly !== 'boolean' ||
    typeof routeId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}$/.test(routeId) ||
    ![1, 5].includes(capacity) ||
    (maxAttempts !== undefined &&
      (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100)) ||
    !Number.isSafeInteger(maxQueue) ||
    maxQueue < 1 ||
    maxQueue > 64 ||
    !Number.isSafeInteger(pollMs) ||
    pollMs < 1 ||
    pollMs > 1000 ||
    !Number.isSafeInteger(queueTimeoutMs) ||
    queueTimeoutMs < 1 ||
    queueTimeoutMs > 300000
  )
    fail('INVALID_ADMISSION_CONFIG');
  async function openLocal() {
    if (!directory) fail('INVALID_ADMISSION_CONFIG');
    const { DatabaseSync } = await import('node:sqlite');
    const root = await (readOnly || existingOnly
      ? safeDirectory(directory)
      : ensureSafeDirectory(directory));
    const filename = join(root, 'admission.sqlite');
    for (const path of [filename, `${filename}-journal`, `${filename}-wal`, `${filename}-shm`]) {
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
          fail('UNSAFE_ADMISSION_FILE');
      } catch (error) {
        if (codeOf(error) !== 'ENOENT') throw error;
        if (existingOnly && path === filename) fail('ADMISSION_OWNER_MISSING');
      }
    }
    if (!readOnly && !existingOnly) {
      try {
        closeSync(openSync(filename, 'wx', 0o600));
      } catch (error) {
        if (codeOf(error) !== 'EEXIST') throw error;
      }
    }
    const db = localRows(new DatabaseSync(filename, { readOnly }));
    if (readOnly) db.exec('PRAGMA query_only=ON');
    db.exec('PRAGMA busy_timeout=1000');
    const transaction = <T,>(fn: () => T, reading = false): T => {
      db.exec(reading ? 'SAVEPOINT admission_read' : 'BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec(reading ? 'RELEASE admission_read' : 'COMMIT');
        return result;
      } catch (error) {
        db.exec(reading ? 'ROLLBACK TO admission_read; RELEASE admission_read' : 'ROLLBACK');
        throw error;
      }
    };
    try {
      const initialize = () => {
        const app = db.row('PRAGMA application_id').application_id;
        if (
          !readOnly &&
          !existingOnly &&
          app === 0 &&
          db.row("SELECT count(*) AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").n === 0
        ) {
          db.exec(`PRAGMA application_id=${APP_ID};
          CREATE TABLE capacity (id INTEGER PRIMARY KEY CHECK(id=1), route_id TEXT NOT NULL, max_queue INTEGER NOT NULL) STRICT;
          CREATE TABLE requests (sequence INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE, reservation_id TEXT NOT NULL UNIQUE, root_id TEXT NOT NULL, run_id TEXT NOT NULL, model_ordinal INTEGER NOT NULL, round INTEGER NOT NULL, input_hash TEXT NOT NULL, owner TEXT NOT NULL, fence INTEGER NOT NULL, deadline_at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('queued','admitted','dispatched','completed','cancelled','unknown')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) STRICT;`);
          db.change('INSERT INTO capacity VALUES (1,$1,$2)', routeId, maxQueue);
        } else if (app !== APP_ID) fail('FOREIGN_ADMISSION_DATABASE');
        const group = db.row('SELECT route_id,max_queue FROM capacity WHERE id=1');
        if (group?.route_id !== routeId || group?.max_queue !== maxQueue)
          fail('ADMISSION_GROUP_MISMATCH');
      };
      if (readOnly) initialize();
      else transaction(initialize);
    } catch (error) {
      db.close();
      throw error;
    }

    return { db, transaction };
  }
  type Local = Awaited<ReturnType<typeof openLocal>>;
  let db: Local['db'], transaction: Local['transaction'];
  const checkGroup = (group: CapacityRow) => {
    validateCapacityGroup(group, routeId, maxQueue, requestedCapacity);
    if (group.capacity_limit !== null) capacity = group.capacity_limit;
  };
  function inspectForAdmission(session: Session, runId: string) {
    if (!session.inspectAsync) fail('ADMISSION_SESSION_AUTHORITY_REQUIRED');
    return session.inspectAsync(runId);
  }
  function nativeBinding(): PostgresBinding {
    if (!postgres) fail('POSTGRES_CONFIG');
    return postgres;
  }
  const postgresScope = postgres ? postgresOwnerScope(postgres, 'admission') : undefined;
  const nativeAdmission = <T,>(
    work: (tx: PostgresTransaction, tables: readonly string[]) => Promise<T>,
    readOnly = false
  ): Promise<T> => {
    if (!postgres || !postgresScope) fail('POSTGRES_CONFIG');
    if (nativeClosed) fail('POSTGRES_OWNER_CLOSED');
    return withPostgresRuntimeScope(
      postgres.connectionString,
      { scope: postgresScope, readOnly },
      work
    );
  };

  if (nativeReader) {
    if (!postgres) fail('POSTGRES_CONFIG');
    const group = await readPostgresAdmissionGroup(postgres, routeId, maxQueue, requestedCapacity);
    capacity = group.capacity_limit ?? capacity;
  } else if (postgres !== undefined) {
    let group: CapacityRow | undefined;
    const readCapacity = async ({ query }: PostgresTransaction) => {
      const [current] = (await query<CapacityRow>(capacitySql)).rows;
      if (current) checkGroup(current);
      return current;
    };
    const groupOptions = { kind: 'admission' as const, profileVersion: 1, readOnly, existingOnly };
    const inspect = async (tx: PostgresTransaction) => {
      group = await readCapacity(tx);
    };
    await preparePostgresOwner(postgres, groupOptions, inspect);
    if (!group && (readOnly || existingOnly)) fail('ADMISSION_OWNER_MISSING');
    if (!group || (!readOnly && requestedCapacity !== undefined && group.capacity_limit === null)) {
      await nativeAdmission(async (scope) => {
        const locked = await readCapacity(scope);
        if (!locked) {
          if (existingOnly) fail('ADMISSION_OWNER_MISSING');
          await scope.query(
            'INSERT INTO capacity(id, route_id, max_queue, capacity_limit) VALUES (1, $1, $2, $3)',
            [routeId, maxQueue, requestedCapacity ?? null]
          );
        } else if (locked.capacity_limit === null && requestedCapacity !== undefined) {
          await scope.query('UPDATE capacity SET capacity_limit = $1 WHERE id = 1', [
            requestedCapacity
          ]);
        }
      });
    }
  } else {
    requireDeclaredPostgresBinding(postgres);
    ({ db, transaction } = await openLocal());
  }

  const consistentRead = <T,>(operation: () => T) => transaction(operation, true);
  const hasReleaseTable = () => Boolean(db.hasTable('local_releases'));
  const releaseFor = (ticketId: string): ReleaseRecord | null | undefined =>
    hasReleaseTable() ? db.row('SELECT * FROM local_releases WHERE ticket_id=$1', ticketId) : null;
  const identityFor = ({
    ticketId,
    reservationId,
    rootId,
    runId,
    modelOrdinal,
    inputHash,
    owner,
    fence
  }: Ticket): TicketIdentity => ({
    routeId,
    ticketId,
    reservationId,
    rootId,
    runId,
    modelOrdinal,
    inputHash,
    owner,
    fence
  });
  // Session owns the locked snapshot. Verify the exact terminal projection
  // before persisting it, just as we do when reading a prior release.
  function requireTerminalProof(
    p: ProjectedProof | null,
    ticket: Ticket
  ): asserts p is TerminalProof {
    if (
      !p ||
      Object.keys(p).sort().join(',') !==
        [
          'runId',
          'rootId',
          'fence',
          'modelOrdinal',
          'snapshotSha256',
          'status',
          'rootStatus',
          'leaseUntil',
          'gatewayOutcome'
        ]
          .sort()
          .join(',') ||
      p.runId !== ticket.runId ||
      p.rootId !== ticket.rootId ||
      p.fence !== ticket.fence ||
      p.modelOrdinal !== ticket.modelOrdinal ||
      !['completed', 'failed', 'cancelled'].includes(p.status) ||
      !['completed', 'failed', 'cancelled'].includes(p.rootStatus) ||
      p.leaseUntil !== 0 ||
      p.gatewayOutcome !== 'unknown' ||
      typeof p.snapshotSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(p.snapshotSha256)
    )
      fail('ADMISSION_RELEASE_CORRUPT');
  }
  const validateRelease = (
    ticket: Ticket | undefined,
    record?: ReleaseRecord | null
  ): ReleaseEvent | null => {
    if (!record) return null;
    let e: ReleaseEvent;
    try {
      e = JSON.parse(record.event);
    } catch {
      fail('ADMISSION_RELEASE_CORRUPT');
    }
    const automatic = e?.policy === 'two-hour-local-release@1';
    const fields = [
      ...(automatic ? ['expiry'] : []),
      'schemaVersion',
      'policy',
      'operationId',
      'identity',
      'expectedTicketSha256',
      'reason',
      'acknowledgements',
      'terminalProof',
      'releasedAt',
      'remoteOutcome',
      'businessOutcome',
      'billingOutcome',
      'refund',
      'replay'
    ];
    if (
      !e ||
      typeof e !== 'object' ||
      Array.isArray(e) ||
      Object.keys(e).sort().join(',') !== fields.sort().join(',') ||
      !ticket ||
      ticket.state !== 'unknown' ||
      e.schemaVersion !== 'admission-local-release@1' ||
      !['manual-local-release', 'two-hour-local-release@1'].includes(e.policy) ||
      record.ticket_id !== ticket.ticketId ||
      record.operation_id !== e.operationId ||
      typeof e.operationId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(e.operationId) ||
      typeof e.reason !== 'string' ||
      !e.reason.trim() ||
      Buffer.byteLength(e.reason) > 1000 ||
      canonical(e.identity) !== canonical(identityFor(ticket)) ||
      e.expectedTicketSha256 !== digest({ routeId, ...ticket }) ||
      canonical(e.acknowledgements) !==
        canonical({ preserveUnknown: true, noReplay: true, noRefund: true }) ||
      e.remoteOutcome !== 'unknown' ||
      e.businessOutcome !== 'unknown' ||
      e.billingOutcome !== 'unknown' ||
      e.refund !== false ||
      e.replay !== false ||
      !Number.isSafeInteger(e.releasedAt) ||
      e.releasedAt < 1
    )
      fail('ADMISSION_RELEASE_CORRUPT');
    requireTerminalProof(e.terminalProof, ticket);
    if (automatic) {
      const x = e.expiry;
      if (
        !x ||
        Object.keys(x).sort().join(',') !==
          ['origin', 'createdAt', 'dueAt', 'observedAt'].sort().join(',') ||
        x.origin !== 'createdAt-includes-queue' ||
        !Number.isSafeInteger(x.createdAt) ||
        x.createdAt < 1 ||
        !Number.isSafeInteger(x.dueAt) ||
        x.dueAt < 1 ||
        x.createdAt !== ticket.createdAt ||
        x.dueAt !== ticket.createdAt + 7200000 ||
        !Number.isSafeInteger(x.observedAt) ||
        x.observedAt <= x.dueAt ||
        e.releasedAt !== x.observedAt ||
        e.operationId !==
          'two-hour-' + digest({ routeId, ticketId: ticket.ticketId, createdAt: ticket.createdAt })
      )
        fail('ADMISSION_RELEASE_CORRUPT');
    }
    const intent = Object.fromEntries(
      [
        'operationId',
        'identity',
        'expectedTicketSha256',
        'reason',
        'acknowledgements',
        ...(automatic ? ['policy', 'expiry'] : [])
      ].map((k) => [k, Reflect.get(e, k)])
    );
    if (record.intent_hash !== digest(intent)) fail('ADMISSION_RELEASE_CORRUPT');
    return e;
  };
  const hasStopTable = () => Boolean(db.hasTable('expiry_stops'));
  const readStop = (ticketId: string): StopRecord | null | undefined =>
    hasStopTable() ? db.row('SELECT * FROM expiry_stops WHERE ticket_id=$1', ticketId) : null;
  const stopFor = (
    ticket: Ticket,
    record: StopRecord | null | undefined = readStop(ticket.ticketId)
  ): ExpiryStop | null => {
    if (!record) return null;
    let event: ExpiryStop;
    try {
      event = JSON.parse(record.event);
    } catch {
      fail('ADMISSION_STOP_CORRUPT');
    }
    const original = event?.ticket;
    const stable = (value: Ticket) =>
      Object.fromEntries(
        Object.entries(value ?? {}).filter(([k]) => !['state', 'updatedAt'].includes(k))
      );
    if (
      !event ||
      Object.keys(event).sort().join(',') !==
        [
          'schemaVersion',
          'policy',
          'ticket',
          'originalTicketSha256',
          'createdAt',
          'dueAt',
          'observedAt',
          'localEffect',
          'remoteOutcome'
        ]
          .sort()
          .join(',') ||
      event.schemaVersion !== 'admission-expiry-stop@1' ||
      event.policy !== 'two-hour-local-revocation@1' ||
      event.localEffect !== 'logical-adoption-revocation' ||
      event.remoteOutcome !== 'unknown' ||
      record.ticket_id !== ticket.ticketId ||
      record.event_hash !== digest(event) ||
      !original ||
      original.state !== 'dispatched' ||
      ticket.state !== 'unknown' ||
      canonical(stable(original)) !== canonical(stable(ticket)) ||
      event.originalTicketSha256 !== digest({ routeId, ...original }) ||
      event.createdAt !== ticket.createdAt ||
      !Number.isSafeInteger(event.createdAt) ||
      event.createdAt < 1 ||
      !Number.isSafeInteger(event.dueAt) ||
      event.dueAt !== event.createdAt + 7200000 ||
      !Number.isSafeInteger(event.observedAt) ||
      event.observedAt <= event.dueAt
    )
      fail('ADMISSION_STOP_CORRUPT');
    return event;
  };
  function* ticketAndStopSteps(ticketId: string): Steps<StopView> {
    const current = yield* readRow<Ticket>(
      `SELECT ${ticketColumns} FROM requests WHERE request_id=$1`,
      ticketId
    );
    if (!current) fail('ADMISSION_TICKET_MISSING');
    const stop = (yield ['hasTable', 'expiry_stops'])
      ? yield* readRow<StopRecord>('SELECT * FROM expiry_stops WHERE ticket_id=$1', ticketId)
      : null;
    return { current, prior: stopFor(current, stop ?? null) };
  }
  const ticketAndStop = (ticketId: string) =>
    consistentRead(() => runSyncSteps(ticketAndStopSteps(ticketId)));
  const readPostgresTicketAndStop = (ticketId: string) =>
    nativeAdmission((tx, tables) => runNativeSteps(ticketAndStopSteps(ticketId), tx, tables), true);
  const revokeExpired = (session: Session, ticketId: string, observedAt: number): ExpiryStop => {
    const ticket = row(ticketId);
    if (!ticket || ticket.state !== 'dispatched') fail('ADMISSION_STOP_STATE');
    if (
      !Number.isSafeInteger(observedAt) ||
      !Number.isSafeInteger(ticket.createdAt) ||
      ticket.createdAt < 1 ||
      !Number.isSafeInteger(ticket.createdAt + 7200000) ||
      observedAt <= ticket.createdAt + 7200000
    )
      fail('ADMISSION_STOP_NOT_DUE');
    return revokeActiveAdmissionOwner(session, ticket, () =>
      transaction(() => {
        const current = row(ticketId);
        if (!current || canonical(current) !== canonical(ticket)) fail('ADMISSION_STOP_CAS');
        const prior = stopFor(current);
        if (prior) return prior;
        if (!hasStopTable())
          db.exec(
            'CREATE TABLE expiry_stops (ticket_id TEXT PRIMARY KEY REFERENCES requests(request_id),event_hash TEXT NOT NULL,event TEXT NOT NULL) STRICT'
          );
        const event: ExpiryStop = {
          schemaVersion: 'admission-expiry-stop@1',
          policy: 'two-hour-local-revocation@1',
          ticket: current,
          originalTicketSha256: digest({ routeId, ...current }),
          createdAt: current.createdAt,
          dueAt: current.createdAt + 7200000,
          observedAt,
          localEffect: 'logical-adoption-revocation',
          remoteOutcome: 'unknown'
        };
        db.change(
          'INSERT INTO expiry_stops VALUES ($1,$2,$3)',
          ticketId,
          digest(event),
          canonical(event)
        );
        db.change(
          "UPDATE requests SET state='unknown',updated_at=$1 WHERE request_id=$2 AND state='dispatched'",
          observedAt,
          ticketId
        );
        return event;
      })
    );
  };
  const ticketColumns = `sequence, request_id AS "ticketId", reservation_id AS "reservationId",
    root_id AS "rootId", run_id AS "runId", model_ordinal AS "modelOrdinal", round,
    input_hash AS "inputHash", owner, fence, deadline_at AS "deadlineAt", state,
    created_at AS "createdAt", updated_at AS "updatedAt"`;
  function checkedReceipts(tickets: Ticket[], stops: StopRecord[], releases: ReleaseRecord[]) {
    const byId = new Map(tickets.map((ticket) => [ticket.ticketId, ticket]));
    const stopEvents = new Map<string, ExpiryStop | null>(),
      releaseEvents = new Map<string, ReleaseEvent | null>();
    for (const stop of stops) {
      const ticket = byId.get(stop.ticket_id);
      if (!ticket) fail('ADMISSION_STOP_CORRUPT');
      stopEvents.set(stop.ticket_id, stopFor(ticket, stop));
    }
    for (const release of releases) {
      releaseEvents.set(release.ticket_id, validateRelease(byId.get(release.ticket_id), release));
    }
    return { stopEvents, releaseEvents };
  }
  function* activeCountSteps(): Steps<number> {
    const stops = (yield ['hasTable', 'expiry_stops'])
      ? yield* readRows<StopRecord>('SELECT * FROM expiry_stops')
      : [];
    const releases = (yield ['hasTable', 'local_releases'])
      ? yield* readRows<ReleaseRecord>('SELECT * FROM local_releases')
      : [];
    const occupied = yield* readCount(
      `SELECT count(*) AS n FROM requests WHERE state IN ${active}`
    );
    if (stops.length === 0 && releases.length === 0) return occupied;
    const referenced = [];
    if (stops.length) referenced.push('SELECT ticket_id FROM expiry_stops');
    if (releases.length) referenced.push('SELECT ticket_id FROM local_releases');
    const tickets = yield* readRows<Ticket>(
      `SELECT ${ticketColumns} FROM requests WHERE request_id IN (${referenced.join(' UNION ALL ')})`
    );
    return occupied - checkedReceipts(tickets, stops, releases).releaseEvents.size;
  }
  function* transitionSteps(
    requestId: string,
    reservation: Reservation,
    from: State,
    to: State,
    usage?: ProviderUsage
  ): Steps<void> {
    const original = yield* readRow<Ticket>(
      `SELECT ${ticketColumns} FROM requests WHERE request_id=$1`,
      requestId
    );
    if (original && (yield ['hasTable', 'expiry_stops'])) {
      const stop = yield* readRow<StopRecord>(
        'SELECT * FROM expiry_stops WHERE ticket_id=$1',
        requestId
      );
      if (stopFor(original, stop ?? null)) fail('ADMISSION_EXPIRED_LOCAL');
    }
    const updatedAt = Date.now();
    const { sql, params } = admissionTransitionStatement({
      requestId,
      from,
      owner: reservation.owner,
      fence: reservation.fence,
      reservationId: reservationId(reservation),
      updatedAt,
      ...(to === 'dispatched' ? { to, deadlineCutoff: updatedAt } : { to })
    });
    const updated = yield ['change', sql, ...params];
    if (updated === 1) {
      if (postgres) yield* saveRequestUsage(requestId, from, to, usage);
      return;
    }
    if (to === 'cancelled') {
      const row = yield* readRow<Pick<Ticket, 'state'>>(
        'SELECT state FROM requests WHERE request_id=$1',
        requestId
      );
      if (row?.state === 'cancelled') return;
    }
    fail('ADMISSION_STATE_CONFLICT');
  }
  const transition = (
    requestId: string,
    reservation: Reservation,
    from: State,
    to: State,
    usage?: ProviderUsage
  ) => runQueueSteps(transitionSteps(requestId, reservation, from, to, usage));
  // Local and PostgreSQL use the same queue policy. Only the adapter
  // deciding how to execute each statement differs.
  function* enqueueSteps(
    reservation: Reservation,
    modelRoute?: string
  ): Steps<{ requestId: string; deadline: number }> {
    const cutoff = Date.now();
    yield* expireWaiting(cutoff, Boolean(postgres));
    const identity = reservationId(reservation);
    const existing = yield* readRow<RequestRow>(
      'SELECT request_id FROM requests WHERE reservation_id=$1',
      identity
    );
    if (existing)
      throw Object.assign(new Error('ADMISSION_ALREADY_RECORDED'), {
        code: 'ADMISSION_ALREADY_RECORDED',
        ticketId: existing.request_id
      });
    if (maxAttempts !== undefined) {
      const count = yield* readCount('SELECT count(*) AS n FROM requests');
      if (count >= maxAttempts) throw nonDispatchError('ADMISSION_PROVIDER_ATTEMPT_LIMIT');
    }
    const queued = yield* readCount("SELECT count(*) AS n FROM requests WHERE state='queued'");
    if (queued >= maxQueue) throw nonDispatchError('ADMISSION_QUEUE_FULL');
    const requestId = randomUUID();
    const now = Date.now();
    yield [
      'change',
      "INSERT INTO requests(request_id,reservation_id,root_id,run_id,model_ordinal,round,input_hash,owner,fence,deadline_at,state,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'queued',$11,$12)",
      requestId,
      identity,
      reservation.rootId,
      reservation.runId,
      reservation.modelOrdinal,
      reservation.round,
      reservation.inputHash,
      reservation.owner,
      reservation.fence,
      now + queueTimeoutMs,
      now,
      now
    ];
    if (modelRoute) {
      if (!(yield ['hasTable', 'fallback_routes']))
        yield [
          'exec',
          "CREATE TABLE IF NOT EXISTS fallback_routes (request_id TEXT PRIMARY KEY REFERENCES requests(request_id), model TEXT NOT NULL CHECK(model IN ('mimo-v2.6-flash','gpt-6.1-terra'))) STRICT"
        ];
      yield ['change', 'INSERT INTO fallback_routes VALUES ($1,$2)', requestId, modelRoute];
    }
    return { requestId, deadline: now + queueTimeoutMs };
  }
  const runSyncSteps = <T,>(steps: Steps<T>): T => {
    let next = steps.next();
    while (!next.done) {
      const [method, sql, ...params] = next.value;
      next = steps.next(db[method](sql, ...params));
    }
    return next.value;
  };
  const runQueueSteps = <T,>(steps: Steps<T>): T | Promise<T> =>
    postgres === undefined
      ? transaction(() => runSyncSteps(steps))
      : nativeAdmission((tx, tables) => runNativeSteps(steps, tx, tables));
  async function runNativeSteps<T>(
    steps: Steps<T>,
    { query }: AdmissionTransaction,
    tables: readonly string[]
  ): Promise<T> {
    let next = steps.next();
    while (!next.done) {
      const [method, sql, ...params] = next.value;
      if (method === 'exec') fail('ADMISSION_FALLBACK_TABLE_MISSING');
      if (method === 'hasTable') {
        next = steps.next(tables.includes(sql));
        continue;
      }
      const value = await query(sql, params);
      next = steps.next(
        method === 'row'
          ? value.rows[0]
          : method === 'rows'
            ? value.rows
            : method === 'change'
              ? value.rowCount
              : value
      );
    }
    return next.value;
  }
  const enqueue = (reservation: Reservation, modelRoute?: string) =>
    runQueueSteps(enqueueSteps(reservation, modelRoute));
  function* acquireSteps(requestId: string): Steps<boolean> {
    const cutoff = Date.now();
    yield* expireWaiting(cutoff, Boolean(postgres));
    if ((yield* activeCountSteps()) >= capacity) return false;
    const first = yield* readRow<RequestRow>(
      "SELECT request_id FROM requests WHERE state='queued' ORDER BY sequence LIMIT 1"
    );
    if (first?.request_id !== requestId) return false;
    yield [
      'change',
      "UPDATE requests SET state='admitted',updated_at=$1 WHERE request_id=$2 AND state='queued'",
      Date.now(),
      requestId
    ];
    return true;
  }
  const acquire = (requestId: string) => runQueueSteps(acquireSteps(requestId));
  const row = (ticketId: string): Ticket | null =>
    db.row(`SELECT ${ticketColumns} FROM requests WHERE request_id=$1`, ticketId) ?? null;
  const projectTicket = (
    ticket: Ticket,
    fallbackModel: string | undefined,
    expiryStop?: ExpiryStop | null,
    localRelease?: ReleaseEvent | null
  ): TicketView => ({
    ...ticket,
    ...(fallbackModel ? { fallbackModel } : {}),
    ...(expiryStop ? { expiryStop } : {}),
    ticketSha256: digest({ routeId, ...ticket }),
    ...(localRelease ? { localRelease } : {})
  });
  function* projectRowSteps(ticketId: string): Steps<TicketView | null> {
    const ticket = yield* readRow<Ticket>(
      `SELECT ${ticketColumns} FROM requests WHERE request_id=$1`,
      ticketId
    );
    if (!ticket) return null;
    const release = (yield ['hasTable', 'local_releases'])
      ? yield* readRow<ReleaseRecord>('SELECT * FROM local_releases WHERE ticket_id=$1', ticketId)
      : null;
    const stop = (yield ['hasTable', 'expiry_stops'])
      ? yield* readRow<StopRecord>('SELECT * FROM expiry_stops WHERE ticket_id=$1', ticketId)
      : null;
    const route = (yield ['hasTable', 'fallback_routes'])
      ? yield* readRow<{ model: string }>(
          'SELECT model FROM fallback_routes WHERE request_id=$1',
          ticketId
        )
      : null;
    return projectTicket(
      ticket,
      route?.model,
      stopFor(ticket, stop ?? null),
      validateRelease(ticket, release)
    );
  }
  function* reservationSteps(identity: ReservationKey): Steps<TicketView | null> {
    const value = yield* readRow<RequestRow>(
      'SELECT request_id FROM requests WHERE reservation_id=$1',
      reservationId(identity)
    );
    return value ? yield* projectRowSteps(value.request_id) : null;
  }
  function* reservationsSteps(
    identities: readonly ReservationKey[],
    usage: boolean
  ): Steps<(UsageTicket | null)[]> {
    const results = [];
    for (const identity of identities) results.push(yield* reservationSteps(identity));
    if (usage && postgres) yield* attachRequestUsage(results);
    return results;
  }
  function* snapshotSteps(): Steps<Snapshot> {
    const tickets = yield* readRows<Ticket>(
      `SELECT ${ticketColumns} FROM requests ORDER BY sequence`
    );
    const stops = (yield ['hasTable', 'expiry_stops'])
      ? yield* readRows<StopRecord>('SELECT * FROM expiry_stops')
      : [];
    const releases = (yield ['hasTable', 'local_releases'])
      ? yield* readRows<ReleaseRecord>('SELECT * FROM local_releases')
      : [];
    const { stopEvents, releaseEvents } = checkedReceipts(tickets, stops, releases);
    const routes = (yield ['hasTable', 'fallback_routes'])
      ? yield* readRows<RequestRow & { model: string }>(
          'SELECT request_id, model FROM fallback_routes'
        )
      : [];
    const fallbackModels = new Map(routes.map((record) => [record.request_id, record.model]));
    let occupied = 0;
    const requests = tickets.map((ticket) => {
      const id = ticket.ticketId;
      if (occupiedStates.includes(ticket.state) && !releaseEvents.has(id)) occupied++;
      return projectTicket(
        ticket,
        fallbackModels.get(id),
        stopEvents.get(id),
        releaseEvents.get(id)
      );
    });
    return { routeId, capacity, maxQueue, occupied, requests };
  }

  const readSteps = <T,>(steps: Steps<T>): T | Promise<T> =>
    nativeReader || nativeWriter
      ? nativeAdmission((tx, tables) => runNativeSteps(steps, tx, tables), true)
      : consistentRead(() => runSyncSteps(steps));
  const history = {
    snapshot: () => readSteps(snapshotSteps()),
    inspect: (ticketId: string) => readSteps(projectRowSteps(ticketId)),
    inspectReservation: (identity: ReservationKey) => readSteps(reservationSteps(identity)),
    inspectReservations: (identities: readonly ReservationKey[], usage = false) =>
      readSteps(reservationsSteps(identities, usage))
  };
  if (nativeReader)
    return Object.freeze({
      ...history,
      close() {
        nativeClosed = true;
      }
    });
  const prepareRelease = ({
    session,
    operationId,
    identity,
    expectedTicketSha256,
    reason,
    acknowledgements,
    policy = 'manual-local-release',
    expiry
  }: ReleaseRequest) => {
    assertAdmissionWorkspace(session, postgres);
    if (readOnly) fail('ADMISSION_READ_ONLY');
    if (
      typeof operationId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(operationId) ||
      typeof reason !== 'string' ||
      !reason.trim() ||
      Buffer.byteLength(reason) > 1000 ||
      typeof expectedTicketSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(expectedTicketSha256) ||
      canonical(acknowledgements) !==
        canonical({ preserveUnknown: true, noReplay: true, noRefund: true })
    )
      fail('ADMISSION_RELEASE_CONFIRMATION_REQUIRED');
    return {
      session,
      operationId,
      identity,
      expectedTicketSha256,
      reason,
      acknowledgements,
      policy,
      expiry
    };
  };
  function releaseIntent(input: ReleaseRequest, ticket: Ticket | null): ReleaseIntent {
    const {
      operationId,
      identity,
      expectedTicketSha256,
      reason,
      acknowledgements,
      policy,
      expiry
    } = input;
    if (!ticket) fail('ADMISSION_TICKET_MISSING');
    const expectedIdentity = identityFor(ticket);
    if (
      canonical(identity) !== canonical(expectedIdentity) ||
      ticket.state !== 'unknown' ||
      digest({ routeId, ...ticket }) !== expectedTicketSha256
    )
      fail('ADMISSION_RELEASE_CAS');
    return {
      operationId,
      identity: expectedIdentity,
      expectedTicketSha256,
      reason,
      acknowledgements,
      ...(policy === 'two-hour-local-release@1' ? { policy, expiry } : {})
    };
  }
  const releaseRowSql = 'SELECT * FROM local_releases WHERE ticket_id=$1 OR operation_id=$2';
  function* releaseEffects(
    ticket: Ticket,
    proof: ProjectedProof | null,
    intent: ReleaseIntent,
    policy: ReleasePolicy,
    expiry?: Expiry
  ): Steps<ReleaseEvent> {
    const { ticketId } = ticket;
    const current = (yield* ticketAndStopSteps(ticketId)).current;
    if (!current || canonical(current) !== canonical(ticket)) fail('ADMISSION_RELEASE_CAS');
    const prior = yield* readRow<ReleaseRecord>(releaseRowSql, ticketId, intent.operationId);
    if (prior) {
      const original = (yield* ticketAndStopSteps(prior.ticket_id)).current;
      const event = validateRelease(original, prior);
      if (!event) fail('ADMISSION_RELEASE_CORRUPT');
      const replayIntent =
        policy === 'two-hour-local-release@1' && event.policy === policy
          ? { ...intent, expiry: { ...expiry, observedAt: event.expiry?.observedAt } }
          : intent;
      if (prior.intent_hash !== digest(replayIntent)) fail('ADMISSION_RELEASE_CONFLICT');
      return event;
    }
    requireTerminalProof(proof, ticket);
    const event: ReleaseEvent = {
      schemaVersion: 'admission-local-release@1',
      policy,
      ...intent,
      terminalProof: proof,
      releasedAt: expiry?.observedAt ?? Date.now(),
      remoteOutcome: 'unknown',
      businessOutcome: 'unknown',
      billingOutcome: 'unknown',
      refund: false,
      replay: false
    };
    yield [
      'change',
      'INSERT INTO local_releases VALUES ($1,$2,$3,$4)',
      ticketId,
      intent.operationId,
      digest(intent),
      canonical(event)
    ];
    return event;
  }
  function appendRelease(raw: ReleaseRequest): ReleaseEvent {
    const input = prepareRelease(raw);
    const ticket = row(input.identity?.ticketId);
    if (!ticket) fail('ADMISSION_TICKET_MISSING');
    const intent = releaseIntent(input, ticket);
    return withTerminalAdmissionOwner(input.session, ticket, (proof: ProjectedProof) =>
      transaction(() => {
        if (!hasReleaseTable())
          db.exec(
            'CREATE TABLE local_releases (ticket_id TEXT PRIMARY KEY REFERENCES requests(request_id),operation_id TEXT NOT NULL UNIQUE,intent_hash TEXT NOT NULL,event TEXT NOT NULL) STRICT'
          );
        return runSyncSteps(releaseEffects(ticket, proof, intent, input.policy, input.expiry));
      })
    );
  }
  async function appendPostgresRelease(raw: ReleaseRequest): Promise<ReleaseEvent> {
    const input = prepareRelease(raw);
    const ticket = (await readPostgresTicketAndStop(input.identity?.ticketId)).current;
    const intent = releaseIntent(input, ticket);
    return withPostgresAdmissionSettlementOwner(
      input.session,
      nativeBinding(),
      ticket,
      'terminal',
      (tx: AdmissionTransaction, proof: ProjectedProof | null, tables: readonly string[]) =>
        runNativeSteps(
          releaseEffects(ticket, proof, intent, input.policy, input.expiry),
          tx,
          tables
        )
    );
  }
  // Explicit operator recovery. A durable stop is NOT a release. Lock order
  // is Session -> Admission; a failed Session commit leaves unknown held.
  const recoverExpiredOwner = ({
    session,
    ticketId,
    expectedTicketSha256
  }: RecoveryRequest): Recovery => {
    assertAdmissionWorkspace(session, postgres);
    if (readOnly) fail('ADMISSION_READ_ONLY');
    const { current, prior } = ticketAndStop(ticketId);
    const original = prior?.ticket ?? current,
      observedAt = Date.now();
    if (
      original.state !== 'dispatched' ||
      digest({ routeId, ...original }) !== expectedTicketSha256
    )
      fail('ADMISSION_STOP_CAS');
    if (!Number.isSafeInteger(observedAt) || observedAt <= original.createdAt + 7200000)
      fail('ADMISSION_STOP_NOT_DUE');
    const persist = () =>
      transaction(() => {
        const actual = row(ticketId);
        if (canonical(actual) !== canonical(current)) fail('ADMISSION_STOP_CAS');
        if (prior) return prior;
        if (!hasStopTable())
          db.exec(
            'CREATE TABLE expiry_stops (ticket_id TEXT PRIMARY KEY REFERENCES requests(request_id),event_hash TEXT NOT NULL,event TEXT NOT NULL) STRICT'
          );
        const event: ExpiryStop = {
          schemaVersion: 'admission-expiry-stop@1',
          policy: 'two-hour-local-revocation@1',
          ticket: original,
          originalTicketSha256: expectedTicketSha256,
          createdAt: original.createdAt,
          dueAt: original.createdAt + 7200000,
          observedAt,
          localEffect: 'logical-adoption-revocation',
          remoteOutcome: 'unknown'
        };
        db.change(
          'INSERT INTO expiry_stops VALUES ($1,$2,$3)',
          ticketId,
          digest(event),
          canonical(event)
        );
        db.change(
          "UPDATE requests SET state='unknown',updated_at=$1 WHERE request_id=$2 AND state='dispatched'",
          observedAt,
          ticketId
        );
        return event;
      });
    let stop;
    if (prior && session.inspect(original.runId).status !== 'active')
      stop = withTerminalAdmissionOwner(session, original, () => prior);
    else stop = fenceExpiredAdmissionOwner(session, original, persist);
    const ticket = row(ticketId);
    if (!ticket) fail('ADMISSION_TICKET_MISSING');
    let release,
      alreadyReleased = false;
    try {
      release = appendRelease({
        session,
        operationId: 'lost-owner-' + digest({ routeId, ticketId }),
        identity: identityFor(ticket),
        expectedTicketSha256: digest({ routeId, ...ticket }),
        reason:
          'Explicit expired-owner fence; local capacity only; remote result and billing remain unknown.',
        acknowledgements: { preserveUnknown: true, noReplay: true, noRefund: true }
      });
    } catch (error) {
      if (codeOf(error) !== 'ADMISSION_RELEASE_CONFLICT') throw error;
      release = withTerminalAdmissionOwner(session, ticket, () =>
        transaction(() => {
          const actual = row(ticketId);
          if (!actual) fail('ADMISSION_TICKET_MISSING');
          const actualStop = stopFor(actual);
          if (canonical(actual) !== canonical(ticket) || canonical(actualStop) !== canonical(stop))
            throw error;
          const event = validateRelease(actual, releaseFor(ticketId));
          // Only the standing automatic policy is a compatible competing intent.
          // A different manual intent, identity or corrupt appendix is not swallowed.
          if (!event || event.policy !== 'two-hour-local-release@1') throw error;
          return event;
        })
      );
      alreadyReleased = true;
    }
    return JSON.parse(
      canonical({ stop, release, ...(alreadyReleased ? { alreadyReleased: true } : {}) })
    );
  };
  function* persistNativeExpiryStop({
    ticketId,
    current,
    prior,
    original,
    observedAt,
    originalTicketSha256
  }: StopRequest): Steps<ExpiryStop> {
    const retained = yield* ticketAndStopSteps(ticketId);
    if (
      canonical(retained.current) !== canonical(current) ||
      canonical(retained.prior) !== canonical(prior)
    )
      fail('ADMISSION_STOP_CAS');
    if (prior) return prior;
    const event: ExpiryStop = {
      schemaVersion: 'admission-expiry-stop@1',
      policy: 'two-hour-local-revocation@1',
      ticket: original,
      originalTicketSha256,
      createdAt: original.createdAt,
      dueAt: original.createdAt + 7200000,
      observedAt,
      localEffect: 'logical-adoption-revocation',
      remoteOutcome: 'unknown'
    };
    yield [
      'change',
      'INSERT INTO expiry_stops VALUES ($1,$2,$3)',
      ticketId,
      digest(event),
      canonical(event)
    ];
    const changed = yield [
      'change',
      "UPDATE requests SET state='unknown',updated_at=$1 WHERE request_id=$2 AND state='dispatched'",
      observedAt,
      ticketId
    ];
    if (changed !== 1) fail('ADMISSION_STOP_CAS');
    return event;
  }
  async function revokeExpiredPostgres(
    session: Session,
    ticketId: string,
    observedAt: number
  ): Promise<ExpiryStop> {
    const { current, prior } = await readPostgresTicketAndStop(ticketId);
    if (current.state !== 'dispatched') fail('ADMISSION_STOP_STATE');
    if (
      !Number.isSafeInteger(observedAt) ||
      !Number.isSafeInteger(current.createdAt) ||
      current.createdAt < 1 ||
      !Number.isSafeInteger(current.createdAt + 7200000) ||
      observedAt <= current.createdAt + 7200000
    )
      fail('ADMISSION_STOP_NOT_DUE');
    return withPostgresAdmissionSettlementOwner(
      session,
      nativeBinding(),
      current,
      'active',
      (tx: AdmissionTransaction, _proof: unknown, tables: readonly string[]) =>
        runNativeSteps(
          persistNativeExpiryStop({
            ticketId,
            current,
            prior,
            original: current,
            observedAt,
            originalTicketSha256: digest({ routeId, ...current })
          }),
          tx,
          tables
        )
    );
  }
  async function recoverExpiredPostgresOwner({
    session,
    ticketId,
    expectedTicketSha256
  }: RecoveryRequest): Promise<Recovery> {
    assertAdmissionWorkspace(session, postgres);
    if (readOnly) fail('ADMISSION_READ_ONLY');
    const { current, prior } = await readPostgresTicketAndStop(ticketId);
    const original = prior?.ticket ?? current;
    const observedAt = Date.now();
    if (
      original.state !== 'dispatched' ||
      digest({ routeId, ...original }) !== expectedTicketSha256
    )
      fail('ADMISSION_STOP_CAS');
    if (!Number.isSafeInteger(observedAt) || observedAt <= original.createdAt + 7200000)
      fail('ADMISSION_STOP_NOT_DUE');
    const terminal =
      prior && (await inspectForAdmission(session, original.runId)).status !== 'active';
    const stop = await withPostgresAdmissionSettlementOwner(
      session,
      nativeBinding(),
      original,
      terminal ? 'terminal' : 'expired',
      (tx: AdmissionTransaction, _proof: unknown, tables: readonly string[]) =>
        runNativeSteps(
          persistNativeExpiryStop({
            ticketId,
            current,
            prior,
            original,
            observedAt,
            originalTicketSha256: expectedTicketSha256
          }),
          tx,
          tables
        )
    );
    const ticket = (await readPostgresTicketAndStop(ticketId)).current;
    let release,
      alreadyReleased = false;
    try {
      release = await appendPostgresRelease({
        session,
        operationId: 'lost-owner-' + digest({ routeId, ticketId }),
        identity: identityFor(ticket),
        expectedTicketSha256: digest({ routeId, ...ticket }),
        reason:
          'Explicit expired-owner fence; local capacity only; remote result and billing remain unknown.',
        acknowledgements: { preserveUnknown: true, noReplay: true, noRefund: true }
      });
    } catch (error) {
      if (codeOf(error) !== 'ADMISSION_RELEASE_CONFLICT') throw error;
      release = await withPostgresAdmissionSettlementOwner(
        session,
        nativeBinding(),
        ticket,
        'terminal',
        (tx: AdmissionTransaction, _proof: unknown, tables: readonly string[]) =>
          runNativeSteps(
            (function* (): Steps<ReleaseEvent> {
              const { current: actual, prior: actualStop } = yield* ticketAndStopSteps(ticketId);
              if (
                canonical(actual) !== canonical(ticket) ||
                canonical(actualStop) !== canonical(stop)
              )
                throw error;
              const record = yield* readRow<ReleaseRecord>(
                'SELECT * FROM local_releases WHERE ticket_id=$1',
                ticketId
              );
              const event = validateRelease(actual, record ?? null);
              if (!event || event.policy !== 'two-hour-local-release@1') throw error;
              return event;
            })(),
            tx,
            tables
          )
      );
      alreadyReleased = true;
    }
    return JSON.parse(
      canonical({ stop, release, ...(alreadyReleased ? { alreadyReleased: true } : {}) })
    );
  }
  function maintainUnknown(
    { session, rootId, shortUnknown = false }: Maintenance,
    native = false
  ): MaintenanceResult | Promise<MaintenanceResult> {
    assertAdmissionWorkspace(session, postgres);
    if (readOnly) fail('ADMISSION_READ_ONLY');
    if (typeof rootId !== 'string' || !rootId || typeof shortUnknown !== 'boolean')
      fail('ADMISSION_MAINTENANCE_ROOT_REQUIRED');
    const observedAt = Date.now();
    if (!Number.isSafeInteger(observedAt) || observedAt < 1) fail('ADMISSION_POLICY_CLOCK_INVALID');
    const sql =
      "SELECT request_id FROM requests WHERE root_id=$1 AND state IN ('unknown','dispatched') ORDER BY sequence";
    // Keep read/proof/write on native PostgreSQL for GUI maintenance; SQLite
    // and explicit compatibility callers still use the same original policy.
    if (native)
      return nativeAdmission(
        async (tx) => (await tx.query<RequestRow>(sql, [rootId])).rows,
        true
      ).then(async (records) => {
        const operation = reconcile(records);
        for (let next = operation.next(); ;) {
          if (next.done) return next.value;
          try {
            const [kind, input] = next.value;
            const value =
              kind === 'ticket'
                ? await readPostgresTicketAndStop(input)
                : kind === 'inspect'
                  ? await inspectForAdmission(session, input)
                  : kind === 'read-release'
                    ? await nativeAdmission(
                        async (tx, tables) =>
                          tables.includes('local_releases')
                            ? ((
                                await tx.query<ReleaseRecord>(
                                  'SELECT * FROM local_releases WHERE ticket_id=$1',
                                  [input]
                                )
                              ).rows[0] ?? null)
                            : null,
                        true
                      )
                    : kind === 'recover'
                      ? await recoverExpiredPostgresOwner(input)
                      : kind === 'append'
                        ? await appendPostgresRelease(input)
                        : fail('ADMISSION_MAINTENANCE_EFFECT');
            next = operation.next(value);
          } catch (error) {
            next = operation.throw(error);
          }
        }
      });
    const operation = reconcile(db.rows(sql, rootId));
    for (let next = operation.next(); ;) {
      if (next.done) return next.value;
      try {
        next = operation.next(syncOperation(...next.value));
      } catch (error) {
        next = operation.throw(error);
      }
    }
    function syncOperation(...[kind, input]: MaintenanceOp) {
      if (kind === 'ticket') return ticketAndStop(input);
      if (kind === 'inspect') return session.inspect(input);
      if (kind === 'read-release') return releaseFor(input);
      if (kind === 'recover') return recoverExpiredOwner(input);
      if (kind === 'append') return appendRelease(input);
      fail('ADMISSION_MAINTENANCE_EFFECT');
    }
    function* reconcile(
      records: RequestRow[]
    ): Generator<MaintenanceOp, MaintenanceResult, unknown> {
      const items: MaintenanceItem[] = [];
      for (const record of records) {
        const { current: original, prior: originalStop } = (yield [
          'ticket',
          record.request_id
        ]) as StopView;
        if (
          original.state === 'dispatched' ||
          (originalStop && ((yield ['inspect', original.runId]) as RunView).status === 'active')
        ) {
          if (observedAt <= original.createdAt + 7200000) {
            items.push({
              ticketId: original.ticketId,
              state: 'not-due',
              dueAt: original.createdAt + 7200000,
              observedAt
            });
            continue;
          }
          try {
            const recovered = (yield [
              'recover',
              {
                session,
                ticketId: original.ticketId,
                expectedTicketSha256:
                  originalStop?.originalTicketSha256 ?? digest({ routeId, ...original })
              }
            ]) as Recovery;
            items.push({
              ticketId: original.ticketId,
              state: recovered.alreadyReleased ? 'already-released' : 'released',
              event: recovered.release
            });
          } catch (error) {
            if (
              ![
                'ADMISSION_ACTIVE_OWNER_MISMATCH',
                'ADMISSION_ACTIVE_CHILD_BLOCKED',
                'ADMISSION_RELEASE_SCOPE_UNSUPPORTED',
                'ADMISSION_TERMINAL_RESERVATION_MISMATCH',
                'ADMISSION_STOP_CAS',
                'ADMISSION_RUN_NOT_TERMINAL'
              ].includes(codeOf(error))
            )
              throw error;
            items.push({
              ticketId: original.ticketId,
              state: 'blocked',
              code: codeOf(error),
              observedAt
            });
          }
          continue;
        }
        const ticket = original,
          stop = originalStop,
          effectiveAt = Math.max(observedAt, stop?.observedAt ?? 0),
          prior = validateRelease(
            ticket,
            (yield ['read-release', ticket.ticketId]) as ReleaseRecord | null | undefined
          );
        if (prior) {
          items.push({ ticketId: ticket.ticketId, state: 'already-released', event: prior });
          continue;
        }
        if (
          !Number.isSafeInteger(ticket.createdAt) ||
          ticket.createdAt < 1 ||
          ticket.createdAt > effectiveAt
        ) {
          items.push({
            ticketId: ticket.ticketId,
            state: 'blocked',
            code: 'ADMISSION_POLICY_CLOCK_INVALID'
          });
          continue;
        }
        // Start the short deadline at transition to unknown, not queueing.
        // A still dispatched request is handled only by its live provider watchdog.
        // Its branded error is persisted by Runtime, and the normal terminal
        // owner proof below still must attest this exact Model reservation.
        const silent =
          shortUnknown &&
          ((yield ['inspect', ticket.runId]) as RunView).snapshot?.outcome?.code ===
            PROVIDER_IDLE_CODE;
        const since = shortUnknown ? ticket.updatedAt : ticket.createdAt,
          dueAt = since + (shortUnknown ? 180000 : 7200000);
        if (
          !Number.isSafeInteger(since) ||
          since < ticket.createdAt ||
          since > effectiveAt ||
          !Number.isSafeInteger(dueAt)
        ) {
          items.push({
            ticketId: ticket.ticketId,
            state: 'blocked',
            code: 'ADMISSION_POLICY_CLOCK_INVALID'
          });
          continue;
        }
        if (shortUnknown ? !silent && effectiveAt < dueAt : effectiveAt <= dueAt) {
          items.push({ ticketId: ticket.ticketId, state: 'not-due', dueAt, observedAt });
          continue;
        }
        try {
          const event = (yield [
            'append',
            {
              session,
              operationId:
                (shortUnknown ? 'three-minute-' : 'two-hour-') +
                digest({ routeId, ticketId: ticket.ticketId, createdAt: ticket.createdAt }),
              identity: identityFor(ticket),
              expectedTicketSha256: digest({ routeId, ...ticket }),
              reason: shortUnknown
                ? silent
                  ? 'Owner GUI provider transport idle for three minutes; no remote settlement, replay or refund.'
                  : 'Owner GUI three-minute terminal unknown policy; no remote settlement, replay or refund.'
                : 'Standing two-hour local capacity policy; no remote settlement, replay or refund.',
              acknowledgements: { preserveUnknown: true, noReplay: true, noRefund: true },
              ...(shortUnknown
                ? {}
                : {
                    policy: 'two-hour-local-release@1',
                    expiry: {
                      origin: 'createdAt-includes-queue',
                      createdAt: ticket.createdAt,
                      dueAt,
                      observedAt: effectiveAt
                    }
                  })
            }
          ]) as ReleaseEvent;
          items.push({ ticketId: ticket.ticketId, state: 'released', event });
        } catch (error) {
          if (
            ![
              'ADMISSION_RUN_NOT_TERMINAL',
              'ADMISSION_RELEASE_SCOPE_UNSUPPORTED',
              'ADMISSION_TERMINAL_RESERVATION_MISMATCH',
              'ADMISSION_RELEASE_CAS',
              'ADMISSION_RELEASE_CONFLICT'
            ].includes(codeOf(error))
          )
            throw error;
          items.push({
            ticketId: ticket.ticketId,
            state: 'blocked',
            code: codeOf(error),
            dueAt,
            observedAt
          });
        }
      }
      return {
        policy: shortUnknown ? 'three-minute-local-release@1' : 'two-hour-local-release@1',
        origin: shortUnknown ? 'entered-unknown' : 'createdAt-includes-queue',
        observedAt,
        items
      };
    }
  }
  const attemptLimitReachedAsync = async () =>
    maxAttempts !== undefined &&
    (await nativeAdmission(
      async (tx) => (await tx.query<{ n: number }>('SELECT count(*) AS n FROM requests')).rows[0].n,
      true
    )) >= maxAttempts;
  return {
    ...(nativeWriter
      ? {
          recoverExpiredOwner: recoverExpiredPostgresOwner,
          releaseUnknown: appendPostgresRelease,
          maintainUnknown: (options: Maintenance) => maintainUnknown(options, true),
          attemptLimitReached: attemptLimitReachedAsync
        }
      : {
          recoverExpiredOwner,
          releaseUnknown({
            session,
            operationId,
            identity,
            expectedTicketSha256,
            reason,
            acknowledgements
          }: ReleaseRequest) {
            return appendRelease({
              session,
              operationId,
              identity,
              expectedTicketSha256,
              reason,
              acknowledgements
            });
          },
          maintainUnknown: (options: Maintenance) => maintainUnknown(options),
          attemptLimitReached() {
            return (
              maxAttempts !== undefined &&
              db.row('SELECT count(*) AS n FROM requests').n >= maxAttempts
            );
          }
        }),
    ...(postgres
      ? {
          maintainUnknownWithPostgresScan: (options: Maintenance) => maintainUnknown(options, true),
          releaseUnknownAsync: appendPostgresRelease,
          recoverExpiredOwnerAsync: recoverExpiredPostgresOwner,
          attemptLimitReachedAsync
        }
      : {}),
    ...history,
    close() {
      if (nativeWriter) nativeClosed = true;
      else db.close();
    },
    wrap(
      gateway: Gateway,
      {
        session,
        runId,
        beforeDispatch,
        sameGroupFallback,
        independentFallback,
        shouldUseDirect,
        modelRoute,
        protectedGlmAlternate = false
      }: WrapOptions
    ): BoundGateway {
      if (readOnly) fail('ADMISSION_READ_ONLY');
      assertAdmissionWorkspace(session, postgres);
      if (
        typeof gateway?.next !== 'function' ||
        typeof session?.inspect !== 'function' ||
        (beforeDispatch !== undefined && typeof beforeDispatch !== 'function')
      )
        fail('INVALID_ADMISSION_GATEWAY');
      if (sameGroupFallback !== undefined && !isExactGoMimoGateway(sameGroupFallback))
        fail('INVALID_ADMISSION_FALLBACK');
      if (
        (independentFallback !== undefined && !directOwners.has(independentFallback)) ||
        (shouldUseDirect !== undefined &&
          (!independentFallback || typeof shouldUseDirect !== 'function'))
      )
        fail('INVALID_ADMISSION_FALLBACK');
      if (
        modelRoute !== undefined &&
        (modelRoute !== OPENAI_RESPONSES_MODEL ||
          !isOpenAIResponsesGateway(gateway) ||
          maxAttempts === undefined)
      )
        fail('INVALID_ADMISSION_FALLBACK');
      const glmFinalAlternate = Boolean(independentFallback && protectedGlmAlternate === true);
      const bind = (selectedRunId: string): BoundGateway => {
        const targetRun = ({
          session: selectedSession,
          runId: childRunId
        }: Partial<BindRun> = {}) => {
          if (selectedSession !== session || typeof childRunId !== 'string')
            fail('ADMISSION_BINDING_MISMATCH');
          return childRunId;
        };
        const bindRelated = (childRunId: string, parent: RunView, child: RunView): BoundGateway => {
          if (
            !parent ||
            !child ||
            parent.rootStatus !== 'active' ||
            child.rootStatus !== 'active' ||
            parent.status !== 'active' ||
            child.status !== 'active' ||
            child.rootId !== parent.rootId ||
            (childRunId !== selectedRunId &&
              (parent.parentRunId !== null || child.parentRunId !== selectedRunId))
          )
            fail('ADMISSION_BINDING_MISMATCH');
          return bind(childRunId);
        };
        const settledDenials = new WeakMap<object, Rejection>();
        const result: BoundGateway = {
          mode: gateway.mode,
          ...(modelRoute === OPENAI_RESPONSES_MODEL ? { directResponses: true } : {}),
          ...(gateway.inputBudget ? { inputBudget: gateway.inputBudget } : {}),
          ...(modelRoute === OPENAI_RESPONSES_MODEL && gateway.finalOnlyInputBudget
            ? { finalOnlyInputBudget: gateway.finalOnlyInputBudget }
            : {}),
          admission: 'shared-admission@1',
          ...((sameGroupFallback || glmFinalAlternate) && selectedRunId === runId
            ? { protectedFinalAlternate: true }
            : {}),
          // Rebind the same route/capacity owner only after Session created the Run.
          // A Child receives its own Runtime receipt; a parent's ticket is never reusable.
          bindRun(binding) {
            const childRunId = targetRun(binding);
            return bindRelated(
              childRunId,
              session.inspect(selectedRunId),
              session.inspect(childRunId)
            );
          },
          ...(postgres
            ? {
                async bindRunAsync(binding) {
                  const childRunId = targetRun(binding);
                  if (!session.inspectAdmissionPairAsync)
                    fail('ADMISSION_SESSION_AUTHORITY_REQUIRED');
                  const [parent, child] = await session.inspectAdmissionPairAsync(
                    selectedRunId,
                    childRunId
                  );
                  return bindRelated(childRunId, parent, child);
                }
              }
            : {}),
          async next(input) {
            return dispatch(input, null);
          },
          ...(independentFallback && selectedRunId === runId
            ? {
                directResponsesGateway: independentFallback,
                ...(shouldUseDirect ? { shouldUseDirect } : {})
              }
            : {}),
          takeModelFallback(error, priorReceipt) {
            if ((!sameGroupFallback && !glmFinalAlternate) || selectedRunId !== runId) return null;
            if (!isObject(error)) return null;
            const proof = settledDenials.get(error),
              prior = projectModelReservation(priorReceipt);
            if (
              !proof ||
              !prior ||
              proof.rootId !== prior.rootId ||
              proof.modelOrdinal !== prior.modelOrdinal ||
              proof.inputHash !== prior.inputHash ||
              prior.runId !== runId
            )
              return null;
            settledDenials.delete(error);
            const toMiMo = proof.model === GO_DEEPSEEK_MODEL && Boolean(sameGroupFallback);
            const toDirect = Boolean(
              independentFallback &&
              (proof.model === GO_MIMO_MODEL ||
                (glmFinalAlternate &&
                  proof.model === GO_GLM_MODEL &&
                  proof.reason === 'empty-final-stop'))
            );
            if (!toMiMo && !toDirect) return null;
            const finalRejection = finalOnlyFallback(proof.reason);
            return Object.freeze({
              ...(!toMiMo
                ? {
                    directResponses: true,
                    inputBudget:
                      (finalRejection ? independentFallback?.finalOnlyInputBudget : undefined) ??
                      independentFallback?.inputBudget,
                    ...(finalRejection ? { fallbackReason: proof.reason } : {})
                  }
                : finalRejection
                  ? { fallbackReason: proof.reason }
                  : {
                      takeModelFallback: (e: unknown, r: unknown) => result.takeModelFallback(e, r)
                    }),
              async next(input) {
                const current = projectModelReservation(input?.reservation);
                if (
                  !current ||
                  (finalRejection && input.finalOnly !== true) ||
                  current.runId !== runId ||
                  current.owner !== prior.owner ||
                  current.fence !== prior.fence ||
                  current.purpose !== undefined ||
                  current.inputHash !== prior.inputHash ||
                  current.modelOrdinal !== prior.modelOrdinal + 1 ||
                  current.round !== prior.round + 1
                )
                  throw nonDispatchError('ADMISSION_FALLBACK_RESERVATION_MISMATCH');
                return toMiMo
                  ? dispatch(input, sameGroupFallback ?? null)
                  : independentFallback
                    ? independentFallback.next(input)
                    : fail('INVALID_ADMISSION_FALLBACK');
              }
            });
          }
        };
        async function dispatch(input: NextInput, alternate: Gateway | null): Promise<unknown> {
          const runId = selectedRunId;
          const signal = input?.signal;
          signal?.throwIfAborted();
          const reservation = projectModelReservation(input?.reservation);
          if (!reservation || reservation.runId !== runId) fail('ADMISSION_RESERVATION_REQUIRED');
          const original = readAdmissionReservation(
            runId,
            true,
            postgres ? await inspectForAdmission(session, runId) : session.inspect(runId)
          );
          if (
            original.rootId !== reservation.rootId ||
            original.round !== reservation.round ||
            original.owner !== reservation.owner ||
            original.fence !== reservation.fence ||
            original.purpose !== reservation.purpose ||
            original.inputHash !== reservation.inputHash ||
            createHash('sha256').update(JSON.stringify(input.messages)).digest('hex') !==
              reservation.inputHash
          )
            fail('ADMISSION_RESERVATION_MISMATCH');
          if (
            reservation.purpose === 'compaction' &&
            (!Array.isArray(input.tools) || input.tools.length !== 0)
          )
            fail('ADMISSION_RESERVATION_MISMATCH');
          const { requestId, deadline } = await enqueue(
            reservation,
            alternate ? GO_MIMO_MODEL : modelRoute
          );
          const currentFence = (dispatch: boolean, state: RunView) => {
            const current = readAdmissionReservation(runId, dispatch, state);
            if (
              current.owner !== reservation.owner ||
              current.fence !== reservation.fence ||
              (dispatch &&
                (current.leaseUntil <= Date.now() ||
                  current.round !== reservation.round ||
                  current.purpose !== reservation.purpose ||
                  current.inputHash !== reservation.inputHash ||
                  createHash('sha256').update(JSON.stringify(input.messages)).digest('hex') !==
                    reservation.inputHash ||
                  (reservation.purpose === 'compaction' &&
                    (!Array.isArray(input.tools) || input.tools.length !== 0))))
            )
              fail('ADMISSION_FENCE_STALE');
          };
          try {
            for (;;) {
              signal?.throwIfAborted();
              if (Date.now() >= deadline) fail('ADMISSION_QUEUE_TIMEOUT');
              if (await acquire(requestId)) break;
              await delay(pollMs, undefined, { signal });
            }
          } catch (error) {
            await transition(requestId, reservation, 'queued', 'cancelled');
            if (error instanceof Error) knownPredispatch.add(error);
            throw error;
          }
          // Cancellation before dispatch is known not to have reached the provider.
          try {
            signal?.throwIfAborted();
            currentFence(
              true,
              postgres ? await inspectForAdmission(session, runId) : session.inspect(runId)
            );
          } catch (error) {
            await transition(requestId, reservation, 'admitted', 'cancelled');
            if (error instanceof Error) knownPredispatch.add(error);
            throw error;
          }
          if (beforeDispatch) {
            try {
              await beforeDispatch(
                input,
                Object.freeze({
                  ticketId: requestId,
                  rootId: reservation.rootId,
                  runId,
                  modelOrdinal: reservation.modelOrdinal,
                  inputHash: reservation.inputHash
                })
              );
              signal?.throwIfAborted();
              if (Date.now() >= deadline) fail('ADMISSION_QUEUE_TIMEOUT');
              currentFence(
                true,
                postgres ? await inspectForAdmission(session, runId) : session.inspect(runId)
              );
            } catch (cause) {
              await transition(requestId, reservation, 'admitted', 'cancelled');
              const code = /^[A-Z][A-Z0-9_]{1,80}$/.test(codeOf(cause))
                ? codeOf(cause)
                : 'ADMISSION_PRE_DISPATCH_REJECTED';
              throw nonDispatchError(code);
            }
          }
          if (postgres === undefined) {
            await transition(requestId, reservation, 'admitted', 'dispatched');
          } else {
            let denied: unknown;
            try {
              await withAdmissionDispatchOwner(
                session,
                postgres,
                runId,
                async (
                  tx: AdmissionTransaction,
                  lockedState: RunView,
                  tables: readonly string[]
                ) => {
                  try {
                    signal?.throwIfAborted();
                    if (Date.now() >= deadline) fail('ADMISSION_QUEUE_TIMEOUT');
                    currentFence(true, lockedState);
                  } catch (error) {
                    denied = error;
                    throw error;
                  }
                  await runNativeSteps(
                    transitionSteps(requestId, reservation, 'admitted', 'dispatched'),
                    tx,
                    tables
                  );
                }
              );
            } catch (error) {
              // Only a proven denial before the transition may release this slot.
              // An ambiguous commit is read back under the original ticket.
              if (denied === error) {
                await transition(requestId, reservation, 'admitted', 'cancelled');
                if (isObject(error)) knownPredispatch.add(error);
              }
              throw error;
            }
          }
          const dispatchTicket = postgres
              ? (await readPostgresTicketAndStop(requestId)).current
              : row(requestId),
            monotonicStart = performance.now(),
            wallStart = Date.now(),
            localAbort = new AbortController();
          if (!dispatchTicket) fail('ADMISSION_TICKET_MISSING');
          let expiryTimer: NodeJS.Timeout | undefined, pendingExpiry: Promise<void> | undefined;
          const { promise: stopped, reject: stopReject } = Promise.withResolvers<never>();
          const expiryError = () =>
            Object.assign(new Error('ADMISSION_EXPIRED_LOCAL'), {
              code: 'ADMISSION_EXPIRED_LOCAL'
            });
          const stopLocally = () => {
            localAbort.abort(expiryError());
            stopReject(expiryError());
          };
          const handleExpiryError = (error: unknown) => {
            // Unsupported/active-sibling cases stay held. An acknowledged
            // stop is not a remote settlement, replay or capacity release.
            if (
              [
                'ADMISSION_RELEASE_SCOPE_UNSUPPORTED',
                'ADMISSION_ACTIVE_OWNER_MISMATCH',
                'ADMISSION_ACTIVE_CHILD_BLOCKED',
                'ADMISSION_TERMINAL_RESERVATION_MISMATCH'
              ].includes(codeOf(error))
            )
              return;
            localAbort.abort(error);
            stopReject(error);
          };
          const armExpiry = () => {
            const observedAt = Math.max(
              Date.now(),
              wallStart + Math.floor(performance.now() - monotonicStart)
            );
            const remaining = dispatchTicket.createdAt + 7200001 - observedAt;
            if (remaining > 0) {
              expiryTimer = setTimeout(armExpiry, Math.min(remaining, 1000));
              expiryTimer.unref?.();
              return;
            }
            if (postgres) {
              pendingExpiry ??= revokeExpiredPostgres(session, requestId, observedAt).then(
                stopLocally,
                handleExpiryError
              );
              return pendingExpiry;
            }
            try {
              revokeExpired(session, requestId, observedAt);
              stopLocally();
            } catch (error) {
              handleExpiryError(error);
            }
          };
          try {
            // Install both race handlers before the first arm can revoke
            // an already-overdue ticket. Never dispatch after that stop.
            const pending = Promise.resolve().then(async () => {
              const expiry = armExpiry();
              if (expiry) {
                await expiry;
                localAbort.signal.throwIfAborted();
              }
              if (
                (postgres ? await readPostgresTicketAndStop(requestId) : ticketAndStop(requestId))
                  .prior
              )
                throw expiryError();
              return (alternate ?? gateway).next({
                ...input,
                signal: signal ? AbortSignal.any([signal, localAbort.signal]) : localAbort.signal
              });
            });
            const result = await Promise.race([pending, stopped]);
            // Once the timer owns the local decision, its original atomic
            // PG outcome must be known before the transport result is adopted.
            if (pendingExpiry) {
              await pendingExpiry;
              localAbort.signal.throwIfAborted();
            }
            if (
              (postgres ? await readPostgresTicketAndStop(requestId) : ticketAndStop(requestId))
                .prior
            )
              throw expiryError();
            currentFence(
              false,
              postgres ? await inspectForAdmission(session, runId) : session.inspect(runId)
            );
            await transition(
              requestId,
              reservation,
              'dispatched',
              'completed',
              originalProviderUsage(result, input.reservation)
            );
            return result;
          } catch (error) {
            if (pendingExpiry) await pendingExpiry;
            if (
              (postgres ? await readPostgresTicketAndStop(requestId) : ticketAndStop(requestId))
                .prior
            )
              throw error;
            // Only the original Gateway's branded complete finish or exact model denial is termination evidence.
            // A caller-invented error.code or local AbortSignal is never such evidence.
            const diagnostic = projectProviderProtocolDiagnostic(error);
            const wireDenial: Rejection | null = !signal?.aborted
              ? projectExactGoModelDenial(error)
              : null;
            const denial =
              wireDenial?.rootId === reservation.rootId &&
              wireDenial.modelOrdinal === reservation.modelOrdinal &&
              wireDenial.inputHash === reservation.inputHash
                ? wireDenial
                : null;
            const exactProviderRejection =
              denial?.reason === 'exact-model-not-found' ||
              denial?.reason === 'provider-rate-limited';
            const exactEmptyGlmFinal =
              glmFinalAlternate &&
              !alternate &&
              input.finalOnly === true &&
              denial?.model === GO_GLM_MODEL &&
              denial.reason === 'empty-final-stop';
            const modelUnavailable =
              denial?.reason === 'exact-model-not-found' &&
              (alternate
                ? Boolean(independentFallback) && denial.model === GO_MIMO_MODEL
                : Boolean(sameGroupFallback) && denial.model === GO_DEEPSEEK_MODEL);
            const protectedGoFinal =
              !alternate &&
              input.finalOnly === true &&
              denial?.model === GO_DEEPSEEK_MODEL &&
              finalOnlyFallback(denial.reason) &&
              (sameGroupFallback || denial.reason === 'tool-calls-on-final');
            const recognizedDenial =
              selectedRunId === runId &&
              (modelUnavailable || protectedGoFinal || exactEmptyGlmFinal);
            const emptyFinalProof =
              !alternate &&
              selectedRunId === runId &&
              reservation.rootId === runId &&
              input.finalOnly === true &&
              denial?.reason === 'empty-final-stop' &&
              [GO_GLM_MODEL, GO_DEEPSEEK_MODEL].includes(denial.model) &&
              diagnostic?.hashScope === 'complete-body';
            let terminal =
              exactProviderRejection ||
              recognizedDenial ||
              emptyFinalProof ||
              (diagnostic?.reason === 'NON_SUCCESS_FINISH' &&
                diagnostic.hashScope === 'complete-body');
            try {
              currentFence(
                false,
                postgres ? await inspectForAdmission(session, runId) : session.inspect(runId)
              );
            } catch {
              terminal = false;
            }
            await transition(
              requestId,
              reservation,
              'dispatched',
              terminal
                ? diagnostic?.finishKind === 'aborted'
                  ? 'cancelled'
                  : 'completed'
                : 'unknown'
            );
            if (terminal && denial && isObject(error)) {
              if (exactProviderRejection || recognizedDenial || emptyFinalProof)
                settledRejectionReasons.set(error, denial.reason);
              if (emptyFinalProof) settledEmptyFinalStops.add(error);
              if (recognizedDenial) settledDenials.set(error, denial);
            }
            throw error;
          } finally {
            clearTimeout(expiryTimer);
          }
        }
        if (modelRoute === OPENAI_RESPONSES_MODEL) directOwners.add(result);
        return Object.freeze(result);
      };
      return bind(runId);
    }
  };
}
