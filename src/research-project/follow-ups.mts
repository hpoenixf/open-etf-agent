// Owner-selected continuity only; never conversation history, model writes or a task.
import { sha256 } from '../artifacts/source.mts';
import {
  withPostgresRuntimeScope,
  type PostgresTransaction
} from '../postgres/async-transaction.mts';
import { postgresOwnerScope } from '../postgres/owner-scope.mts';
import {
  FOLLOW_UP_ID,
  followUpInstant as iso,
  validateDueFollowUps
} from '../schedule/follow-up-due.mts';
import { projectPostgres } from './persistence.mts';
import { inspectResearchProject, inspectResearchTask, readResearchOutput } from './project.mts';

const events = 'research_follow_up_events';
const columns =
  'id,revision,state,title,due_at,daily,run_id,report_revision,report_sha256,source_id,source_sha256';
const head = `SELECT DISTINCT ON (id) ${columns} FROM ${events} ORDER BY id,revision DESC`;
const listPageSize = 32;
const maxEvents = 8192;
type Binding = { projectDir: string; projectId: string };
type State = 'open' | 'closed' | 'revoked';
type Row = {
  id: string;
  revision: number;
  state: State;
  title: string;
  due_at: string;
  daily: boolean;
  run_id: string;
  report_revision: string;
  report_sha256: string;
  source_id: string;
  source_sha256: string;
};
type ReportLink = {
  runId: string;
  reportRevision: string;
  reportSha256: string;
  sourceId: string;
  sourceSha256: string;
};
type Details = { title: string; dueAt: string; daily: boolean };
type Mutation =
  | { operation: 'confirm'; operationId: string; id: string; details: Details; link: ReportLink }
  | {
      operation: 'update';
      operationId: string;
      id: string;
      expectedRevision: number;
      details: Details;
    }
  | { operation: 'close' | 'revoke'; operationId: string; id: string; expectedRevision: number };

const fields = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const matches = (v: unknown, spec: string): v is Record<string, unknown> =>
  fields(v) && Object.keys(v).sort().join(',') === spec;
