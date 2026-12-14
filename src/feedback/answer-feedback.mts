import { closeSync, lstatSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { openSession } from '../session/owner.mts';
import type { Published } from '../session/contracts.mts';
import { safeDirectory } from '../storage/files.mts';

type Revision = 1 | 2 | 3;
type Rating = 1 | 2 | 3 | 4 | 5;
type Identity = { action: 'identity'; session: string; runId: string; revision?: Revision };
type Submit = {
  action: 'submit';
  session: string;
  runId: string;
  revision: Revision;
  expectedHash: string;
  key: string;
  rating: Rating;
  reason?: string | null;
};
type Lookup = { action: 'read' | 'withdraw'; session: string; key: string };
export type FeedbackRequest = Identity | Submit | Lookup;
export interface FeedbackRecord {
  clientKey: string;
  runId: string;
  revision: Revision;
  payloadHash: string;
  rating: Rating;
  reason: string | null;
  status: 'active' | 'withdrawn';
  createdAt: string;
}
type PublicationIdentity = Published & { receipt: { revision: Revision } };

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const errorCode = (error: unknown) =>
  error instanceof Error && 'code' in error ? error.code : undefined;
const isRevision = (n: unknown): n is Revision => n === 1 || n === 2 || n === 3;
const supportedPublication = (value: Published | null): value is PublicationIdentity =>
  value !== null && isRevision(value.receipt.revision);
const isRating = (n: unknown): n is Rating => isRevision(n) || n === 4 || n === 5;
const runPattern = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/;
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const applicationId = 0x41524642;
const schema = `CREATE TABLE feedback (
  client_key TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 3),
  payload_hash TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'withdrawn')),
  created_at TEXT NOT NULL
) STRICT`;

function safeFile(file: string) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) fail('UNSAFE_FEEDBACK_FILE');
    return stat;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

