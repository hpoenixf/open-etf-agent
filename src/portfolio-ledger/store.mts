import { approval, selection, correction, restoration } from './restore.mts';
import { DatabaseSync } from 'node:sqlite';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureSafeDirectory, safeDirectory } from '../storage/files.mts';
import { readPrivatePortfolioJson } from './statement.mts';
import {
  canonical,
  digest,
  isDay,
  inspectPortfolioInput,
  portfolioOverview,
  portfolioDiff,
  portfolioLookThrough,
  type Dimension
} from './model.mts';

interface LedgerHost<Context> {
  directory: string;
  ownerId: string;
  workspaceId: string;
  authorize: (context: Context) => unknown;
  now?: () => number;
  draftTtlMs?: number;
}
interface DraftRef {
  draftId: string;
  inputSha256: string;
}
type Review = DraftRef & { acknowledge: readonly string[] };
type Confirmation = DraftRef & { reviewSha256: string };
export type Selector = { asOf?: string; versionId?: never } | { versionId: string; asOf?: never };
type Comparison = { before: Selector; after: Selector };
export type CompositionReader = () => unknown;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

// SQLite exposes a broad value union. Keep that union at the storage boundary;
// never coerce NULL to zero or a byte array to a statement digest.
function textColumn(value: unknown) {
  if (typeof value !== 'string') fail('PORTFOLIO_STORE_CORRUPT');
  return value;
}
function intColumn(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail('PORTFOLIO_STORE_CORRUPT');
  return value;
}
function optionalText(value: unknown) {
  return value === null ? null : textColumn(value);
}
function draftStatus(value: unknown) {
  if (
    value !== 'pending' &&
    value !== 'reviewed' &&
    value !== 'confirmed' &&
    value !== 'cancelled' &&
    value !== 'expired'
  )
    fail('PORTFOLIO_STORE_CORRUPT');
  return value;
}
function decode(value: unknown): unknown {
  try {
    return JSON.parse(textColumn(value));
  } catch {
    fail('PORTFOLIO_STORE_CORRUPT');
  }
}

function fail(code: string): never {
  throw new Error(code);
}
const identifier = (s: unknown): s is string =>
  typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(s);
const SQL = `
CREATE TABLE IF NOT EXISTS portfolio_meta (id INTEGER PRIMARY KEY CHECK(id=1), owner_id TEXT NOT NULL, workspace_id TEXT NOT NULL, schema_version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS portfolio_drafts (id TEXT PRIMARY KEY, input_sha TEXT NOT NULL, input_json TEXT NOT NULL,
 anomalies_json TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','reviewed','confirmed','cancelled','expired')),
 review_sha TEXT, acknowledgements_json TEXT, version_id TEXT);
CREATE TABLE IF NOT EXISTS portfolio_versions (id TEXT PRIMARY KEY, input_sha TEXT NOT NULL UNIQUE, as_of TEXT NOT NULL,
 revision INTEGER NOT NULL, input_json TEXT NOT NULL, imported_at INTEGER NOT NULL, draft_id TEXT NOT NULL,
 review_sha TEXT NOT NULL, UNIQUE(as_of,revision));
CREATE TABLE IF NOT EXISTS portfolio_audit (sequence INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
 draft_id TEXT, version_id TEXT, at INTEGER NOT NULL, detail_json TEXT NOT NULL);
`;

