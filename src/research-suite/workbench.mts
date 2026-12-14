import { readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { safeDirectory, ensureSafeDirectory, publishImmutable } from '../storage-files.mjs';
import {
  inspectResearchProject,
  inspectResearchTask,
  readResearchOutput
} from '../research-project.mjs';
import {
  inspectConversation,
  readConversationInput,
  readConversationMessage,
  titleForConversationInput
} from '../conversation.mjs';
import { sha256 } from '../source.mjs';
import { errorCode, object, readSuiteJson } from './boundary.mts';

type Project = { projectDir: string };
type WorkbenchLocation = Project & { projectId: string; directory: string };
type Run = { runId: string };
type ConversationLink = { conversationId: string; messageId: string };
type Labels = { revision: number; tags: string[]; pinned: boolean; archived: boolean };
type CursorEntry = Run & Partial<ConversationLink>;
type Snapshot = {
  schemaVersion: 'research-result-cursor@1';
  projectId: string;
  queryHash: string;
  nonce: string;
  expiresAt: number;
  entries: CursorEntry[];
};
type CursorToken = { v: 1; snapshot: string };
type Source = { sourceId: string; text: string; sha256: string; page?: number; pdf?: unknown };
type SavedOutput = {
  runId?: string;
  kind?: string;
  publicationStatus?: string | null;
  reportStatus?: string;
  report?: { text?: string; sha256?: string } | null;
  answer?: { text?: string; sha256?: string } | null;
  publication?: { content?: { text?: string }; receipt?: { revision?: number } } | null;
  delivery?: { parts?: { content: { text: string } }[] } | null;
  revision?: { revisionId?: string; sources?: Source[] } | null;
};
type PageInput = Project & { filters?: unknown; limit?: number; cursor?: string | null };
type SavedResultScope = Readonly<{ projectId: string; workspaceId: string; ownerId: string }>;
type SavedKind = 'report' | 'published-answer' | 'unavailable';
const webId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(v);
function savedIdentity(output: SavedOutput | null, readError: string | null) {
  if (readError || output?.reportStatus === 'unavailable') return { kind: 'unavailable' as const };
  if (output?.publicationStatus !== 'published') return null;
  const revision = output.publication?.receipt?.revision;
  if (!Number.isSafeInteger(revision) || revision! < 1) return null;
  if (output.kind === 'report' && output.report?.sha256 && output.revision?.revisionId)
    return {
      kind: 'report' as const,
      publicationRevision: revision!,
      artifactRevision: output.revision.revisionId,
      sha256: output.report.sha256
    };
  if (
    output.kind === 'published-answer' &&
    output.reportStatus === 'not-created' &&
    output.answer?.sha256
  )
    return {
      kind: 'published-answer' as const,
      publicationRevision: revision!,
      sha256: output.answer.sha256
    };
  return null;
}

function fail(code: string, status = 400): never {
  throw Object.assign(new Error(code), { code, status });
}
const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v);
const hash = (v: unknown) => sha256(JSON.stringify(v));
const normalized = (v: string) => v.normalize('NFKC').toLocaleLowerCase('zh-CN');
const MAX_ROWS = 5000,
  CURSOR_TTL = 24 * 60 * 60 * 1000;
