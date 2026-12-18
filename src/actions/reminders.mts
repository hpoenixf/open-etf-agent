import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { z } from 'zod';
import { ensureSafeDirectory, publishImmutable, safeDirectory } from '../storage/files.mts';
import { postgresRuntimeClientOptions } from '../postgres/runtime-client.mts';
import {
  runPostgresScopeTransaction,
  type PostgresTransaction
} from '../postgres/async-transaction.mts';

type Reminder = {
  id: string;
  text: string;
  reference?: string;
  due: string;
  occurrence: number;
  state: 'pending' | 'displayed' | 'acknowledged';
};
type ReminderRow = Omit<Reminder, 'reference'> & { reference: string | null };
type Options = Readonly<{
  text?: string;
  reference?: string;
  due?: string;
  id?: string;
  occurrence?: number | string;
}>;
type Add = Readonly<{ text: string; due: string; reference?: string }>;
type Update = Readonly<{ id: string; occurrence: number; due?: string }>;
type Request = Readonly<{ store: string; command: string; options: Options }>;
type Receipt = Readonly<{ revision: string; result: Reminder }>;
const fileCode = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const instant = z.iso.datetime({ offset: true });
function dueInstant(value: unknown): string {
  if (typeof value !== 'string' || !instant.safeParse(value).success || value.endsWith('-00:00')) {
    fail('REMINDER_INVALID_INSTANT');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) fail('REMINDER_INVALID_INSTANT');
  const result = date.toISOString();
  if (!/^\d{4}-/.test(result)) fail('REMINDER_INVALID_INSTANT');
  return result;
}

const FILENAME = 'action-reminders.sqlite';
const ID_FILE = 'reminder-store.id';
const ownerUid = () => process.getuid?.();
const SELECT = 'id,text,reference,due,occurrence,state';
const TABLE = 'open_etf_local_reminders.reminders';
const RECEIPTS = 'open_etf_local_reminders.confirmations';

async function legacyGuard(directory: string) {
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const stat = await lstat(join(directory, FILENAME + suffix)).catch((error: unknown) => {
      if (fileCode(error) === 'ENOENT') return null;
      fail('REMINDER_UNSAFE_STORE');
    });
    if (stat === null) continue;
    if (!stat.isFile() || stat.nlink !== 1) fail('REMINDER_UNSAFE_STORE');
    // Presence-only guard. Do not open, migrate, overwrite or remove old files.
    fail('REMINDER_LEGACY_STORE_UNSUPPORTED');
  }
}

async function readStoreIdentity(directory: string) {
  let file;
  try {
    file = await open(
      join(directory, ID_FILE),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
  } catch (error) {
    if (fileCode(error) === 'ENOENT') return null;
    fail('REMINDER_UNSAFE_STORE');
  }
  try {
    let info = await file.stat();
    // publishImmutable links a fully written inode before unlinking its
    // staging name. Observe the settled identity, not a permanent alias.
    for (let attempt = 0; info.nlink === 2 && attempt < 4; attempt++) {
      await wait(10);
      info = await file.stat();
    }
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== ownerUid() ||
      info.mode & 0o077 ||
      info.size !== 65
    )
      fail('REMINDER_UNSAFE_STORE');
    const bytes = Buffer.alloc(66);
    const { bytesRead } = await file.read(bytes);
    const identity = bytes.subarray(0, bytesRead).toString('latin1');
    if (!/^[a-f0-9]{64}\n$/.test(identity)) fail('REMINDER_UNSAFE_STORE');
    return identity.trimEnd();
  } finally {
    await file.close();
  }
}

async function createStoreIdentity(directory: string) {
  try {
    await publishImmutable(directory, ID_FILE, randomBytes(32).toString('hex') + '\n');
  } catch (error) {
    if (fileCode(error) !== 'EEXIST') fail('REMINDER_UNSAFE_STORE');
  }
  const identity = await readStoreIdentity(directory);
  if (identity === null) fail('REMINDER_UNSAFE_STORE');
  return identity;
}

