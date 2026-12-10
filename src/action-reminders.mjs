import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalDatabase, requireLocalDatabase } from './local-database.mjs';
import { z } from 'zod';
import { ensureSafeDirectory, safeDirectory } from './storage-files.mjs';

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const instant = z.iso.datetime({ offset: true });
const schema = `CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY NOT NULL,
  text TEXT NOT NULL,
  reference TEXT,
  due TEXT NOT NULL,
  occurrence INTEGER NOT NULL CHECK (occurrence >= 1),
  state TEXT NOT NULL CHECK (state IN ('pending', 'displayed', 'acknowledged'))
) STRICT`;

function dueInstant(value) {
  if (typeof value !== 'string' || !instant.safeParse(value).success || value.endsWith('-00:00')) {
    fail('REMINDER_INVALID_INSTANT');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) fail('REMINDER_INVALID_INSTANT');
  const result = date.toISOString();
  if (!/^\d{4}-/.test(result)) fail('REMINDER_INVALID_INSTANT');
  return result;
}

function checkFile(file) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) fail('REMINDER_UNSAFE_STORE');
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function openStore(directory, { create, readOnly }) {
  requireLocalDatabase();
  try {
    directory = await (create ? ensureSafeDirectory(directory) : safeDirectory(directory));
  } catch (error) {
    if (!create && error.code === 'ENOENT') return null;
    fail('REMINDER_UNSAFE_STORE');
  }
  const file = join(directory, 'action-reminders.sqlite');
  for (const suffix of ['-journal', '-wal', '-shm']) checkFile(file + suffix);
  if (!checkFile(file)) {
    if (!create) return null;
    try {
      closeSync(openSync(file, 'wx', 0o600));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    if (!checkFile(file)) fail('REMINDER_UNSAFE_STORE');
  }
  return openLocalDatabase(file, { readOnly, timeout: 5000 });
}

function item(row) {
  const { reference, ...rest } = row;
  return reference === null ? rest : { ...rest, reference };
}

const writes = new Set(['add', 'acknowledge', 'defer', 'mark-shown']);

export function previewReminderWrite(command, options) {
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
    return { text, due, ...(reference === undefined ? {} : { reference }) };
  }
  const occurrence = Number(options.occurrence);
  if (
    !/^\d+$/.test(options.occurrence) ||
    !Number.isSafeInteger(occurrence) ||
    occurrence < 1 ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
  )
    fail('REMINDER_INVALID_IDENTITY');
  return { id, occurrence, ...(due === undefined ? {} : { due }) };
}

function confirmationReceipt(db, revision, request) {
  const row = db
    .prepare('SELECT request, result FROM reminder_confirmations WHERE revision = ?')
    .get(revision);
  if (!row) return null;
  if (row.request !== request) fail('REMINDER_CONFIRMATION_CONFLICT');
  return { revision, result: JSON.parse(row.result) };
}

export async function inspectReminderExecution({ store, revision, command, options }) {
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
}) {
  const add = command === 'add';
  const readOnly = command === 'list' || command === 'due';
  const parameters = readOnly ? {} : previewReminderWrite(command, options);
  const { id, text, reference, due, occurrence } = parameters;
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
    if (readOnly) {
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
      let request;
      if (confirmationRevision !== undefined) {
        request = JSON.stringify([command, parameters]);
        db.exec(
          'CREATE TABLE IF NOT EXISTS reminder_confirmations (revision TEXT PRIMARY KEY NOT NULL, request TEXT NOT NULL, result TEXT NOT NULL) STRICT'
        );
        const prior = confirmationReceipt(db, confirmationRevision, request);
        if (prior) {
          db.exec('COMMIT');
          return prior.result;
        }
      }
      let row;
      if (add) {
        db.exec(schema);
        row = db
          .prepare("INSERT INTO reminders VALUES (?, ?, ?, ?, 1, 'pending') RETURNING *")
          .get(randomUUID(), text, reference ?? null, due);
      } else {
        row = db.prepare('SELECT * FROM reminders WHERE id = ?').get(id);
        if (!row) fail('REMINDER_NOT_FOUND');
        if (row.occurrence !== occurrence) fail('REMINDER_STALE_OCCURRENCE');
        if (row.state === 'acknowledged' && command !== 'acknowledge')
          fail('REMINDER_ALREADY_ACKNOWLEDGED');
        if (command === 'mark-shown' && row.state === 'pending') {
          if (row.due > at) fail('REMINDER_NOT_DUE');
          row = db
            .prepare("UPDATE reminders SET state = 'displayed' WHERE id = ? RETURNING *")
            .get(id);
        }
        if (command === 'acknowledge' && row.state !== 'acknowledged') {
          row = db
            .prepare("UPDATE reminders SET state = 'acknowledged' WHERE id = ? RETURNING *")
            .get(id);
        }
        if (command === 'defer') {
          if (due <= row.due) fail('REMINDER_DUE_NOT_LATER');
          row = db
            .prepare(
              "UPDATE reminders SET due = ?, occurrence = occurrence + 1, state = 'pending' WHERE id = ? RETURNING *"
            )
            .get(due, id);
        }
      }
      const result = item(row);
      if (confirmationRevision !== undefined) {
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
