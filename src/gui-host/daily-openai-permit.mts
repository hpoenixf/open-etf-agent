import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { safeDirectory } from '../storage/files.mts';
import {
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL
} from '../providers/openai-responses.mts';

export const DAILY_OPENAI_TRIAL_FILE = 'daily-watch-openai-approval.json';
const profile = 'isolated-daily-openai-primary@1' as const;
export const SCHEDULED_DAILY_OPENAI = 'scheduled-daily-openai-primary@1' as const;
const cap = 8192;
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const hash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/u.test(value);
const int = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= low && value <= high;
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}
function fail(code = 'DAILY_OPENAI_APPROVAL_INVALID'): never {
  throw Object.assign(new Error(code), { code });
}

type Scope = {
  projectId: string;
  configSha256: string;
  watchId: string;
  revision: number;
  questionSha256: string;
  scheduledAtMs: number;
};
type RouteBudget = {
  endpoint: typeof OPENAI_RESPONSES_ENDPOINT;
  model: typeof OPENAI_RESPONSES_MODEL;
  serviceTier: 'default';
  maxModelCalls: number;
  maxInputBytes: number;
  maxOutputTokens: number;
};
export type DailyOpenAIBinding = Readonly<
  Scope &
    RouteBudget & {
      approvalSha256: string;
      confirmedAtMs: number;
      expiresAtMs: number;
    } & (
      | { profile: typeof profile }
      | {
          profile: typeof SCHEDULED_DAILY_OPENAI;
          scheduleSha256: string;
          approvedData: 'watch-request-no-owner-sources@1';
          approvedCost: 'one-bounded-model-call@1';
        }
    )
>;
export type ScopedDailyOccurrence = Omit<Scope, 'questionSha256'> & { question: string };

function parse(bytes: Buffer): DailyOpenAIBinding {
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (
    !exact(raw, ['profile', 'scope', 'route', 'approved', 'confirmedAtMs', 'expiresAtMs']) ||
    raw.profile !== profile ||
    !exact(raw.scope, [
      'projectId',
      'configSha256',
      'watchId',
      'revision',
      'questionSha256',
      'scheduledAtMs'
    ]) ||
    !exact(raw.route, [
      'endpoint',
      'model',
      'serviceTier',
      'maxModelCalls',
      'maxInputBytes',
      'maxOutputTokens'
    ]) ||
    !exact(raw.approved, ['provider', 'cost', 'data', 'syntheticOnly'])
  )
    fail();
  const scope = raw.scope;
  const route = raw.route;
  if (
    raw.approved.provider !== true ||
    raw.approved.cost !== true ||
    raw.approved.data !== true ||
    raw.approved.syntheticOnly !== true ||
    !id(scope.projectId) ||
    !hash(scope.configSha256) ||
    !id(scope.watchId) ||
    !int(scope.revision, 1, Number.MAX_SAFE_INTEGER) ||
    !hash(scope.questionSha256) ||
    !int(scope.scheduledAtMs, 1, Number.MAX_SAFE_INTEGER) ||
    !int(raw.confirmedAtMs, 1, scope.scheduledAtMs - 1) ||
    !int(raw.expiresAtMs, scope.scheduledAtMs + 1, scope.scheduledAtMs + 30 * 60_000) ||
    route.endpoint !== OPENAI_RESPONSES_ENDPOINT ||
    route.model !== OPENAI_RESPONSES_MODEL ||
    route.serviceTier !== 'default' ||
    route.maxModelCalls !== 1 ||
    !int(route.maxInputBytes, 1024, 32_768) ||
    !int(route.maxOutputTokens, 256, 1024)
  )
    fail();
  return Object.freeze({
    profile,
    approvalSha256: digest(bytes),
    projectId: scope.projectId,
    configSha256: scope.configSha256,
    watchId: scope.watchId,
    revision: scope.revision,
    questionSha256: scope.questionSha256,
    scheduledAtMs: scope.scheduledAtMs,
    confirmedAtMs: raw.confirmedAtMs,
    expiresAtMs: raw.expiresAtMs,
    endpoint: OPENAI_RESPONSES_ENDPOINT,
    model: OPENAI_RESPONSES_MODEL,
    serviceTier: 'default',
    maxModelCalls: route.maxModelCalls,
    maxInputBytes: route.maxInputBytes,
    maxOutputTokens: route.maxOutputTokens
  });
}

// Only an explicitly configured local Worker should use this isolated trial
// approval. The file contains no credentials, prompt bodies or recipient data.
// Removing or atomically replacing it revokes the frozen bytes on a cold process.
export async function readDailyOpenAIApproval(
  projectDir: string
): Promise<DailyOpenAIBinding | null> {
  const path = join(await safeDirectory(projectDir), DAILY_OPENAI_TRIAL_FILE);
  let h;
  try {
    h = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const s = await h.stat();
    if (
      !s.isFile() ||
      s.nlink !== 1 ||
      (s.mode & 0o777) !== 0o600 ||
      s.size < 1 ||
      s.size > cap ||
      (typeof process.getuid === 'function' && s.uid !== process.getuid())
    )
      fail();
    const bytes = Buffer.alloc(cap + 1);
    const { bytesRead } = await h.read(bytes, 0, bytes.length, 0);
    const read = await h.stat();
    if (bytesRead !== s.size || read.mtimeMs !== s.mtimeMs || read.ctimeMs !== s.ctimeMs) fail();
    const permit = parse(bytes.subarray(0, bytesRead));
    // Do not rely on a self-reported approval time to enable a past occurrence.
    if (s.ctimeMs >= permit.scheduledAtMs) fail();
    return permit;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    return fail();
  } finally {
    await h?.close();
  }
}

export function permitsDailyOpenAIOccurrence(
  permit: DailyOpenAIBinding,
  occurrence: ScopedDailyOccurrence,
  now: number
): boolean {
  return (
    int(now, permit.scheduledAtMs, permit.expiresAtMs - 1) &&
    permit.projectId === occurrence.projectId &&
    permit.configSha256 === occurrence.configSha256 &&
    permit.watchId === occurrence.watchId &&
    permit.revision === occurrence.revision &&
    permit.scheduledAtMs === occurrence.scheduledAtMs &&
    permit.questionSha256 === digest(occurrence.question)
  );
}

export async function requireCurrentDailyOpenAIApproval(
  projectDir: string,
  frozen: DailyOpenAIBinding,
  now: () => number,
  ordinal: number
): Promise<void> {
  const current = await readDailyOpenAIApproval(projectDir);
  if (
    !current ||
    current.approvalSha256 !== frozen.approvalSha256 ||
    !int(now(), current.scheduledAtMs, current.expiresAtMs - 1) ||
    !int(ordinal, 1, current.maxModelCalls)
  )
    fail('DAILY_OPENAI_APPROVAL_NOT_CURRENT');
}