async function withStore<T>(
  directory: string,
  { create, readOnly }: { create: boolean; readOnly: boolean },
  work: (tx: PostgresTransaction, scope: string) => Promise<T>
): Promise<T | null> {
  const connectionString = process.env.OPEN_ETF_AGENT_REMINDERS_DATABASE_URL;
  if (connectionString === undefined || !/^postgres(?:ql)?:\/\//.test(connectionString))
    fail('REMINDER_POSTGRES_REQUIRED');
  try {
    directory = await (create ? ensureSafeDirectory(directory) : safeDirectory(directory));
    const stat = await lstat(directory);
    if (stat.uid !== ownerUid() || stat.mode & 0o077) fail('REMINDER_UNSAFE_STORE');
  } catch (error) {
    if (!create && fileCode(error) === 'ENOENT') return null;
    fail('REMINDER_UNSAFE_STORE');
  }
  await legacyGuard(directory);
  const priorIdentity = await readStoreIdentity(directory);
  if (priorIdentity === null && !create) return null;
  const client = new pg.Client(postgresRuntimeClientOptions(connectionString));
  try {
    await client.connect();
    await client.query('SET search_path TO pg_catalog');
    const { rows } = await client.query<{ allowed: boolean }>(`
      SELECT NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
          AND NOT has_schema_privilege(current_user,'open_etf_local_reminders','CREATE')
          AND (
            SELECT count(*) = 2 FROM pg_class c JOIN pg_namespace s ON s.oid=c.relnamespace
            WHERE s.nspname='open_etf_local_reminders'
              AND c.relname IN ('reminders','confirmations') AND c.relkind='r'
              AND c.relrowsecurity AND c.relforcerowsecurity
              AND NOT pg_has_role(current_user,c.relowner,'MEMBER')
              AND has_table_privilege(current_user,c.oid,'SELECT')
              AND has_table_privilege(current_user,c.oid,'INSERT')
              AND has_table_privilege(current_user,c.oid,'UPDATE') = (c.relname='reminders')
              AND NOT has_table_privilege(current_user,c.oid,'DELETE')
              AND NOT has_table_privilege(current_user,c.oid,'TRUNCATE')
          ) AS allowed
        FROM pg_roles r WHERE r.rolname=current_user`);
    if (!rows[0]?.allowed) fail('REMINDER_POSTGRES_SCOPE');
    const identity = priorIdentity ?? (await createStoreIdentity(directory));
    const scope = createHash('sha256')
      .update(JSON.stringify(['local-reminders@2', directory, identity]))
      .digest('hex');
    return await runPostgresScopeTransaction(client, { scope, readOnly }, (tx) => work(tx, scope));
  } finally {
    await client.end().catch(() => {});
  }
}

function item(row: ReminderRow | undefined): Reminder {
  if (!row) fail('REMINDER_NOT_FOUND');
  const { reference, ...rest } = row;
  return reference === null ? rest : { ...rest, reference };
}

const writes = new Set(['add', 'acknowledge', 'defer', 'mark-shown']);

export function previewReminderWrite(command: string, options: Options): Add | Update {
  if (!writes.has(command)) fail('REMINDER_INVALID_COMMAND');
  const due = command === 'add' || command === 'defer' ? dueInstant(options.due) : undefined;
  const { id, text, reference } = options;
  if (command === 'add') {
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      Buffer.byteLength(text) > 2048 ||
      (reference !== undefined &&
        (typeof reference !== 'string' || !reference.trim() || Buffer.byteLength(reference) > 512))
    ) {
      fail('REMINDER_INVALID_TEXT');
    }
    return { text, due: due!, ...(reference === undefined ? {} : { reference }) };
  }
  const occurrence = Number(options.occurrence);
  if (
    !/^\d+$/.test(String(options.occurrence)) ||
    !Number.isSafeInteger(occurrence) ||
    occurrence < 1 ||
    typeof id !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
  )
    fail('REMINDER_INVALID_IDENTITY');
  return { id, occurrence, ...(due === undefined ? {} : { due }) };
}

async function confirmationReceipt(
  tx: PostgresTransaction,
  scope: string,
  revision: string,
  request: string
): Promise<Receipt | null> {
  const {
    rows: [row]
  } = await tx.query<{ request: string; result: string }>(
    `SELECT request,result FROM ${RECEIPTS} WHERE scope=$1 AND revision=$2`,
    [scope, revision]
  );
  if (!row) return null;
  if (row.request !== request) fail('REMINDER_CONFIRMATION_CONFLICT');
  return { revision, result: JSON.parse(row.result) };
}

