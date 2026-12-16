// A read projection over the mounted Owner Project. This route cannot admit
// work, change the original, or turn a bare Run identifier into a permission.
import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '../artifacts/source.mts';
import { validateProtectedReportReceipt } from '../artifacts/report.mts';
import { ArtifactStoreValidationError } from '../artifacts/store.mts';
import { titleForConversationInput } from '../conversation/service.mts';
import { inspectResearchTask, readResearchReport } from '../research-project/project.mts';
import { ProjectSourceEvidenceMissingError } from '../research-project/sources.mts';
import { scheduleRunId } from '../schedule/schedule.mts';
import { safeDirectory } from '../storage/files.mts';

const listPath = '/api/saved-research';
const runPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
const detailPattern = /^\/api\/saved-research\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})~([a-f0-9]{64})$/u;
const defaultLimit = 12;
const metadataCandidates = 28;
const maxEntries = 2048;

type TaskKey = { runId: string; time: string };
type Owner = { projectDir: string; projectId: string };
type Failure = { status: number; body: { error: string } };
const absent = (): Failure => ({ status: 404, body: { error: 'NOT_FOUND' } });
const unavailable = (): Failure => ({ status: 410, body: { error: 'SAVED_REPORT_UNAVAILABLE' } });
const invalid = (): Failure => ({ status: 400, body: { error: 'SAVED_RESEARCH_FILTER_INVALID' } });
const guardLimit = (): Failure => ({ status: 503, body: { error: 'SAVED_RESEARCH_SCAN_LIMIT' } });
const storageUnavailable = (): Failure => ({
  status: 503,
  body: { error: 'SAVED_RESEARCH_UNAVAILABLE' }
});
function isOwnerSavedResearchPath(pathname: string) {
  return pathname === listPath || pathname.startsWith(listPath + '/');
}
const codeOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
const absentReceipt = new Set(['ENOENT', 'UNKNOWN_RUN', 'INVALID_PROTECTED_REPORT_RECEIPT']);
const invalidEvidence = new Set([
  'ENOENT',
  'UNKNOWN_RUN',
  'PROJECT_REPORT_NOT_READY',
  'INVALID_PROTECTED_OUTPUT',
  'PROJECT_PDF_CELL_READBACK',
  'PROJECT_SOURCE_INVALID_MANIFEST',
  'PROJECT_SOURCE_INVALID_SNAPSHOT',
  'PROJECT_SOURCE_HASH_MISMATCH',
  'PROJECT_SOURCE_BINDING_MISMATCH'
]);
const hash = (values: unknown[]) => sha256(JSON.stringify(values));
const normalize = (v: string) => v.normalize('NFKC').toLocaleLowerCase('zh-CN').trim();
const compare = (a: TaskKey, b: TaskKey) =>
  BigInt(a.time) > BigInt(b.time)
    ? -1
    : BigInt(a.time) < BigInt(b.time)
      ? 1
      : a.runId < b.runId
        ? -1
        : a.runId > b.runId
          ? 1
          : 0;

async function taskKeys(projectDir: string) {
  let directory;
  try {
    directory = await opendir(await safeDirectory(join(projectDir, 'tasks')));
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return [];
    throw error;
  }
  const names = [];
  let count = 0;
  for await (const entry of directory) {
    if (++count > maxEntries) return null;
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const runId = entry.name.slice(0, -5);
    if (runPattern.test(runId)) names.push(runId);
  }
  const keys: TaskKey[] = [];
  // Stat bounded metadata only. No report/source file or publication body is read for list/filter.
  for (let index = 0; index < names.length; index += 16) {
    for (const key of await Promise.all(
      names.slice(index, index + 16).map(async (runId) => {
        try {
          const stat = await lstat(join(projectDir, 'tasks', runId + '.json'), { bigint: true });
          return stat.isFile() ? { runId, time: String(stat.mtimeNs) } : null;
        } catch (error) {
          if (codeOf(error) === 'ENOENT') return null;
          throw error;
        }
      })
    ))
      if (key) keys.push(key);
  }
  return keys.sort(compare);
}

function decodeCursor(raw: string, scope: string) {
  if (raw.length > 512 || !/^[A-Za-z0-9_-]+$/u.test(raw)) return { kind: 'invalid' as const };
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString());
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 4 ||
      parsed[0] !== 1 ||
      typeof parsed[1] !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(parsed[1]) ||
      typeof parsed[2] !== 'string' ||
      !runPattern.test(parsed[2]) ||
      typeof parsed[3] !== 'string' ||
      !/^\d{1,22}$/u.test(parsed[3])
    )
      return { kind: 'invalid' as const };
    if (parsed[1] !== scope) return { kind: 'scope' as const };
    return { kind: 'ok' as const, key: { runId: parsed[2], time: parsed[3] } };
  } catch {
    return { kind: 'invalid' as const };
  }
}