const recordName = (n: number) => String(n).padStart(8, '0') + '.json';
async function location(projectDir: string): Promise<WorkbenchLocation> {
  projectDir = await safeDirectory(projectDir);
  const { projectId } = await inspectResearchProject({ projectDir });
  return { projectDir, projectId, directory: join(projectDir, 'research-workbench') };
}
async function files(directory: string) {
  try {
    return await readdir(await safeDirectory(directory), { withFileTypes: true });
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return [];
    throw e;
  }
}
async function metadata(loc: WorkbenchLocation, runId: string): Promise<Labels> {
  const directory = join(loc.directory, 'labels', runId);
  const entries = (await files(directory))
    .filter((e) => !e.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (entries.some((e, i) => !e.isFile() || e.name !== recordName(i + 1)) || entries.length > 10000)
    fail('WORKBENCH_METADATA_INVALID', 409);
  if (!entries.length) return { revision: 0, tags: [], pinned: false, archived: false };
  const data = await readSuiteJson(join(directory, entries[entries.length - 1].name), 16384);
  if (
    !object(data) ||
    data.projectId !== loc.projectId ||
    data.runId !== runId ||
    data.revision !== entries.length ||
    data.schemaVersion !== 'research-result-labels@1' ||
    !readTags(data.tags) ||
    typeof data.pinned !== 'boolean' ||
    typeof data.archived !== 'boolean'
  )
    fail('WORKBENCH_SCOPE_MISMATCH', 409);
  return {
    revision: entries.length,
    tags: data.tags,
    pinned: data.pinned,
    archived: data.archived
  };
}
async function conversationLinks(loc: WorkbenchLocation) {
  const links = new Map<string, ConversationLink>(),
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
async function rowFor(
  loc: WorkbenchLocation,
  runId: string,
  link?: ConversationLink,
  deliveredOnly = false
) {
  const { definition, run } = await inspectResearchTask({ projectDir: loc.projectDir, runId });
  if (definition.projectId !== loc.projectId) fail('WORKBENCH_SCOPE_MISMATCH', 409);
  let question = definition.question;
  // For the hosted view only current Conversation admission may authorize a
  // linked result. Fail the row closed rather than guessing a new target.
  const savedCandidate =
    link &&
    webId(link.conversationId) &&
    webId(link.messageId) &&
    run?.status === 'completed' &&
    run.rootStatus === 'completed';
  if (link && !deliveredOnly)
    question = (await readConversationInput({ projectDir: loc.projectDir, ...link })).text;
  const stat = await lstat(join(loc.projectDir, 'tasks', runId + '.json'), { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink()) fail('WORKBENCH_UNSAFE_TASK', 409);
  let output: SavedOutput | null = null;
  let readError: 'RESULT_UNAVAILABLE' | null = null;
  try {
    if (!deliveredOnly) output = await readResearchOutput({ projectDir: loc.projectDir, runId });
    else if (link && savedCandidate) {
      const read = await readConversationMessage({ projectDir: loc.projectDir, ...link });
      if (read.output.runId !== runId) fail('WORKBENCH_SCOPE_MISMATCH', 409);
      question = read.input.text;
      output = read.output;
    }
  } catch (e) {
    if (errorCode(e) === 'WORKBENCH_SCOPE_MISMATCH') throw e;
    if (errorCode(e) !== 'PROJECT_REPORT_NOT_READY') readError = 'RESULT_UNAVAILABLE';
  }
  const text =
    output?.report?.text ??
    output?.answer?.text ??
    output?.publication?.content?.text ??
    output?.delivery?.parts?.map((part) => part.content.text).join('\n\n') ??
    '';
  const status = run?.status;
  return {
    runId,
    ...(link ?? {}),
    title: titleForConversationInput(question) ?? runId,
    question,
    text,
    createdAt: new Date(Number(stat.mtimeMs)).toISOString(),
    createdNs: String(stat.mtimeNs),
    status: typeof status === 'string' ? status : 'scheduled',
    readable: !!text,
    readError,
    ...(deliveredOnly
      ? { revision: 0, tags: [], pinned: false, archived: false }
      : await metadata(loc, runId)),
    sources:
      output?.revision?.sources?.map(({ sourceId, text, sha256, page, pdf }) => ({
        sourceId,
        text,
        sha256,
        ...(pdf ? { page } : {})
      })) ?? [],
    saved: deliveredOnly && savedCandidate ? savedIdentity(output, readError) : null,
    reportSha256: output?.report?.sha256 ?? output?.answer?.sha256 ?? null
  };
}
function filterOptions(input: unknown = {}) {
  if (
    !object(input) ||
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
    typeof searchIn !== 'string' ||
    !['all', 'title', 'body'].includes(searchIn) ||
    typeof status !== 'string' ||
    !['all', 'completed', 'active', 'failed', 'cancelled', 'scheduled'].includes(status) ||
    typeof tag !== 'string' ||
    tag.length > 40 ||
    typeof archived !== 'string' ||
    !['active', 'archived', 'all'].includes(archived) ||
    typeof pinned !== 'string' ||
    !['all', 'true', 'false'].includes(pinned)
  )
    fail('WORKBENCH_FILTER_INVALID');
  const bound = (value: unknown, end: boolean) => {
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
type SavedRow = Awaited<ReturnType<typeof rowFor>>;
function matches(row: SavedRow, f: ReturnType<typeof filterOptions>) {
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
const summary = ({ text, question, sources, createdNs, saved, ...row }: SavedRow) => ({
  ...row,
  excerpt: Array.from(text).slice(0, 240).join('')
});

function savedSummary(row: SavedRow) {
  const saved = row.saved;
  if (!saved || !row.conversationId || !row.messageId) return unavailable(row.runId);
  const { conversationId, messageId } = row;
  const prefix = '/api/conversations/' + conversationId + '/messages/' + messageId;
  const { kind } = saved;
  return {
    runId: row.runId,
    title: row.title,
    createdAt: row.createdAt,
    ...saved,
    ...(kind !== 'unavailable'
      ? {
          openHref: '/#' + conversationId + '~' + messageId,
          originalHref: prefix + (kind === 'report' ? '/report.md' : '/body'),
          ...(kind === 'published-answer' ? { sourcesHref: prefix + '/sources' } : {})
        }
      : {})
  };
}
function unavailable(runId: string): { runId: string; title: string; kind: SavedKind } {
  return { runId, title: runId, kind: 'unavailable' };
}
function readTags(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 12 &&
    value.every(
      (tag: unknown) =>
        typeof tag === 'string' &&
        !!tag.trim() &&
        tag.trim().length <= 40 &&
        !/[\p{Cc}\p{Cf}]/u.test(tag)
    )
  );
}
function decodeCursor(cursor: string): CursorToken & { after: string } {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    fail('WORKBENCH_CURSOR_INVALID');
  }
  if (
    !object(decoded) ||
    decoded.v !== 1 ||
    typeof decoded.snapshot !== 'string' ||
    !/^[a-f0-9]{64}$/.test(decoded.snapshot) ||
    !validId(decoded.after)
  )
    fail('WORKBENCH_CURSOR_INVALID');
  return { v: 1, snapshot: decoded.snapshot, after: decoded.after };
}
function isSnapshot(data: unknown): data is Snapshot {
  return (
    object(data) &&
    data.schemaVersion === 'research-result-cursor@1' &&
    typeof data.projectId === 'string' &&
    typeof data.queryHash === 'string' &&
    typeof data.nonce === 'string' &&
    typeof data.expiresAt === 'number' &&
    Number.isFinite(data.expiresAt) &&
    Array.isArray(data.entries) &&
    data.entries.every(
      (entry: unknown) =>
        object(entry) &&
        validId(entry.runId) &&
        ((entry.conversationId === undefined && entry.messageId === undefined) ||
          (validId(entry.conversationId) && validId(entry.messageId)))
    )
  );
}

/** A cursor freezes only ordered original Run references. No answer/report is copied. */
async function listResults(
  { projectDir, filters = {}, limit = 20, cursor }: PageInput,
  owner?: SavedResultScope
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('WORKBENCH_PAGE_SIZE');
  const loc = await location(projectDir),
    selection = filterOptions(filters);
  if (owner && owner.projectId !== loc.projectId) fail('WORKBENCH_SCOPE_MISMATCH', 409);
  // Immutable cursor snapshots hold only ordered original IDs, not contents.
  // A copied CLI cursor or different owner/workspace cannot be reused here.
  const queryHash = hash(owner ? ['saved-research-results@1', owner, selection] : selection);
  let snapshot: Snapshot;
  let after: string | null = null;
  let token: CursorToken;
  const cachedRows = new Map<string, SavedRow>();
  if (cursor !== undefined && cursor !== null && cursor !== '') {
    if (typeof cursor !== 'string' || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor))
      fail('WORKBENCH_CURSOR_INVALID');
    const decoded = decodeCursor(cursor);
    token = { v: decoded.v, snapshot: decoded.snapshot };
    try {
      const data = await readSuiteJson(
        join(loc.directory, 'cursors', token.snapshot + '.json'),
        1048576
      );
      if (!isSnapshot(data)) fail('WORKBENCH_CURSOR_SCOPE', 409);
      snapshot = data;
    } catch (e) {
      if (errorCode(e) === 'ENOENT') fail('WORKBENCH_CURSOR_EXPIRED', 410);
      throw e;
    }
    if (
      hash(snapshot) !== token.snapshot ||
      snapshot.projectId !== loc.projectId ||
      snapshot.queryHash !== queryHash
    )
      fail('WORKBENCH_CURSOR_SCOPE', 409);
    if (Date.now() > snapshot.expiresAt) fail('WORKBENCH_CURSOR_EXPIRED', 410);
    after = decoded.after;
  } else {
    const links = await conversationLinks(loc);
    const entries = (await files(join(loc.projectDir, 'tasks'))).filter(
      (e) => e.isFile() && e.name.endsWith('.json') && validId(e.name.slice(0, -5))
    );
    if (entries.length > MAX_ROWS) fail('WORKBENCH_SCAN_LIMIT', 413);
    const rows = [];
    for (const e of entries) {
      const runId = e.name.slice(0, -5);
      const row = await rowFor(loc, runId, links.get(runId), owner !== undefined);
      if ((!owner || row.saved) && matches(row, selection)) {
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
    items: (
      | ReturnType<typeof summary>
      | ReturnType<typeof savedSummary>
      | (Run & Labels & { title: string; status: string; readable: false; readError: string })
    )[] = [];
  for (const ref of refs) {
    const { runId, ...link } = ref;
    try {
      const row =
        cachedRows.get(runId) ??
        (await rowFor(
          loc,
          runId,
          link.conversationId && link.messageId
            ? { conversationId: link.conversationId, messageId: link.messageId }
            : undefined,
          owner !== undefined
        ));
      items.push(owner ? savedSummary(row) : summary(row));
    } catch (e) {
      if (owner && errorCode(e) === 'ENOENT') items.push(unavailable(runId));
      else if (errorCode(e) === 'ENOENT')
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
      ? Buffer.from(JSON.stringify({ ...token, after: refs[refs.length - 1].runId })).toString(
          'base64url'
        )
      : null,
    snapshotExpiresAt: new Date(snapshot.expiresAt).toISOString()
  };
}
export async function listResearchResults(options: PageInput) {
  return listResults(options);
}
// The trusted host resolves this scope anew on every request. Use title-only
// filtering for the initial reader and do not expose CLI excerpts or labels.
export async function listSavedResearchResults({
  projectDir,
  scope,
  query = '',
  limit,
  cursor
}: Project & { scope: SavedResultScope; query?: string; limit?: number; cursor?: string }) {
  return listResults(
    {
      projectDir,
      filters: { query, searchIn: 'title', status: 'completed', archived: 'all' },
      limit,
      cursor
    },
    scope
  );
}
export async function readResearchResult({ projectDir, runId }: Project & Run) {
  if (!validId(runId)) fail('WORKBENCH_RUN_ID');
  const loc = await location(projectDir),
    links = await conversationLinks(loc);
  const { createdNs, saved, ...row } = await rowFor(loc, runId, links.get(runId));
  return row;
}
export async function organizeResearchResult({
  projectDir,
  runId,
  expectedRevision,
  patch
}: Project & Run & { expectedRevision: number; patch: unknown }) {
  if (
    !validId(runId) ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    !object(patch) ||
    !Object.keys(patch).length ||
    Object.keys(patch).some((k) => !['tags', 'pinned', 'archived'].includes(k))
  )
    fail('WORKBENCH_LABEL_INPUT');
  const { tags, pinned, archived } = patch;
  if (tags !== undefined && !readTags(tags)) fail('WORKBENCH_TAGS_INVALID');
  if (
    (pinned !== undefined && typeof pinned !== 'boolean') ||
    (archived !== undefined && typeof archived !== 'boolean')
  )
    fail('WORKBENCH_LABEL_INPUT');
  const loc = await location(projectDir),
    task = await inspectResearchTask({ projectDir: loc.projectDir, runId });
  if (task.definition.projectId !== loc.projectId) fail('WORKBENCH_SCOPE_MISMATCH', 409);
  const current = await metadata(loc, runId);
  if (current.revision !== expectedRevision) fail('WORKBENCH_REVISION_CONFLICT', 409);
  const next: Labels = {
    ...current,
    ...(pinned === undefined ? {} : { pinned }),
    ...(archived === undefined ? {} : { archived }),
    ...(tags ? { tags: [...new Set(tags.map((t) => t.trim()))] } : {}),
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
    if (errorCode(e) === 'EEXIST') fail('WORKBENCH_REVISION_CONFLICT', 409);
    throw e;
  }
  return next;
}