export async function inspectReminderExecution({
  store,
  revision,
  command,
  options
}: Request & { revision: string }): Promise<Receipt | null> {
  if (typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision))
    fail('REMINDER_INVALID_CONFIRMATION');
  const request = JSON.stringify([command, previewReminderWrite(command, options)]);
  return withStore(store, { create: false, readOnly: true }, (tx, scope) =>
    confirmationReceipt(tx, scope, revision, request)
  );
}

export async function actionReminder({
  store,
  command,
  options,
  confirmationRevision,
  now = Date.now()
}: Request & { confirmationRevision?: string; now?: number }): Promise<
  Reminder | { items: Reminder[] }
> {
  const add = command === 'add';
  const readOnly = command === 'list' || command === 'due';
  const parameters = readOnly ? null : previewReminderWrite(command, options);
  if (
    confirmationRevision !== undefined &&
    (readOnly ||
      typeof confirmationRevision !== 'string' ||
      !/^[0-9a-f]{64}$/.test(confirmationRevision))
  )
    fail('REMINDER_INVALID_CONFIRMATION');
  const at = new Date(now).toISOString();
  const output = await withStore(store, { create: add, readOnly }, async (tx, scope) => {
    const query = async (sql: string, values: unknown[]) =>
      (await tx.query<ReminderRow>(sql, [scope, ...values])).rows;
    if (!parameters) {
      const where = command === 'due' ? " AND state <> 'acknowledged' AND due <= $2" : '';
      const rows = await query(
        `SELECT ${SELECT} FROM ${TABLE} WHERE scope=$1${where} ORDER BY due,id`,
        where ? [at] : []
      );
      return { items: rows.map(item) };
    }
    const request =
      confirmationRevision === undefined ? undefined : JSON.stringify([command, parameters]);
    if (confirmationRevision !== undefined && request !== undefined) {
      const prior = await confirmationReceipt(tx, scope, confirmationRevision, request);
      if (prior) return prior.result;
    }
    let row: ReminderRow | undefined;
    if (add) {
      if (!('text' in parameters)) fail('REMINDER_INVALID_COMMAND');
      const { text, reference, due } = parameters;
      [row] = await query(
        `INSERT INTO ${TABLE}(scope,id,text,reference,due,occurrence,state)
           VALUES($1,$2,$3,$4,$5,1,'pending') RETURNING ${SELECT}`,
        [randomUUID(), text, reference ?? null, due]
      );
    } else {
      if (!('id' in parameters)) fail('REMINDER_INVALID_COMMAND');
      const { id, occurrence, due } = parameters;
      [row] = await query(`SELECT ${SELECT} FROM ${TABLE} WHERE scope=$1 AND id=$2`, [id]);
      if (!row) fail('REMINDER_NOT_FOUND');
      if (row.occurrence !== occurrence) fail('REMINDER_STALE_OCCURRENCE');
      if (row.state === 'acknowledged' && command !== 'acknowledge')
        fail('REMINDER_ALREADY_ACKNOWLEDGED');
      if (command === 'mark-shown' && row.state === 'pending') {
        if (row.due > at) fail('REMINDER_NOT_DUE');
        [row] = await query(
          `UPDATE ${TABLE} SET state='displayed' WHERE scope=$1 AND id=$2 RETURNING ${SELECT}`,
          [id]
        );
      } else if (command === 'acknowledge' && row.state !== 'acknowledged') {
        [row] = await query(
          `UPDATE ${TABLE} SET state='acknowledged' WHERE scope=$1 AND id=$2 RETURNING ${SELECT}`,
          [id]
        );
      } else if (command === 'defer') {
        if (due === undefined || due <= row.due) fail('REMINDER_DUE_NOT_LATER');
        [row] = await query(
          `UPDATE ${TABLE} SET due=$3,occurrence=occurrence+1,state='pending' WHERE scope=$1 AND id=$2 RETURNING ${SELECT}`,
          [id, due]
        );
      }
    }
    const result = item(row);
    if (confirmationRevision !== undefined && request !== undefined) {
      await tx.query(`INSERT INTO ${RECEIPTS}(scope,revision,request,result) VALUES($1,$2,$3,$4)`, [
        scope,
        confirmationRevision,
        request,
        JSON.stringify(result)
      ]);
    }
    return result;
  });
  if (output) return output;
  if (readOnly) return { items: [] };
  fail('REMINDER_NOT_FOUND');
}