// The factory binds the real owner and workspace once, using host configuration.
// Caller-supplied role strings never select a principal or a path.
export function createPortfolioLedger<Context = unknown>({
  directory,
  ownerId,
  workspaceId,
  authorize,
  now = Date.now,
  draftTtlMs = 86_400_000
}: LedgerHost<Context>) {
  if (
    !isAbsolute(directory) ||
    !identifier(ownerId) ||
    !identifier(workspaceId) ||
    typeof authorize !== 'function' ||
    typeof now !== 'function' ||
    !Number.isSafeInteger(draftTtlMs) ||
    draftTtlMs < 1 ||
    draftTtlMs > 7 * 86_400_000
  )
    throw new TypeError('INVALID_PORTFOLIO_HOST');

  async function admitted(context: Context) {
    let principal;
    try {
      principal = await authorize(context);
    } catch {
      return false;
    }
    return (
      isRecord(principal) &&
      principal.kind === 'owner' &&
      principal.portfolioAccess === true &&
      principal.ownerId === ownerId &&
      principal.workspaceId === workspaceId
    );
  }
  function instant() {
    const at = now();
    if (!Number.isSafeInteger(at) || at < 0) fail('INVALID_PORTFOLIO_CLOCK');
    return at;
  }
  async function connect(readOnly = false) {
    await (readOnly ? safeDirectory : ensureSafeDirectory)(directory);
    const stat = await lstat(directory);
    if (
      typeof process.getuid !== 'function' ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o077) !== 0
    )
      fail('UNSAFE_PORTFOLIO_DIRECTORY');
    const path = join(directory, 'portfolio.sqlite');
    let fileStat = await lstat(path).catch((error: unknown) => {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!fileStat && readOnly) fail('PORTFOLIO_VERSION_NOT_FOUND');
    if (!fileStat) {
      try {
        const h = await open(path, 'wx', 0o600);
        await h.close();
      } catch (error) {
        if (!isRecord(error) || error.code !== 'EEXIST') throw error;
      }
      fileStat = await lstat(path);
    }
    if (
      !fileStat.isFile() ||
      fileStat.isSymbolicLink() ||
      fileStat.uid !== process.getuid() ||
      (fileStat.mode & 0o077) !== 0
    )
      fail('UNSAFE_PORTFOLIO_DATABASE');
    const db = new DatabaseSync(path, { readOnly });
    try {
      db.exec('PRAGMA busy_timeout=1000;');
      // Concurrent first opens may race while changing the journal mode before
      // a schema exists. SQLite can return BUSY without honoring busy_timeout
      // for that PRAGMA. Retry only this idempotent local initialization, never
      // an external effect, import transaction or an unknown confirmation.
      const until = Date.now() + 5000;
      while (!readOnly) {
        try {
          db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
          db.exec(SQL);
          db.prepare('INSERT OR IGNORE INTO portfolio_meta VALUES(1,?,?,1)').run(
            ownerId,
            workspaceId
          );
          break;
        } catch (error) {
          if (!isRecord(error) || (error.errcode !== 5 && error.errcode !== 6)) throw error;
          if (Date.now() >= until) fail('PORTFOLIO_STORE_BUSY');
          await delay(10);
        }
      }
      db.exec('PRAGMA busy_timeout=10000;');
      const binding = db.prepare('SELECT * FROM portfolio_meta WHERE id=1').get();
      if (
        !binding ||
        binding.owner_id !== ownerId ||
        binding.workspace_id !== workspaceId ||
        binding.schema_version !== 1
      )
        fail('PORTFOLIO_SCOPE_MISMATCH');
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }
  async function operation<T>(context: Context, fn: (db: DatabaseSync) => T, readOnly = false) {
    if (!(await admitted(context))) return { status: 'denied' as const };
    const db = await connect(readOnly);
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  }
  function transaction<T extends { status: string }>(db: DatabaseSync, fn: () => T) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function audit(
    db: DatabaseSync,
    kind: 'preflight' | 'review' | 'confirm' | 'cancel' | 'restore',
    draftId: string,
    versionId: string | null,
    detail: Record<string, unknown> = {}
  ) {
    db.prepare(
      'INSERT INTO portfolio_audit(kind,draft_id,version_id,at,detail_json) VALUES(?,?,?,?,?)'
    ).run(kind, draftId, versionId, instant(), canonical(detail));
  }
  function getDraft(db: DatabaseSync, id: string) {
    if (!identifier(id)) fail('INVALID_PORTFOLIO_DRAFT');
    const row = db.prepare('SELECT * FROM portfolio_drafts WHERE id=?').get(id);
    if (!row) fail('PORTFOLIO_DRAFT_NOT_FOUND');
    const input = decode(row.input_json),
      anomalies = decode(row.anomalies_json);
    const inspected = inspectPortfolioInput(input);
    if (digest(input) !== row.input_sha || canonical(inspected.anomalies) !== canonical(anomalies))
      fail('PORTFOLIO_STORE_CORRUPT');
    return {
      id: textColumn(row.id),
      status: draftStatus(row.status),
      input_sha: textColumn(row.input_sha),
      input_json: textColumn(row.input_json),
      expires_at: intColumn(row.expires_at),
      review_sha: optionalText(row.review_sha),
      version_id: optionalText(row.version_id),
      input: inspected.input,
      anomalies: inspected.anomalies,
      reconciliation: inspected.reconciliation
    };
  }
  function draftView(row: ReturnType<typeof getDraft>) {
    return {
      schemaVersion: 'portfolio-import-draft@1',
      draftId: row.id,
      status: row.status,
      inputSha256: row.input_sha,
      asOf: row.input.asOf,
      expiresAt: row.expires_at,
      anomalies: row.anomalies,
      reviewSha256: row.review_sha ?? null,
      versionId: row.version_id ?? null,
      reconciliation: row.reconciliation
    };
  }
  function getVersion(db: DatabaseSync, { versionId, asOf }: Selector = {}) {
    if (versionId !== undefined && asOf !== undefined) fail('INVALID_PORTFOLIO_SELECTOR');
    if (versionId !== undefined && !/^portfolio:[a-f0-9]{64}$/.test(versionId))
      fail('INVALID_PORTFOLIO_VERSION');
    if (asOf !== undefined && !isDay(asOf)) fail('INVALID_PORTFOLIO_DATE');
    const row = versionId
      ? db.prepare('SELECT * FROM portfolio_versions WHERE id=?').get(versionId)
      : asOf
        ? db
            .prepare(
              'SELECT * FROM portfolio_versions WHERE as_of<=? ORDER BY as_of DESC,revision DESC LIMIT 1'
            )
            .get(asOf)
        : db
            .prepare('SELECT * FROM portfolio_versions ORDER BY as_of DESC,revision DESC LIMIT 1')
            .get();
    if (!row) return null;
    const input = decode(row.input_json);
    if (
      digest(input) !== row.input_sha ||
      row.id !== 'portfolio:' + row.input_sha ||
      !isRecord(input) ||
      input.asOf !== row.as_of
    )
      fail('PORTFOLIO_STORE_CORRUPT');
    const { correction: metadata, ...payload } = input;
    const restored = metadata === undefined ? undefined : correction.parse(metadata);
    const inspected = inspectPortfolioInput(payload);
    return {
      ...(restored ? { correction: restored } : {}),
      versionId: textColumn(row.id),
      inputSha256: textColumn(row.input_sha),
      asOf: textColumn(row.as_of),
      revision: intColumn(row.revision),
      importedAt: intColumn(row.imported_at),
      draftId: textColumn(row.draft_id),
      reviewSha256: textColumn(row.review_sha),
      input: inspected.input
    };
  }
  function planRestore(db: DatabaseSync, raw: unknown) {
    const request = selection.parse(raw);
    const source = getVersion(db, { versionId: request.source });
    if (!source) fail('PORTFOLIO_VERSION_NOT_FOUND');
    const current = getVersion(db, { asOf: source.asOf });
    if (!current) fail('PORTFOLIO_VERSION_NOT_FOUND');
    return restoration(request, source, current);
  }
  async function previewRestore(context: Context, raw: unknown) {
    return operation(
      context,
      (db) => ({ status: 'preview' as const, ...planRestore(db, raw).preview }),
      true
    );
  }
  async function confirmRestore(context: Context, raw: unknown) {
    return operation(context, (db) =>
      transaction(db, () => {
        const { confirm, preview, ...request } = approval.parse(raw);
        const operationId = 'restore:' + digest({ confirm, preview, ...request });
        const existing = db
          .prepare('SELECT id FROM portfolio_versions WHERE draft_id=?')
          .get(operationId);
        if (existing)
          return {
            status: 'confirmed' as const,
            duplicate: true,
            versionId: textColumn(existing.id)
          };
        const plan = planRestore(db, request);
        if (preview !== plan.preview.preview)
          return { status: 'stale' as const, current: plan.preview };
        const versionId = 'portfolio:' + plan.sha;
        const revision = db
          .prepare('SELECT MAX(revision)+1 AS revision FROM portfolio_versions WHERE as_of=?')
          .get(plan.stored.asOf);
        db.prepare('INSERT INTO portfolio_versions VALUES(?,?,?,?,?,?,?,?)').run(
          versionId,
          plan.sha,
          plan.stored.asOf,
          intColumn(revision?.revision),
          canonical(plan.stored),
          instant(),
          operationId,
          preview
        );
        audit(db, 'restore', operationId, versionId, plan.stored.correction);
        return { status: 'confirmed' as const, duplicate: false, versionId };
      })
    );
  }
  async function readConfirmed(context: Context, versionId: string) {
    if (typeof versionId !== 'string' || !versionId) fail('INVALID_PORTFOLIO_VERSION');
    return operation(
      context,
      (db) => {
        const version = getVersion(db, { versionId });
        return version ? { status: 'available' as const, version } : { status: 'empty' as const };
      },
      true
    );
  }
  async function confirmedVersions(context: Context) {
    return operation(context, (db) => ({
      status: 'available' as const,
      versions: db
        .prepare('SELECT id FROM portfolio_versions ORDER BY as_of DESC,revision DESC')
        .all()
        .map((row) => getVersion(db, { versionId: textColumn(row.id) })!)
    }));
  }
  async function prepare(context: Context, input: unknown) {
    if (!(await admitted(context))) return { status: 'denied' as const };
    const inspected = inspectPortfolioInput(input);
    return operation(context, (db) =>
      transaction(db, () => {
        const existing = db
          .prepare('SELECT id FROM portfolio_versions WHERE input_sha=?')
          .get(inspected.inputSha256);
        if (existing)
          return {
            status: 'already-imported' as const,
            versionId: textColumn(existing.id),
            inputSha256: inspected.inputSha256
          };
        const id = 'draft:' + randomUUID(),
          at = instant();
        db.prepare(
          `INSERT INTO portfolio_drafts(id,input_sha,input_json,anomalies_json,created_at,expires_at,status)
        VALUES(?,?,?,?,?,?,'pending')`
        ).run(
          id,
          inspected.inputSha256,
          canonical(inspected.input),
          canonical(inspected.anomalies),
          at,
          at + draftTtlMs
        );
        audit(db, 'preflight', id, null, {
          inputSha256: inspected.inputSha256,
          anomalies: inspected.anomalies.length
        });
        return draftView(getDraft(db, id));
      })
    );
  }
  async function prepareFile(context: Context, path: string) {
    if (!(await admitted(context))) return { status: 'denied' as const };
    if (!isAbsolute(path)) fail('INVALID_PORTFOLIO_PATH');
    return prepare(context, await readPrivatePortfolioJson(path));
  }
  async function review(context: Context, request: Review) {
    const { draftId, inputSha256, acknowledge } = request ?? {};
    return operation(context, (db) =>
      transaction(db, () => {
        const draft = getDraft(db, draftId);
        if (draft.input_sha !== inputSha256) fail('PORTFOLIO_REVIEW_STALE');
        if (!['pending', 'reviewed'].includes(draft.status)) fail('PORTFOLIO_DRAFT_NOT_REVIEWABLE');
        if (instant() >= draft.expires_at) fail('PORTFOLIO_DRAFT_EXPIRED');
        const expected = draft.anomalies.map((a) => a.id).sort();
        if (
          !Array.isArray(acknowledge) ||
          acknowledge.some((x) => typeof x !== 'string') ||
          new Set(acknowledge).size !== acknowledge.length ||
          canonical([...acknowledge].sort()) !== canonical(expected)
        )
          fail('PORTFOLIO_ANOMALIES_NOT_REVIEWED');
        const reviewSha = digest({ draftId, inputSha256, acknowledged: expected });
        db.prepare(
          "UPDATE portfolio_drafts SET status='reviewed',review_sha=?,acknowledgements_json=? WHERE id=?"
        ).run(reviewSha, canonical(expected), draftId);
        audit(db, 'review', draftId, null, { reviewSha256: reviewSha });
        return draftView(getDraft(db, draftId));
      })
    );
  }
  async function confirm(context: Context, request: Confirmation) {
    const { draftId, inputSha256, reviewSha256 } = request ?? {};
    return operation(context, (db) =>
      transaction(db, () => {
        const draft = getDraft(db, draftId);
        if (draft.input_sha !== inputSha256 || draft.review_sha !== reviewSha256)
          fail('PORTFOLIO_CONFIRMATION_STALE');
        if (draft.status === 'confirmed')
          return {
            status: 'confirmed' as const,
            duplicate: true,
            version: getVersion(db, { versionId: textColumn(draft.version_id) })
          };
        if (draft.status !== 'reviewed') fail('PORTFOLIO_DRAFT_NOT_REVIEWED');
        if (instant() >= draft.expires_at) fail('PORTFOLIO_DRAFT_EXPIRED');
        const expected = digest({
          draftId,
          inputSha256,
          acknowledged: draft.anomalies.map((a) => a.id).sort()
        });
        if (reviewSha256 !== expected) fail('PORTFOLIO_STORE_CORRUPT');
        const previous = db
          .prepare('SELECT id FROM portfolio_versions WHERE input_sha=?')
          .get(inputSha256);
        let versionId = previous ? textColumn(previous.id) : undefined;
        const duplicate = Boolean(versionId);
        if (!versionId) {
          versionId = 'portfolio:' + inputSha256;
          const revision = db
            .prepare(
              'SELECT COALESCE(MAX(revision),0)+1 AS revision FROM portfolio_versions WHERE as_of=?'
            )
            .get(draft.input.asOf)?.revision;
          db.prepare('INSERT INTO portfolio_versions VALUES(?,?,?,?,?,?,?,?)').run(
            versionId,
            inputSha256,
            draft.input.asOf,
            intColumn(revision),
            draft.input_json,
            instant(),
            draftId,
            reviewSha256
          );
        }
        db.prepare("UPDATE portfolio_drafts SET status='confirmed',version_id=? WHERE id=?").run(
          versionId,
          draftId
        );
        audit(db, 'confirm', draftId, versionId, { duplicate });
        return { status: 'confirmed' as const, duplicate, version: getVersion(db, { versionId }) };
      })
    );
  }
  async function cancel(context: Context, request: DraftRef) {
    const { draftId, inputSha256 } = request ?? {};
    return operation(context, (db) =>
      transaction(db, () => {
        const draft = getDraft(db, draftId);
        if (draft.input_sha !== inputSha256) fail('PORTFOLIO_CONFIRMATION_STALE');
        if (draft.status === 'confirmed') fail('PORTFOLIO_ALREADY_CONFIRMED');
        if (draft.status !== 'cancelled') {
          db.prepare("UPDATE portfolio_drafts SET status='cancelled' WHERE id=?").run(draftId);
          audit(db, 'cancel', draftId, null);
        }
        return draftView(getDraft(db, draftId));
      })
    );
  }
  async function overview(context: Context, selector: Selector = {}) {
    return operation(context, (db) => {
      const record = getVersion(db, selector);
      return record
        ? {
            status: 'available' as const,
            ...portfolioOverview(record.input, record.versionId),
            inputSha256: record.inputSha256,
            revision: record.revision,
            requestedAsOf: selector.asOf ?? null
          }
        : { status: 'empty' as const };
    });
  }
  async function compare(context: Context, request: Comparison) {
    const { before, after } = request ?? {};
    return operation(context, (db) => {
      if (!before || !after) fail('INVALID_PORTFOLIO_COMPARISON');
      const a = getVersion(db, before),
        b = getVersion(db, after);
      return a && b
        ? { status: 'available' as const, ...portfolioDiff(a, b) }
        : { status: 'empty' as const };
    });
  }
  async function lookThrough(
    context: Context,
    selector: Selector = {},
    readCompositions?: CompositionReader,
    dimension: Dimension = 'asset'
  ) {
    if (!(await admitted(context))) return { status: 'denied' as const };
    return operation(context, async (db) => {
      const record = getVersion(db, selector);
      if (!record) return { status: 'empty' as const };
      if (typeof readCompositions !== 'function') fail('PORTFOLIO_COMPOSITION_REQUIRED');
      return portfolioLookThrough(
        record.input,
        record.versionId,
        await readCompositions(),
        dimension
      );
    });
  }
  async function history(context: Context) {
    return operation(context, (db) => ({
      status: 'available' as const,
      schemaVersion: 'portfolio-ledger-history@1',
      versions: db
        .prepare(
          'SELECT id AS versionId,input_sha AS inputSha256,as_of AS asOf,revision,imported_at AS importedAt FROM portfolio_versions ORDER BY as_of DESC,revision DESC'
        )
        .all()
        .map((row) => ({
          versionId: textColumn(row.versionId),
          inputSha256: textColumn(row.inputSha256),
          asOf: textColumn(row.asOf),
          revision: intColumn(row.revision),
          importedAt: intColumn(row.importedAt)
        }))
    }));
  }
  async function auditTrail(context: Context) {
    return operation(context, (db) => ({
      status: 'available' as const,
      events: db
        .prepare('SELECT * FROM portfolio_audit ORDER BY sequence')
        .all()
        .map((row) => ({
          sequence: intColumn(row.sequence),
          kind: textColumn(row.kind),
          draftId: optionalText(row.draft_id),
          versionId: optionalText(row.version_id),
          at: intColumn(row.at),
          detail: decode(row.detail_json)
        }))
    }));
  }
  return Object.freeze({
    previewRestore,
    confirmRestore,
    confirmedVersions,
    readConfirmed,
    prepare,
    prepareFile,
    review,
    confirm,
    cancel,
    overview,
    compare,
    lookThrough,
    history,
    auditTrail,
    inspectDraft: (context: Context, draftId: string) =>
      operation(context, (db) => draftView(getDraft(db, draftId)))
  });
}
