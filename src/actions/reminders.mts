import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ensureSafeDirectory, safeDirectory } from '../storage/files.mts';

import type { SQLOutputValue } from 'node:sqlite';

type Reminder = {
  id: string;
  text: string;
  reference?: string;
  due: string;
  occurrence: number;
  state: 'pending' | 'displayed' | 'acknowledged';
};
type ReminderRow = Omit<Reminder, 'reference'> & { reference: string | null };
type NativeRow = Record<string, SQLOutputValue>;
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
const schema = `CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY NOT NULL,
  text TEXT NOT NULL,
  reference TEXT,
  due TEXT NOT NULL,
  occurrence INTEGER NOT NULL CHECK (occurrence >= 1),
  state TEXT NOT NULL CHECK (state IN ('pending', 'displayed', 'acknowledged'))
) STRICT`;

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

function checkFile(file: string) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) fail('REMINDER_UNSAFE_STORE');
    return true;
  } catch (error) {
    if (fileCode(error) === 'ENOENT') return false;
    throw error;
  }
}

async function openStore(
  directory: string,
  { create, readOnly }: { create: boolean; readOnly: boolean }
): Promise<DatabaseSync | null> {
  try {
    directory = await (create ? ensureSafeDirectory(directory) : safeDirectory(directory));
  } catch (error) {
    if (!create && fileCode(error) === 'ENOENT') return null;
    fail('REMINDER_UNSAFE_STORE');
  }
  const file = join(directory, 'action-reminders.sqlite');
  for (const suffix of ['-journal', '-wal', '-shm']) checkFile(file + suffix);
  if (!checkFile(file)) {
    if (!create) return null;
    try {
      closeSync(openSync(file, 'wx', 0o600));
    } catch (error) {
      if (fileCode(error) !== 'EEXIST') throw error;
    }
    if (!checkFile(file)) fail('REMINDER_UNSAFE_STORE');
  }
  return new DatabaseSync(file, { readOnly, timeout: 5000 });
}

function item(row: NativeRow | undefined): Reminder {
  if (!row) fail('REMINDER_NOT_FOUND');
  // SELECT * / RETURNING * from the same STRICT reminders table.
  const { reference, ...rest } = row as ReminderRow;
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

function confirmationReceipt(db: DatabaseSync, revision: string, request: string): Receipt | null {
  const row = db
    .prepare('SELECT request, result FROM reminder_confirmations WHERE revision = ?')
    .get(revision);
  if (!row) return null;
  if (row.request !== request) fail('REMINDER_CONFIRMATION_CONFLICT');
  // Both columns are NOT NULL TEXT in reminder_confirmations.
  return { revision, result: JSON.parse(row.result as string) };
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
  const db = await openStore(store, { create: false, readOnly: true });
  if (!db) return null;
  try {
    const exists = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='reminder_confirmations'")
      .get();
    return exists ? confirmationReceipt(db, revision, request) : null;
  } finally {
    db.close();
  }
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
  const db = await openStore(store, { create: add, readOnly });
  if (!db) {
    if (readOnly) return { items: [] };
    fail('REMINDER_NOT_FOUND');
  }

  try {
    if (!parameters) {
      const rows =
        command === 'due'
          ? db
              .prepare(
                "SELECT * FROM reminders WHERE state != 'acknowledged' AND due <= ? ORDER BY due, id"
              )
              .all(at)
          : db.prepare('SELECT * FROM reminders ORDER BY due, id').all();
      return { items: rows.map(item) };
    }
    db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    try {
      const request =
        confirmationRevision === undefined ? undefined : JSON.stringify([command, parameters]);
      if (confirmationRevision !== undefined && request !== undefined) {
        db.exec(
          'CREATE TABLE IF NOT EXISTS reminder_confirmations (revision TEXT PRIMARY KEY NOT NULL, request TEXT NOT NULL, result TEXT NOT NULL) STRICT'
        );
        const prior = confirmationReceipt(db, confirmationRevision, request);
        if (prior) {
          db.exec('COMMIT');
          return prior.result;
        }
      }
      let row: NativeRow | undefined;
      if (add) {
        if (!('text' in parameters)) fail('REMINDER_INVALID_COMMAND');
        const { text, reference, due } = parameters;
        db.exec(schema);
        row = db
          .prepare("INSERT INTO reminders VALUES (?, ?, ?, ?, 1, 'pending') RETURNING *")
          .get(randomUUID(), text, reference ?? null, due);
      } else {
        if (!('id' in parameters)) fail('REMINDER_INVALID_COMMAND');
        const { id, occurrence, due } = parameters;
        row = db.prepare('SELECT * FROM reminders WHERE id = ?').get(id);
        if (!row) fail('REMINDER_NOT_FOUND');
        if (row.occurrence !== occurrence) fail('REMINDER_STALE_OCCURRENCE');
        if (row.state === 'acknowledged' && command !== 'acknowledge')
          fail('REMINDER_ALREADY_ACKNOWLEDGED');
        if (command === 'mark-shown' && row.state === 'pending') {
          if (typeof row.due !== 'string' || row.due > at) fail('REMINDER_NOT_DUE');
          row = db
            .prepare("UPDATE reminders SET state = 'displayed' WHERE id = ? RETURNING *")
            .get(id);
        } else if (command === 'acknowledge' && row.state !== 'acknowledged') {
          row = db
            .prepare("UPDATE reminders SET state = 'acknowledged' WHERE id = ? RETURNING *")
            .get(id);
        } else if (command === 'defer') {
          if (due === undefined || typeof row.due !== 'string' || due <= row.due)
            fail('REMINDER_DUE_NOT_LATER');
          row = db
            .prepare(
              "UPDATE reminders SET due = ?, occurrence = occurrence + 1, state = 'pending' WHERE id = ? RETURNING *"
            )
            .get(due, id);
        }
      }
      const result = item(row);
      if (confirmationRevision !== undefined && request !== undefined) {
        db.prepare(
          'INSERT INTO reminder_confirmations (revision, request, result) VALUES (?, ?, ?)'
        ).run(confirmationRevision, request, JSON.stringify(result));
      }
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}
