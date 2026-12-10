import { openLocalDatabase, requireLocalDatabase } from '../local-database.mjs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureSafeDirectory } from '../storage-files.mjs';
import { readPrivatePortfolioJson } from '../owner-portfolio-snapshot.mjs';
import {
  canonical,
  digest,
  isDay,
  inspectPortfolioInput,
  portfolioOverview,
  portfolioDiff,
  portfolioLookThrough
} from './model.mjs';

const fail = (code) => {
  throw new Error(code);
};
const identifier = (s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(s);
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
export function createPortfolioLedger({
  directory,
  ownerId,
  workspaceId,
  authorize,
  now = Date.now,
  draftTtlMs = 86_400_000
}) {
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

  async function admitted(context) {
    let principal;
    try {
      principal = await authorize(context);
    } catch {
      return false;
    }
    return (
      principal?.kind === 'owner' &&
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
  async function connect() {
    requireLocalDatabase();
    await ensureSafeDirectory(directory);
    const stat = await lstat(directory);
    if (
      typeof process.getuid !== 'function' ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o077) !== 0
    )
      fail('UNSAFE_PORTFOLIO_DIRECTORY');
    const path = join(directory, 'portfolio.sqlite');
    let fileStat = await lstat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!fileStat) {
      try {
        const h = await open(path, 'wx', 0o600);
        await h.close();
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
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
    const db = openLocalDatabase(path);
    try {
      db.exec('PRAGMA busy_timeout=1000;');
      // Concurrent first opens may race while changing the journal mode before
      // a schema exists. SQLite can return BUSY without honoring busy_timeout
      // for that PRAGMA. Retry only this idempotent local initialization, never
      // an external effect, import transaction or an unknown confirmation.
      const until = Date.now() + 5000;
      for (;;) {
        try {
          db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
          db.exec(SQL);
          db.prepare('INSERT OR IGNORE INTO portfolio_meta VALUES(1,?,?,1)').run(
            ownerId,
            workspaceId
          );
          break;
        } catch (error) {
          if (![5, 6].includes(error.errcode)) throw error;
          if (Date.now() >= until) fail('PORTFOLIO_STORE_BUSY');
          await delay(10);
        }
      }
      db.exec('PRAGMA busy_timeout=10000;');
      const binding = db.prepare('SELECT * FROM portfolio_meta WHERE id=1').get();
      if (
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
  async function operation(context, fn) {
    if (!(await admitted(context))) return { status: 'denied' };
    const db = await connect();
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  }
  function transaction(db, fn) {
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
  function audit(db, kind, draftId, versionId, detail = {}) {
    db.prepare(
      'INSERT INTO portfolio_audit(kind,draft_id,version_id,at,detail_json) VALUES(?,?,?,?,?)'
    ).run(kind, draftId, versionId, instant(), canonical(detail));
  }
  function getDraft(db, id) {
    if (!identifier(id)) fail('INVALID_PORTFOLIO_DRAFT');
    const row = db.prepare('SELECT * FROM portfolio_drafts WHERE id=?').get(id);
    if (!row) fail('PORTFOLIO_DRAFT_NOT_FOUND');
    const input = JSON.parse(row.input_json),
      anomalies = JSON.parse(row.anomalies_json);
    const inspected = inspectPortfolioInput(input);
    if (digest(input) !== row.input_sha || canonical(inspected.anomalies) !== canonical(anomalies))
      fail('PORTFOLIO_STORE_CORRUPT');
    return { ...row, input, anomalies };
  }
  function draftView(row) {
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
      reconciliation: inspectPortfolioInput(row.input).reconciliation
    };
  }
  function getVersion(db, { versionId, asOf } = {}) {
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
    const input = JSON.parse(row.input_json);
    if (
      digest(input) !== row.input_sha ||
      row.id !== 'portfolio:' + row.input_sha ||
      input.asOf !== row.as_of
    )
      fail('PORTFOLIO_STORE_CORRUPT');
    inspectPortfolioInput(input);
    return {
      versionId: row.id,
      inputSha256: row.input_sha,
      asOf: row.as_of,
      revision: row.revision,
      importedAt: row.imported_at,
      draftId: row.draft_id,
      reviewSha256: row.review_sha,
      input
    };
  }
  async function prepare(context, input) {
    if (!(await admitted(context))) return { status: 'denied' };
    const inspected = inspectPortfolioInput(input);
    return operation(context, (db) =>
      transaction(db, () => {
        const existing = db
          .prepare('SELECT id FROM portfolio_versions WHERE input_sha=?')
          .get(inspected.inputSha256);
        if (existing)
          return {
            status: 'already-imported',
            versionId: existing.id,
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
  async function prepareFile(context, path) {
    if (!(await admitted(context))) return { status: 'denied' };
    if (!isAbsolute(path)) fail('INVALID_PORTFOLIO_PATH');
    return prepare(context, await readPrivatePortfolioJson(path));
  }
  async function review(context, { draftId, inputSha256, acknowledge } = {}) {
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
  async function confirm(context, { draftId, inputSha256, reviewSha256 } = {}) {
    return operation(context, (db) =>
      transaction(db, () => {
        const draft = getDraft(db, draftId);
        if (draft.input_sha !== inputSha256 || draft.review_sha !== reviewSha256)
          fail('PORTFOLIO_CONFIRMATION_STALE');
        if (draft.status === 'confirmed')
          return {
            status: 'confirmed',
            duplicate: true,
            version: getVersion(db, { versionId: draft.version_id })
          };
        if (draft.status !== 'reviewed') fail('PORTFOLIO_DRAFT_NOT_REVIEWED');
        if (instant() >= draft.expires_at) fail('PORTFOLIO_DRAFT_EXPIRED');
        const expected = digest({
          draftId,
          inputSha256,
          acknowledged: draft.anomalies.map((a) => a.id).sort()
        });
        if (reviewSha256 !== expected) fail('PORTFOLIO_STORE_CORRUPT');
        let versionId = db
          .prepare('SELECT id FROM portfolio_versions WHERE input_sha=?')
          .get(inputSha256)?.id;
        const duplicate = Boolean(versionId);
        if (!versionId) {
          versionId = 'portfolio:' + inputSha256;
          const revision = db
            .prepare(
              'SELECT COALESCE(MAX(revision),0)+1 AS revision FROM portfolio_versions WHERE as_of=?'
            )
            .get(draft.input.asOf).revision;
          db.prepare('INSERT INTO portfolio_versions VALUES(?,?,?,?,?,?,?,?)').run(
            versionId,
            inputSha256,
            draft.input.asOf,
            revision,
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
        return { status: 'confirmed', duplicate, version: getVersion(db, { versionId }) };
      })
    );
  }
  async function cancel(context, { draftId, inputSha256 } = {}) {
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
  async function overview(context, selector = {}) {
    return operation(context, (db) => {
      const record = getVersion(db, selector);
      return record
        ? {
            status: 'available',
            ...portfolioOverview(record.input, record.versionId),
            inputSha256: record.inputSha256,
            revision: record.revision,
            requestedAsOf: selector.asOf ?? null
          }
        : { status: 'empty' };
    });
  }
  async function compare(context, { before, after } = {}) {
    return operation(context, (db) => {
      if (!before || !after) fail('INVALID_PORTFOLIO_COMPARISON');
      const a = getVersion(db, before),
        b = getVersion(db, after);
      return a && b ? { status: 'available', ...portfolioDiff(a, b) } : { status: 'empty' };
    });
  }
  async function lookThrough(context, selector = {}, readCompositions, dimension = 'asset') {
    if (!(await admitted(context))) return { status: 'denied' };
    return operation(context, async (db) => {
      const record = getVersion(db, selector);
      if (!record) return { status: 'empty' };
      if (typeof readCompositions !== 'function') fail('PORTFOLIO_COMPOSITION_REQUIRED');
      return portfolioLookThrough(
        record.input,
        record.versionId,
        await readCompositions(),
        dimension
      );
    });
  }
  async function history(context) {
    return operation(context, (db) => ({
      status: 'available',
      schemaVersion: 'portfolio-ledger-history@1',
      versions: db
        .prepare(
          'SELECT id AS versionId,input_sha AS inputSha256,as_of AS asOf,revision,imported_at AS importedAt FROM portfolio_versions ORDER BY as_of DESC,revision DESC'
        )
        .all()
    }));
  }
  async function auditTrail(context) {
    return operation(context, (db) => ({
      status: 'available',
      events: db
        .prepare('SELECT * FROM portfolio_audit ORDER BY sequence')
        .all()
        .map((row) => ({
          sequence: row.sequence,
          kind: row.kind,
          draftId: row.draft_id,
          versionId: row.version_id,
          at: row.at,
          detail: JSON.parse(row.detail_json)
        }))
    }));
  }
  return Object.freeze({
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
    inspectDraft: (context, draftId) => operation(context, (db) => draftView(getDraft(db, draftId)))
  });
}
