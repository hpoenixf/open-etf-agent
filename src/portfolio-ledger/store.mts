import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { withPortfolioPostgres } from './postgres.mts';
import type { PostgresTransaction } from '../postgres/async-transaction.mts';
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

// Validate values at the storage boundary;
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
  async function operation<T>(context: Context, fn: (db: PostgresTransaction) => Promise<T>) {
    if (!(await admitted(context))) return { status: 'denied' as const };
    return withPortfolioPostgres(directory, ownerId, workspaceId, fn);
  }
  async function many(db: PostgresTransaction, sql: string, ...args: unknown[]) {
    return (await db.query(sql, args)).rows;
  }
  async function one(db: PostgresTransaction, sql: string, ...args: unknown[]) {
    return (await many(db, sql, ...args))[0];
  }
  async function write(db: PostgresTransaction, sql: string, ...args: unknown[]) {
    await db.query(sql, args);
  }
  async function audit(
    db: PostgresTransaction,
    kind: 'preflight' | 'review' | 'confirm' | 'cancel',
    draftId: string,
    versionId: string | null,
    detail: Record<string, unknown> = {}
  ) {
    await write(
      db,
      `INSERT INTO open_etf_local_portfolio.audit(kind,draft_id,version_id,at,detail_json) VALUES($1,$2,$3,$4,$5)`,
      kind,
      draftId,
      versionId,
      instant(),
      canonical(detail)
    );
  }
  async function getDraft(db: PostgresTransaction, id: string) {
    if (!identifier(id)) fail('INVALID_PORTFOLIO_DRAFT');
    const row = await one(db, `SELECT * FROM open_etf_local_portfolio.drafts WHERE id=$1`, id);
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
  function draftView(row: Awaited<ReturnType<typeof getDraft>>) {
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
  async function getVersion(db: PostgresTransaction, { versionId, asOf }: Selector = {}) {
    if (versionId !== undefined && asOf !== undefined) fail('INVALID_PORTFOLIO_SELECTOR');
    if (versionId !== undefined && !/^portfolio:[a-f0-9]{64}$/.test(versionId))
      fail('INVALID_PORTFOLIO_VERSION');
    if (asOf !== undefined && !isDay(asOf)) fail('INVALID_PORTFOLIO_DATE');
    const row = versionId
      ? await one(db, `SELECT * FROM open_etf_local_portfolio.versions WHERE id=$1`, versionId)
      : asOf
        ? await one(
            db,
            `SELECT * FROM open_etf_local_portfolio.versions WHERE as_of<=$1 ORDER BY as_of DESC,revision DESC LIMIT 1`,
            asOf
          )
        : await one(
            db,
            `SELECT * FROM open_etf_local_portfolio.versions ORDER BY as_of DESC,revision DESC LIMIT 1`
          );
    if (!row) return null;
    const input = decode(row.input_json);
    if (
      digest(input) !== row.input_sha ||
      row.id !== 'portfolio:' + row.input_sha ||
      !isRecord(input) ||
      input.asOf !== row.as_of
    )
      fail('PORTFOLIO_STORE_CORRUPT');
    const inspected = inspectPortfolioInput(input);
    return {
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
  async function prepare(context: Context, input: unknown) {
    if (!(await admitted(context))) return { status: 'denied' as const };
    const inspected = inspectPortfolioInput(input);
    return operation(context, async (db) => {
      const existing = await one(
        db,
        `SELECT id FROM open_etf_local_portfolio.versions WHERE input_sha=$1`,
        inspected.inputSha256
      );
      if (existing)
        return {
          status: 'already-imported' as const,
          versionId: textColumn(existing.id),
          inputSha256: inspected.inputSha256
        };
      const id = 'draft:' + randomUUID(),
        at = instant();
      await write(
        db,
        `INSERT INTO open_etf_local_portfolio.drafts(id,input_sha,input_json,anomalies_json,created_at,expires_at,status)
        VALUES($1,$2,$3,$4,$5,$6,'pending')`,
        id,
        inspected.inputSha256,
        canonical(inspected.input),
        canonical(inspected.anomalies),
        at,
        at + draftTtlMs
      );
      await audit(db, 'preflight', id, null, {
        inputSha256: inspected.inputSha256,
        anomalies: inspected.anomalies.length
      });
      return draftView(await getDraft(db, id));
    });
  }
  async function prepareFile(context: Context, path: string) {
    if (!(await admitted(context))) return { status: 'denied' as const };
    if (!isAbsolute(path)) fail('INVALID_PORTFOLIO_PATH');
    return prepare(context, await readPrivatePortfolioJson(path));
  }
  async function review(context: Context, request: Review) {
    const { draftId, inputSha256, acknowledge } = request ?? {};
    return operation(context, async (db) => {
      const draft = await getDraft(db, draftId);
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
      await write(
        db,
        `UPDATE open_etf_local_portfolio.drafts SET status='reviewed',review_sha=$1,acknowledgements_json=$2 WHERE id=$3`,
        reviewSha,
        canonical(expected),
        draftId
      );
      await audit(db, 'review', draftId, null, { reviewSha256: reviewSha });
      return draftView(await getDraft(db, draftId));
    });
  }
  async function confirm(context: Context, request: Confirmation) {
    const { draftId, inputSha256, reviewSha256 } = request ?? {};
    return operation(context, async (db) => {
      const draft = await getDraft(db, draftId);
      if (draft.input_sha !== inputSha256 || draft.review_sha !== reviewSha256)
        fail('PORTFOLIO_CONFIRMATION_STALE');
      if (draft.status === 'confirmed')
        return {
          status: 'confirmed' as const,
          duplicate: true,
          version: await getVersion(db, { versionId: textColumn(draft.version_id) })
        };
      if (draft.status !== 'reviewed') fail('PORTFOLIO_DRAFT_NOT_REVIEWED');
      if (instant() >= draft.expires_at) fail('PORTFOLIO_DRAFT_EXPIRED');
      const expected = digest({
        draftId,
        inputSha256,
        acknowledged: draft.anomalies.map((a) => a.id).sort()
      });
      if (reviewSha256 !== expected) fail('PORTFOLIO_STORE_CORRUPT');
      const previous = await one(
        db,
        `SELECT id FROM open_etf_local_portfolio.versions WHERE input_sha=$1`,
        inputSha256
      );
      let versionId = previous ? textColumn(previous.id) : undefined;
      const duplicate = Boolean(versionId);
      if (!versionId) {
        versionId = 'portfolio:' + inputSha256;
        const revision = (
          await one(
            db,
            `SELECT COALESCE(MAX(revision),0)+1 AS revision FROM open_etf_local_portfolio.versions WHERE as_of=$1`,
            draft.input.asOf
          )
        )?.revision;
        await write(
          db,
          `INSERT INTO open_etf_local_portfolio.versions(id,input_sha,as_of,revision,input_json,imported_at,draft_id,review_sha) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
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
      await write(
        db,
        `UPDATE open_etf_local_portfolio.drafts SET status='confirmed',version_id=$1 WHERE id=$2`,
        versionId,
        draftId
      );
      await audit(db, 'confirm', draftId, versionId, { duplicate });
      return {
        status: 'confirmed' as const,
        duplicate,
        version: await getVersion(db, { versionId })
      };
    });
  }
  async function cancel(context: Context, request: DraftRef) {
    const { draftId, inputSha256 } = request ?? {};
    return operation(context, async (db) => {
      const draft = await getDraft(db, draftId);
      if (draft.input_sha !== inputSha256) fail('PORTFOLIO_CONFIRMATION_STALE');
      if (draft.status === 'confirmed') fail('PORTFOLIO_ALREADY_CONFIRMED');
      if (draft.status !== 'cancelled') {
        await write(
          db,
          `UPDATE open_etf_local_portfolio.drafts SET status='cancelled' WHERE id=$1`,
          draftId
        );
        await audit(db, 'cancel', draftId, null);
      }
      return draftView(await getDraft(db, draftId));
    });
  }
  async function overview(context: Context, selector: Selector = {}) {
    return operation(context, async (db) => {
      const record = await getVersion(db, selector);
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
    return operation(context, async (db) => {
      if (!before || !after) fail('INVALID_PORTFOLIO_COMPARISON');
      const a = await getVersion(db, before),
        b = await getVersion(db, after);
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
    const view = await operation(context, async (db) => ({
      status: 'read' as const,
      record: await getVersion(db, selector)
    }));
    if (view.status === 'denied') return view;
    if (!view.record) return { status: 'empty' as const };
    if (typeof readCompositions !== 'function') fail('PORTFOLIO_COMPOSITION_REQUIRED');
    return portfolioLookThrough(
      view.record.input,
      view.record.versionId,
      await readCompositions(),
      dimension
    );
  }
  async function history(context: Context) {
    return operation(context, async (db) => ({
      status: 'available' as const,
      schemaVersion: 'portfolio-ledger-history@1',
      versions: (
        await many(
          db,
          `SELECT id AS "versionId",input_sha AS "inputSha256",as_of AS "asOf",revision,imported_at AS "importedAt" FROM open_etf_local_portfolio.versions ORDER BY as_of DESC,revision DESC`
        )
      ).map((row) => ({
        versionId: textColumn(row.versionId),
        inputSha256: textColumn(row.inputSha256),
        asOf: textColumn(row.asOf),
        revision: intColumn(row.revision),
        importedAt: intColumn(row.importedAt)
      }))
    }));
  }
  async function auditTrail(context: Context) {
    return operation(context, async (db) => ({
      status: 'available' as const,
      events: (
        await many(db, `SELECT * FROM open_etf_local_portfolio.audit ORDER BY sequence`)
      ).map((row) => ({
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
      operation(context, async (db) => draftView(await getDraft(db, draftId)))
  });
}
