import { readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { safeDirectory, ensureSafeDirectory, publishImmutable } from '../storage-files.mjs';
import {
  inspectResearchProject,
  inspectResearchTask,
  readResearchOutput,
  readProjectJson
} from '../research-project.mjs';
import {
  inspectConversation,
  readConversationInput,
  titleForConversationInput
} from '../conversation.mjs';
import { sha256 } from '../source.mjs';

const fail = (code, status = 400) => {
  throw Object.assign(new Error(code), { code, status });
};
const validId = (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v);
const hash = (v) => sha256(JSON.stringify(v));
const normalized = (v) => v.normalize('NFKC').toLocaleLowerCase('zh-CN');
const MAX_ROWS = 5000,
  CURSOR_TTL = 24 * 60 * 60 * 1000;
const recordName = (n) => String(n).padStart(8, '0') + '.json';
async function location(projectDir) {
  projectDir = await safeDirectory(projectDir);
  const { projectId } = await inspectResearchProject({ projectDir });
  return { projectDir, projectId, directory: join(projectDir, 'research-workbench') };
}
async function files(directory) {
  try {
    return await readdir(await safeDirectory(directory), { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}
async function metadata(loc, runId) {
  const directory = join(loc.directory, 'labels', runId);
  const entries = (await files(directory))
    .filter((e) => !e.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (entries.some((e, i) => !e.isFile() || e.name !== recordName(i + 1)) || entries.length > 10000)
    fail('WORKBENCH_METADATA_INVALID', 409);
  if (!entries.length) return { revision: 0, tags: [], pinned: false, archived: false };
  const data = await readProjectJson(join(directory, entries.at(-1).name), 16384);
  if (
    data.projectId !== loc.projectId ||
    data.runId !== runId ||
    data.revision !== entries.length ||
    data.schemaVersion !== 'research-result-labels@1'
  )
    fail('WORKBENCH_SCOPE_MISMATCH', 409);
  return { revision: data.revision, tags: data.tags, pinned: data.pinned, archived: data.archived };
}
async function conversationLinks(loc) {
  const links = new Map(),
    dirs = await files(join(loc.projectDir, 'conversations'));
  if (dirs.length > 1024) fail('WORKBENCH_SCAN_LIMIT', 413);
  for (const d of dirs) {
    if (!d.isDirectory() || !validId(d.name)) continue;
    const conversation = await inspectConversation({
      projectDir: loc.projectDir,
      conversationId: d.name
    });
    for (const item of conversation.messages)
      links.set(item.runId, { conversationId: d.name, messageId: item.messageId });
  }
  return links;
}
async function rowFor(loc, runId, link) {
  const { definition, run } = await inspectResearchTask({ projectDir: loc.projectDir, runId });
  if (definition.projectId !== loc.projectId) fail('WORKBENCH_SCOPE_MISMATCH', 409);
  let question = definition.question;
  if (link) question = (await readConversationInput({ projectDir: loc.projectDir, ...link })).text;
  const stat = await lstat(join(loc.projectDir, 'tasks', runId + '.json'), { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink()) fail('WORKBENCH_UNSAFE_TASK', 409);
  let output = null,
    readError = null;
  try {
    output = await readResearchOutput({ projectDir: loc.projectDir, runId });
  } catch (e) {
    if (e.code !== 'PROJECT_REPORT_NOT_READY') readError = 'RESULT_UNAVAILABLE';
  }
  const text =
    output?.report?.text ??
    output?.answer?.text ??
    output?.publication?.content?.text ??
    output?.delivery?.parts?.map((part) => part.content.text).join('\n\n') ??
    '';
  return {
    runId,
    ...(link ?? {}),
    title: titleForConversationInput(question) ?? runId,
    question,
    text,
    createdAt: new Date(Number(stat.mtimeMs)).toISOString(),
    createdNs: String(stat.mtimeNs),
    status: run?.status ?? 'scheduled',
    readable: !!text,
    readError,
    ...(await metadata(loc, runId)),
    sources:
      output?.revision?.sources?.map(({ sourceId, text, sha256, page, pdf }) => ({
        sourceId,
        text,
        sha256,
        ...(pdf ? { page } : {})
      })) ?? [],
    reportSha256: output?.report?.sha256 ?? output?.answer?.sha256 ?? null
  };
}
function filterOptions(input = {}) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (k) => !['query', 'searchIn', 'from', 'to', 'status', 'tag', 'archived', 'pinned'].includes(k)
    )
  )
    fail('WORKBENCH_FILTER_INVALID');
  const {
    query = '',
    searchIn = 'all',
    status = 'all',
    tag = '',
    archived = 'active',
    pinned = 'all'
  } = input;
  if (
    typeof query !== 'string' ||
    query.length > 500 ||
    !['all', 'title', 'body'].includes(searchIn) ||
    !['all', 'completed', 'active', 'failed', 'cancelled', 'scheduled'].includes(status) ||
    typeof tag !== 'string' ||
    tag.length > 40 ||
    !['active', 'archived', 'all'].includes(archived) ||
    !['all', 'true', 'false'].includes(pinned)
  )
    fail('WORKBENCH_FILTER_INVALID');
  const bound = (value, end) => {
    if (value === undefined || value === '') return null;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.+)?$/.test(value))
      fail('WORKBENCH_DATE_INVALID');
    const date = Date.parse(
      value.length === 10 ? value + (end ? 'T23:59:59.999+08:00' : 'T00:00:00+08:00') : value
    );
    if (!Number.isFinite(date)) fail('WORKBENCH_DATE_INVALID');
    return date;
  };
  const from = bound(input.from, false),
    to = bound(input.to, true);
  if (from !== null && to !== null && from > to) fail('WORKBENCH_DATE_INVALID');
  return {
    query: normalized(query.trim()),
    searchIn,
    status,
    tag: tag.trim(),
    archived,
    pinned,
    from,
    to
  };
}
function matches(row, f) {
  const time = Date.parse(row.createdAt),
    haystack =
      f.searchIn === 'title'
        ? row.title
        : f.searchIn === 'body'
          ? row.text
          : row.title + '\n' + row.text;
  return (
    (!f.query || normalized(haystack).includes(f.query)) &&
    (!f.tag || row.tags.includes(f.tag)) &&
    (f.status === 'all' || row.status === f.status) &&
    (f.archived === 'all' || row.archived === (f.archived === 'archived')) &&
    (f.pinned === 'all' || row.pinned === (f.pinned === 'true')) &&
    (f.from === null || time >= f.from) &&
    (f.to === null || time <= f.to)
  );
}
const summary = ({ text, question, sources, createdNs, ...row }) => ({
  ...row,
  excerpt: Array.from(text).slice(0, 240).join('')
});

/** A cursor freezes only ordered original Run references. No answer/report is copied. */
export async function listResearchResults({ projectDir, filters = {}, limit = 20, cursor } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('WORKBENCH_PAGE_SIZE');
  const loc = await location(projectDir),
    selection = filterOptions(filters),
    queryHash = hash(selection);
  let snapshot,
    after = null,
    token;
  const cachedRows = new Map();
  if (cursor !== undefined && cursor !== null && cursor !== '') {
    if (typeof cursor !== 'string' || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor))
      fail('WORKBENCH_CURSOR_INVALID');
    try {
      token = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch {
      fail('WORKBENCH_CURSOR_INVALID');
    }
    if (token.v !== 1 || !/^[a-f0-9]{64}$/.test(token.snapshot) || !validId(token.after))
      fail('WORKBENCH_CURSOR_INVALID');
    try {
      snapshot = await readProjectJson(
        join(loc.directory, 'cursors', token.snapshot + '.json'),
        1048576
      );
    } catch (e) {
      if (e.code === 'ENOENT') fail('WORKBENCH_CURSOR_EXPIRED', 410);
      throw e;
    }
    if (
      hash(snapshot) !== token.snapshot ||
      snapshot.projectId !== loc.projectId ||
      snapshot.queryHash !== queryHash
    )
      fail('WORKBENCH_CURSOR_SCOPE', 409);
    if (Date.now() > snapshot.expiresAt) fail('WORKBENCH_CURSOR_EXPIRED', 410);
    after = token.after;
  } else {
    const links = await conversationLinks(loc);
    const entries = (await files(join(projectDir, 'tasks'))).filter(
      (e) => e.isFile() && e.name.endsWith('.json') && validId(e.name.slice(0, -5))
    );
    if (entries.length > MAX_ROWS) fail('WORKBENCH_SCAN_LIMIT', 413);
    const rows = [];
    for (const e of entries) {
      const runId = e.name.slice(0, -5);
      const row = await rowFor(loc, runId, links.get(runId));
      if (matches(row, selection)) {
        rows.push(row);
        cachedRows.set(runId, row);
      }
    }
    rows.sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        (BigInt(a.createdNs) > BigInt(b.createdNs)
          ? -1
          : BigInt(a.createdNs) < BigInt(b.createdNs)
            ? 1
            : a.runId.localeCompare(b.runId))
    );
    snapshot = {
      schemaVersion: 'research-result-cursor@1',
      projectId: loc.projectId,
      queryHash,
      nonce: randomUUID(),
      expiresAt: Date.now() + CURSOR_TTL,
      entries: rows.map(({ runId, conversationId, messageId }) => ({
        runId,
        ...(conversationId ? { conversationId, messageId } : {})
      }))
    };
    token = { v: 1, snapshot: hash(snapshot) };
    if (rows.length > limit) {
      const dir = await ensureSafeDirectory(join(loc.directory, 'cursors'));
      await publishImmutable(dir, token.snapshot + '.json', Buffer.from(JSON.stringify(snapshot)));
    }
  }
  const at = after === null ? -1 : snapshot.entries.findIndex((e) => e.runId === after);
  if (after !== null && at < 0) fail('WORKBENCH_CURSOR_INVALID');
  const refs = snapshot.entries.slice(at + 1, at + 1 + limit),
    items = [];
  for (const ref of refs) {
    const { runId, ...link } = ref;
    try {
      items.push(
        summary(
          cachedRows.get(runId) ??
            (await rowFor(loc, runId, link.conversationId ? link : undefined))
        )
      );
    } catch (e) {
      if (e.code === 'ENOENT')
        items.push({
          runId,
          title: runId,
          status: 'unavailable',
          readable: false,
          readError: 'RESULT_UNAVAILABLE',
          tags: [],
          pinned: false,
          archived: false,
          revision: 0
        });
      else throw e;
    }
  }
  const more = at + 1 + refs.length < snapshot.entries.length;
  return {
    schemaVersion: 'research-results-page@1',
    items,
    total: snapshot.entries.length,
    nextCursor: more
      ? Buffer.from(JSON.stringify({ ...token, after: refs.at(-1).runId })).toString('base64url')
      : null,
    snapshotExpiresAt: new Date(snapshot.expiresAt).toISOString()
  };
}
export async function readResearchResult({ projectDir, runId }) {
  if (!validId(runId)) fail('WORKBENCH_RUN_ID');
  const loc = await location(projectDir),
    links = await conversationLinks(loc);
  const { createdNs, ...row } = await rowFor(loc, runId, links.get(runId));
  return row;
}
export async function organizeResearchResult({ projectDir, runId, expectedRevision, patch }) {
  if (
    !validId(runId) ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    !patch ||
    typeof patch !== 'object' ||
    Array.isArray(patch) ||
    !Object.keys(patch).length ||
    Object.keys(patch).some((k) => !['tags', 'pinned', 'archived'].includes(k))
  )
    fail('WORKBENCH_LABEL_INPUT');
  if (
    patch.tags !== undefined &&
    (!Array.isArray(patch.tags) ||
      patch.tags.length > 12 ||
      patch.tags.some(
        (t) =>
          typeof t !== 'string' || !t.trim() || t.trim().length > 40 || /[\p{Cc}\p{Cf}]/u.test(t)
      ))
  )
    fail('WORKBENCH_TAGS_INVALID');
  for (const key of ['pinned', 'archived'])
    if (patch[key] !== undefined && typeof patch[key] !== 'boolean') fail('WORKBENCH_LABEL_INPUT');
  const loc = await location(projectDir),
    task = await inspectResearchTask({ projectDir: loc.projectDir, runId });
  if (task.definition.projectId !== loc.projectId) fail('WORKBENCH_SCOPE_MISMATCH', 409);
  const current = await metadata(loc, runId);
  if (current.revision !== expectedRevision) fail('WORKBENCH_REVISION_CONFLICT', 409);
  const next = {
    ...current,
    ...patch,
    ...(patch.tags ? { tags: [...new Set(patch.tags.map((t) => t.trim()))] } : {}),
    revision: current.revision + 1
  };
  const record = {
    schemaVersion: 'research-result-labels@1',
    projectId: loc.projectId,
    runId,
    ...next
  };
  const directory = await ensureSafeDirectory(join(loc.directory, 'labels', runId));
  try {
    await publishImmutable(
      directory,
      recordName(next.revision),
      Buffer.from(JSON.stringify(record))
    );
  } catch (e) {
    if (e.code === 'EEXIST') fail('WORKBENCH_REVISION_CONFLICT', 409);
    throw e;
  }
  return next;
}