const hash = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 64 && /^[a-f0-9]+$/.test(v);
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
function token(v: unknown, re: RegExp): v is string {
  return typeof v === 'string' && v === v.trim() && re.test(v);
}
function text(v: unknown, limit: number): v is string {
  return (
    typeof v === 'string' &&
    v.trim() === v &&
    v.length > 0 &&
    Buffer.byteLength(v) <= limit &&
    v.isWellFormed() &&
    !/[\p{Cc}\p{Cf}]/u.test(v)
  );
}
function details(v: unknown): Details {
  if (
    !matches(v, 'daily,dueAt,title') ||
    !text(v.title, 256) ||
    !iso(v.dueAt) ||
    typeof v.daily !== 'boolean'
  )
    fail('FOLLOW_UP_REQUEST_INVALID');
  return { title: v.title, dueAt: v.dueAt, daily: v.daily };
}
function link(v: unknown): ReportLink {
  if (
    !matches(v, 'reportRevision,reportSha256,runId,sourceId,sourceSha256') ||
    !token(v.runId, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/) ||
    !token(v.reportRevision, /^revision:sha256:[a-f0-9]{64}$/) ||
    !hash(v.reportSha256) ||
    !text(v.sourceId, 200) ||
    !hash(v.sourceSha256)
  )
    fail('FOLLOW_UP_REPORT_IDENTITY_REQUIRED');
  return {
    runId: v.runId,
    reportRevision: v.reportRevision,
    reportSha256: v.reportSha256,
    sourceId: v.sourceId,
    sourceSha256: v.sourceSha256
  };
}
function mutation(v: unknown): Mutation {
  if (!fields(v) || !token(v.operationId, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/))
    fail('FOLLOW_UP_REQUEST_INVALID');
  if (v.operation === 'confirm') {
    if (!matches(v, 'details,link,operation,operationId')) fail('FOLLOW_UP_REQUEST_INVALID');
    const original = link(v.link);
    // Identical evidence in this immutable original cannot be re-added as a
    // different follow-up (including after revocation).
    const id = 'fu-' + sha256(JSON.stringify(original)).slice(0, 48);
    return {
      operation: 'confirm',
      operationId: v.operationId,
      id,
      details: details(v.details),
      link: original
    };
  }
  if (
    !token(v.id, FOLLOW_UP_ID) ||
    typeof v.expectedRevision !== 'number' ||
    !Number.isSafeInteger(v.expectedRevision) ||
    v.expectedRevision < 1
  )
    fail('FOLLOW_UP_REQUEST_INVALID');
  const selector = { operationId: v.operationId, id: v.id, expectedRevision: v.expectedRevision };
  if (v.operation === 'update' && matches(v, 'details,expectedRevision,id,operation,operationId'))
    return { operation: 'update', ...selector, details: details(v.details) };
  if (
    (v.operation === 'close' || v.operation === 'revoke') &&
    matches(v, 'expectedRevision,id,operation,operationId')
  )
    return { operation: v.operation, ...selector };
  return fail('FOLLOW_UP_REQUEST_INVALID');
}
function reportLink(row: Row): ReportLink {
  return {
    runId: row.run_id,
    reportRevision: row.report_revision,
    reportSha256: row.report_sha256,
    sourceId: row.source_id,
    sourceSha256: row.source_sha256
  };
}
function view(row: Row) {
  const identity = { id: row.id, revision: row.revision, state: row.state };
  return row.state === 'revoked'
    ? identity
    : { ...identity, title: row.title, dueAt: row.due_at, daily: row.daily, link: reportLink(row) };
}
async function current(tx: PostgresTransaction, id: string) {
  return (
    await tx.query<Row>(
      `SELECT ${columns} FROM ${events} WHERE id=$1 ORDER BY revision DESC LIMIT 1`,
      [id]
    )
  ).rows[0];
}
async function sameOperation(tx: PostgresTransaction, item: Mutation, checksum: string) {
  const [first] = (
    await tx.query<{ id: string; request_sha256: string }>(
      `SELECT id,request_sha256 FROM ${events} WHERE operation_id=$1`,
      [item.operationId]
    )
  ).rows;
  if (!first) return null;
  if (first.id !== item.id || first.request_sha256 !== checksum)
    fail('FOLLOW_UP_OPERATION_CONFLICT');
  const latest = await current(tx, item.id);
  if (!latest) return fail('FOLLOW_UP_STATE_UNAVAILABLE');
  // Never return an old active revision on replay after its revocation.
  return { replayed: true, item: view(latest) };
}
async function confirmSource(projectDir: string, projectId: string, original: ReportLink) {
  const pointer = { projectDir, runId: original.runId };
  const { definition, run } = await inspectResearchTask(pointer);
  if (
    definition.projectId !== projectId ||
    !run ||
    run.status !== 'completed' ||
    run.runId !== original.runId ||
    run.rootId !== original.runId ||
    run.parentRunId !== null ||
    Object.hasOwn(run.definition.config, 'documentProtection')
  )
    return fail('FOLLOW_UP_REPORT_IDENTITY_REQUIRED');
  const output: unknown = await readResearchOutput(pointer);
  if (
    !fields(output) ||
    output.kind !== 'report' ||
    output.runId !== original.runId ||
    output.publicationStatus !== 'published' ||
    !fields(output.report) ||
    output.report.sha256 !== original.reportSha256 ||
    !fields(output.revision) ||
    output.revision.revisionId !== original.reportRevision ||
    !Array.isArray(output.revision.sources) ||
    !output.revision.sources.some(
      (s: unknown) =>
        fields(s) && s.sourceId === original.sourceId && s.sha256 === original.sourceSha256
    )
  )
    return fail('FOLLOW_UP_REPORT_IDENTITY_REQUIRED');
  return original;
}
async function projectScope({ projectDir, projectId }: Binding) {
  if (!token(projectId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/))
    fail('FOLLOW_UP_PROJECT_REQUIRED');
  const project = await inspectResearchProject({
    projectDir,
    expectedPostgresProjectId: projectId
  });
  const db = projectPostgres(project);
  if (!db || project.projectId !== db.workspace) return fail('FOLLOW_UP_PROJECT_REQUIRED');
  const scope = postgresOwnerScope(
    { workspace: db.workspace, namespace: 'owner' },
    'research-follow-ups'
  );
  return <T,>(readOnly: boolean, action: (tx: PostgresTransaction) => Promise<T>) =>
    withPostgresRuntimeScope(db.connectionString, { scope, readOnly }, async (tx, tables) => {
      if (!tables.includes(events)) return fail('FOLLOW_UP_POSTGRES_SCHEMA_REQUIRED');
      return action(tx);
    });
}
export async function changeFollowUp(binding: Binding, request: unknown, approved: unknown) {
  if (approved !== true) return fail('FOLLOW_UP_OWNER_CONFIRM_REQUIRED');
  const item = mutation(request);
  const checksum = sha256(JSON.stringify(item));
  const scoped = await projectScope(binding);
  if (item.operation === 'confirm') {
    const replay = await scoped(true, (tx) => sameOperation(tx, item, checksum));
    if (replay) return replay;
    // Current owner reads the original outside the write transaction; original
    // report/evidence identities are immutable, not Model-supplied text.
    await confirmSource(binding.projectDir, binding.projectId, item.link);
  }
  return scoped(false, async (tx) => {
    const replay = await sameOperation(tx, item, checksum);
    if (replay) return replay;
    const old = await current(tx, item.id);
    if (item.operation === 'confirm') {
      if (old) return fail('FOLLOW_UP_ID_CONFLICT');
    } else {
      if (!old) return fail('FOLLOW_UP_NOT_FOUND');
      if (old.state === 'revoked') return fail('FOLLOW_UP_REVOKED');
      if (
        old.revision !== item.expectedRevision ||
        (old.state !== 'open' && item.operation !== 'revoke')
      )
        return fail('FOLLOW_UP_REVISION_CONFLICT');
    }
    const [{ count }] = (
      await tx.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${events}`)
    ).rows;
    const next = (old?.revision ?? 0) + 1;
    // Keep a separate lifecycle reserve so reaching the cap cannot prevent
    // owners from closing/revoking a still-open item.
    if (
      (item.operation === 'confirm' || item.operation === 'update') &&
      (count >= maxEvents || next >= 998)
    )
      return fail('FOLLOW_UP_HISTORY_LIMIT');
    const ref = item.operation === 'confirm' ? item.link : reportLink(old!);
    const selection =
      'details' in item ? item.details : { title: old!.title, dueAt: old!.due_at, daily: false };
    const state =
      item.operation === 'close' ? 'closed' : item.operation === 'revoke' ? 'revoked' : 'open';
    const [row] = (
      await tx.query<Row>(
        `INSERT INTO ${events}
      (id,revision,operation_id,request_sha256,state,title,due_at,daily,run_id,report_revision,report_sha256,source_id,source_sha256)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ${columns}`,
        [
          item.id,
          next,
          item.operationId,
          checksum,
          state,
          selection.title,
          selection.dueAt,
          selection.daily,
          ref.runId,
          ref.reportRevision,
          ref.reportSha256,
          ref.sourceId,
          ref.sourceSha256
        ]
      )
    ).rows;
    return { replayed: false, item: view(row) };
  });
}
function cursor(value: unknown) {
  // Canonical UTC instant (24) + "~" + canonical follow-up ID (51).
  if (typeof value !== 'string' || value.length !== 76) return fail('FOLLOW_UP_REQUEST_INVALID');
  const fields = value.split('~');
  if (fields.length !== 2 || !iso(fields[0]) || !token(fields[1], FOLLOW_UP_ID))
    return fail('FOLLOW_UP_REQUEST_INVALID');
  return fields;
}

export async function listFollowUps(binding: Binding, id?: string, after?: string) {
  if (id !== undefined && (after !== undefined || !token(id, FOLLOW_UP_ID)))
    return fail('FOLLOW_UP_REQUEST_INVALID');
  const position = after === undefined ? undefined : cursor(after);
  const scoped = await projectScope(binding);
  return scoped(true, async (tx) => {
    if (id) {
      const item = await current(tx, id);
      if (!item) return fail('FOLLOW_UP_NOT_FOUND');
      return { item: view(item) };
    }
    // Read current heads within the same Project scope; a cursor is only a sort
    // position. One look-ahead row tells the CLI whether there is another page.
    const items = (
      await tx.query<Row>(
        `SELECT * FROM (${head}) AS h WHERE state <> 'revoked'
        ${position ? 'AND (due_at,id) > ($1,$2)' : ''}
        ORDER BY due_at,id LIMIT ${listPageSize + 1}`,
        position
      )
    ).rows;
    const next = items.length > listPageSize ? items[listPageSize - 1] : undefined;
    return {
      items: items.slice(0, listPageSize).map(view),
      ...(next ? { nextCursor: next.due_at + '~' + next.id } : {})
    };
  });
}
export async function readDueFollowUps(binding: Binding, asOf: unknown, approved: unknown) {
  if (approved !== true) return fail('FOLLOW_UP_OWNER_CONFIRM_REQUIRED');
  if (!iso(asOf)) return fail('FOLLOW_UP_REQUEST_INVALID');
  const scoped = await projectScope(binding);
  return scoped(true, async (tx) => {
    const rows = (
      await tx.query<{ id: string; revision: number; due_at: string }>(
        `SELECT id,revision,due_at FROM (
          SELECT DISTINCT ON (id) id,revision,state,due_at,daily
            FROM ${events} ORDER BY id,revision DESC
        ) AS h WHERE state = 'open' AND daily AND due_at <= $1 ORDER BY due_at,id LIMIT 8`,
        [asOf]
      )
    ).rows;
    return validateDueFollowUps(
      rows.map((r) => ({ id: r.id, revision: r.revision, dueAt: r.due_at }))
    );
  });
}