function transact<T>(db: DatabaseSync, operation: () => T, readOnly = false): T {
  db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function requireFeedbackSchema(db: DatabaseSync, create: boolean) {
  const app = db.prepare('PRAGMA application_id').get()?.application_id;
  const version = db.prepare('PRAGMA user_version').get()?.user_version;
  const objects = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
    .all();
  if (app === 0 && version === 0 && objects.length === 0) {
    if (!create) fail('FEEDBACK_NOT_FOUND');
    db.exec(`${schema}; PRAGMA application_id=${applicationId}; PRAGMA user_version=1`);
  } else if (
    app !== applicationId ||
    version !== 1 ||
    objects.length !== 1 ||
    objects[0].name !== 'feedback' ||
    objects[0].sql !== schema
  ) {
    fail('UNSUPPORTED_FEEDBACK_SCHEMA');
  }
}

function openFeedback(
  directory: string,
  { create, readOnly }: { create: boolean; readOnly: boolean }
) {
  const path = join(directory, 'answer-feedback.sqlite');
  const sidecars = ['-journal', '-wal', '-shm'].map((suffix) => safeFile(path + suffix));
  let before = safeFile(path);
  if (!before) {
    if (!create) fail('FEEDBACK_NOT_FOUND');
    if (sidecars.some(Boolean)) fail('UNSAFE_FEEDBACK_FILE');
    try {
      closeSync(openSync(path, 'wx', 0o600));
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }
    before = safeFile(path);
    if (!before) fail('UNSAFE_FEEDBACK_FILE');
  }
  const db = new DatabaseSync(path, { readOnly, timeout: 5000 });
  try {
    const current = safeFile(path);
    if (!current || current.dev !== before.dev || current.ino !== before.ino)
      fail('UNSAFE_FEEDBACK_FILE');
    if (readOnly) transact(db, () => requireFeedbackSchema(db, false), true);
    else {
      db.exec('PRAGMA synchronous=FULL');
      transact(db, () => requireFeedbackSchema(db, create));
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

async function readPublishedIdentity({
  directory,
  runId,
  revision,
  expectedHash
}: {
  directory: string;
  runId: string;
  revision?: Revision;
  expectedHash?: string;
}): Promise<PublicationIdentity> {
  const store = await openSession({ directory, readOnly: true });
  try {
    const publication = await store.publication(runId, revision);
    if (
      !supportedPublication(publication) ||
      (expectedHash !== undefined && publication.receipt.payloadHash !== expectedHash)
    ) {
      fail('PUBLICATION_IDENTITY_MISMATCH');
    }
    return publication;
  } finally {
    await store.close();
  }
}

function feedbackRecord(row: Record<string, SQLOutputValue> | undefined): FeedbackRecord {
  if (!row) fail('FEEDBACK_NOT_FOUND');
  if (
    typeof row.client_key !== 'string' ||
    typeof row.run_id !== 'string' ||
    !isRevision(row.revision) ||
    typeof row.payload_hash !== 'string' ||
    !isRating(row.rating) ||
    (row.reason !== null && typeof row.reason !== 'string') ||
    (row.status !== 'active' && row.status !== 'withdrawn') ||
    typeof row.created_at !== 'string'
  )
    fail('UNSUPPORTED_FEEDBACK_SCHEMA');
  return {
    clientKey: row.client_key,
    runId: row.run_id,
    revision: row.revision,
    payloadHash: row.payload_hash,
    rating: row.rating,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at
  };
}

export function answerFeedback(request: Identity): Promise<PublicationIdentity>;
export function answerFeedback(request: Submit | Lookup): Promise<FeedbackRecord>;
export function answerFeedback(
  request: FeedbackRequest
): Promise<PublicationIdentity | FeedbackRecord>;
export async function answerFeedback(
  input: FeedbackRequest
): Promise<PublicationIdentity | FeedbackRecord> {
  // Capture the request before any asynchronous directory or identity checks.
  const request = { ...input };
  const { action, session } = request;
  if (!['identity', 'submit', 'read', 'withdraw'].includes(action)) fail('INVALID_FEEDBACK');
  if (action === 'identity' || action === 'submit') {
    if (
      !runPattern.test(request.runId ?? '') ||
      ((request.revision !== undefined || action === 'submit') && !isRevision(request.revision))
    )
      fail('INVALID_FEEDBACK');
  }
  if (action !== 'identity' && !keyPattern.test(request.key ?? '')) fail('INVALID_FEEDBACK_KEY');
  if (action === 'submit') {
    const { expectedHash, rating, reason = null } = request;
    if (
      !hashPattern.test(expectedHash ?? '') ||
      !isRating(rating) ||
      (reason !== null &&
        (typeof reason !== 'string' ||
          !reason.trim() ||
          reason.includes('\0') ||
          Buffer.byteLength(reason) > 1000))
    )
      fail('INVALID_FEEDBACK');
  }
  const directory = await safeDirectory(session);
  if (action === 'identity')
    return readPublishedIdentity({ directory, runId: request.runId, revision: request.revision });
  const { key } = request;
  if (action === 'submit')
    await readPublishedIdentity({
      directory,
      runId: request.runId,
      revision: request.revision,
      expectedHash: request.expectedHash
    });
  const db = openFeedback(directory, { create: action === 'submit', readOnly: action === 'read' });
  try {
    const find = db.prepare('SELECT * FROM feedback WHERE client_key = ?');
    if (action === 'submit') {
      const { runId, revision, expectedHash, rating, reason = null } = request;
      return transact(db, () => {
        const existing = find.get(key);
        if (existing) {
          if (
            existing.run_id !== runId ||
            existing.revision !== revision ||
            existing.payload_hash !== expectedHash ||
            existing.rating !== rating ||
            existing.reason !== reason
          )
            fail('FEEDBACK_CONFLICT');
          return feedbackRecord(existing);
        }
        const row = db
          .prepare("INSERT INTO feedback VALUES (?, ?, ?, ?, ?, ?, 'active', ?) RETURNING *")
          .get(key, runId, revision, expectedHash, rating, reason, new Date().toISOString());
        return feedbackRecord(row);
      });
    }

    const record = feedbackRecord(find.get(key));
    await readPublishedIdentity({
      directory,
      runId: record.runId,
      revision: record.revision,
      expectedHash: record.payloadHash
    });
    if (action === 'read') return record;
    return transact(db, () =>
      feedbackRecord(
        db
          .prepare("UPDATE feedback SET status = 'withdrawn' WHERE client_key = ? RETURNING *")
          .get(key)
      )
    );
  } finally {
    db.close();
  }
}