async function originalReceipt(owner: Owner, runId: string) {
  const { definition, run } = await inspectResearchTask({ projectDir: owner.projectDir, runId });
  if (definition.projectId !== owner.projectId || run?.status !== 'completed') return null;
  // Task files and links use the definition key. One-shot reports live under
  // the occurrence that the frozen schedule identifies, never a caller-supplied Run.
  const persistedRunId = definition.schedule ? scheduleRunId(definition.schedule) : runId;
  if (run.runId !== persistedRunId) return null;
  const publicReport = run.snapshot.publication as { receipt?: unknown } | undefined;
  const raw = publicReport?.receipt ?? run.snapshot.host?.receipt;
  if (!raw) return null; // A completed plain chat or a partial delivery is not a saved report.
  const receipt = validateProtectedReportReceipt(raw);
  const refHash = hash([
    'owner-saved-report@1',
    owner.projectId,
    runId,
    ...(definition.schedule ? [persistedRunId] : []),
    receipt.revisionId,
    receipt.artifactId,
    receipt.sha256,
    receipt.bytes
  ]);
  const title = titleForConversationInput(definition.question) || runId;
  return { receipt, refHash, title, persistedRunId };
}

async function list(owner: Owner, search: URLSearchParams) {
  if (
    [...search.keys()].some((key) => !['q', 'cursor', 'limit'].includes(key)) ||
    search.getAll('q').length > 1 ||
    search.getAll('cursor').length > 1 ||
    search.getAll('limit').length > 1 ||
    (search.get('q')?.length ?? 0) > 80
  )
    return invalid();
  const query = normalize(search.get('q') ?? '');
  if (query.length > 80) return invalid();
  const rawLimit = search.get('limit');
  if (rawLimit !== null && !/^(?:[1-9]|1[0-9]|20)$/u.test(rawLimit)) return invalid();
  const limit = rawLimit === null ? defaultLimit : Number(rawLimit);
  const scope = hash(['owner-saved-report-cursor@1', owner.projectId, query, limit]);
  const raw = search.get('cursor');
  const cursor = raw === null ? null : decodeCursor(raw, scope);
  if (cursor?.kind === 'scope') return absent();
  if (cursor?.kind === 'invalid') return invalid();

  const keys = await taskKeys(owner.projectDir);
  if (!keys) return guardLimit();
  const anchor = cursor?.key;
  const remaining = anchor ? keys.filter((key) => compare(key, anchor) > 0) : keys;
  const items = [];
  let visited = 0;
  for (const key of remaining.slice(0, metadataCandidates)) {
    visited++;
    // A missing/malformed task may not be turned into an answer or fetched elsewhere.
    let original;
    try {
      original = await originalReceipt(owner, key.runId);
    } catch (error) {
      // A removed task or invalid old receipt is not a report; a storage
      // outage, however, must not masquerade as an empty filtered page.
      if (absentReceipt.has(String(codeOf(error)))) continue;
      throw error;
    }
    if (!original || (query && !normalize(original.title).includes(query))) continue;
    const ref = key.runId + '~' + original.refHash;
    items.push({
      ref,
      title: original.title,
      savedAt: new Date(Number(BigInt(key.time) / 1_000_000n)).toISOString(),
      href: '/saved-research#' + ref
    });
    if (items.length === limit) break;
  }
  const last = remaining[visited - 1];
  return {
    status: 200,
    body: {
      items,
      nextCursor:
        last && visited < remaining.length
          ? Buffer.from(JSON.stringify([1, scope, last.runId, last.time])).toString('base64url')
          : null
    }
  };
}

async function detail(owner: Owner, runId: string, refHash: string) {
  let original;
  try {
    original = await originalReceipt(owner, runId);
  } catch (error) {
    return absentReceipt.has(String(codeOf(error))) ? absent() : storageUnavailable();
  }
  if (!original || original.refHash !== refHash) return absent();
  try {
    const saved = await readResearchReport({ projectDir: owner.projectDir, runId });
    const { receipt, title } = original;
    const { revision, report } = saved;
    if (
      saved.status !== 'completed' ||
      saved.runId !== original.persistedRunId ||
      revision.revisionId !== receipt.revisionId ||
      report.artifactId !== receipt.artifactId ||
      report.sha256 !== receipt.sha256 ||
      sha256(report.text) !== receipt.sha256 ||
      report.bytes !== receipt.bytes ||
      JSON.stringify(revision.attachmentIds) !== JSON.stringify(receipt.attachmentIds)
    )
      return unavailable();
    return {
      status: 200,
      body: {
        title,
        report: { text: report.text, sha256: receipt.sha256, revisionId: receipt.revisionId },
        citations: revision.sources.map((source) => ({
          id: source.sourceId,
          page: source.page,
          sha256: source.sha256,
          excerpt: Array.from(source.text).slice(0, 420).join('')
        }))
      }
    };
  } catch (error) {
    // A verified report can be permanently missing or corrupt. A failed
    // storage read is retryable and must not be presented as that conclusion.
    return error instanceof ArtifactStoreValidationError ||
      error instanceof ProjectSourceEvidenceMissingError ||
      invalidEvidence.has(String(codeOf(error)))
      ? unavailable()
      : storageUnavailable();
  }
}

export async function readOwnerSavedResearch(target: string, owner: Owner) {
  // Match the same raw path boundary as the HTTP router. Do not allow URL
  // normalization to transform an unrecognized path into a report reference.
  const queryAt = target.indexOf('?');
  const pathname = queryAt < 0 ? target : target.slice(0, queryAt);
  if (!isOwnerSavedResearchPath(pathname)) return undefined;
  if (target.length > 1200) return invalid();
  if (pathname === listPath) {
    try {
      return await list(owner, new URLSearchParams(queryAt < 0 ? '' : target.slice(queryAt + 1)));
    } catch {
      return storageUnavailable();
    }
  }
  const route = detailPattern.exec(pathname);
  return route && queryAt < 0 ? detail(owner, route[1], route[2]) : absent();
}
