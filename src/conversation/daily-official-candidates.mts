import { lstat, open } from 'node:fs/promises';

// Public publisher hints admitted by a trusted worker launcher. This module
// makes no request, accepts no arbitrary origins, and never marks an excerpt
// as a full original. The window is the same one shown in the daily brief.
const MAX_INPUT = 12;
const MAX_SELECTED = 3;
export type OfficialBriefFeedRecord = {
  publisher: 'federal-reserve' | 'sec-edgar';
  url: string;
  publishedAt: string;
  retrievedAt: string;
  title: string;
  summary: string;
};
type QualifiedHint = OfficialBriefFeedRecord & { kind: 'publisher-summary' };
type Bounds = { start: number; end: number; endInclusive: boolean };
const secPath =
  /^\/Archives\/edgar\/data\/([1-9]\d{0,9})\/(\d{18})\/[A-Za-z0-9][A-Za-z0-9_.-]{0,110}\.html?$/u;
const fedPath =
  /^\/newsevents\/(?:pressreleases|speech|testimony)\/[a-z0-9][a-z0-9_-]{0,100}\.htm$/iu;

function epoch(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.test(
      value
    ) ||
    !Number.isFinite(Date.parse(value.slice(0, 10) + 'T00:00:00Z')) ||
    new Date(value.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) !== value.slice(0, 10)
  )
    return null;
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? instant : null;
}

function safeText(value: unknown, max: number) {
  if (
    typeof value !== 'string' ||
    Buffer.byteLength(value) > max ||
    /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/u.test(value)
  )
    return null;
  return value.trim() || null;
}

function qualified(raw: unknown, bounds: Bounds, asOf: number) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<OfficialBriefFeedRecord>;
  if (item.publisher !== 'federal-reserve' && item.publisher !== 'sec-edgar') return null;
  if (typeof item.url !== 'string' || item.url.length > 256) return null;
  let url: URL;
  try {
    url = new URL(item.url);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search)
    return null;
  url.hash = '';
  const sec =
    item.publisher === 'sec-edgar' && url.hostname === 'www.sec.gov'
      ? secPath.exec(url.pathname)
      : null;
  const fed =
    item.publisher === 'federal-reserve' &&
    url.hostname === 'www.federalreserve.gov' &&
    fedPath.test(url.pathname);
  if (!sec && !fed) return null;
  const published = epoch(item.publishedAt),
    retrieved = epoch(item.retrievedAt);
  if (
    published === null ||
    retrieved === null ||
    published < bounds.start ||
    published > bounds.end ||
    (!bounds.endInclusive && published === bounds.end) ||
    retrieved < published ||
    retrieved > asOf
  )
    return null;
  const title = safeText(item.title, 160),
    summary = safeText(item.summary, 420);
  if (!title || !summary) return null;
  const key = sec ? 'sec/' + sec[1] + '/' + sec[2] : url.href.toLowerCase();
  const value: QualifiedHint = {
    kind: 'publisher-summary',
    publisher: item.publisher,
    url: url.href,
    publishedAt: item.publishedAt!,
    retrievedAt: item.retrievedAt!,
    title,
    summary
  };
  return { key, value, published };
}

export function officialBriefCandidates(raw: unknown, bounds: Bounds, runAsOf: string) {
  const asOf = epoch(runAsOf);
  if (
    !Array.isArray(raw) ||
    raw.length > MAX_INPUT ||
    asOf === null ||
    !Number.isFinite(bounds.start) ||
    !Number.isFinite(bounds.end) ||
    bounds.start > bounds.end
  )
    return [];
  // Duplicate accession and same-origin copies count once. A conflicting
  // summary for the same original is ambiguous, not two supporting sources.
  const selected = new Map<string, NonNullable<ReturnType<typeof qualified>> | null>();
  for (const candidate of raw) {
    const result = qualified(candidate, bounds, asOf);
    if (!result) continue;
    if (!selected.has(result.key)) selected.set(result.key, result);
    else {
      const previous = selected.get(result.key);
      if (
        previous &&
        (previous.published !== result.published ||
          previous.value.title !== result.value.title ||
          previous.value.summary !== result.value.summary)
      )
        selected.set(result.key, null);
    }
  }
  return [...selected.values()]
    .filter((item) => item !== null)
    .sort((a, b) => b.published - a.published || a.key.localeCompare(b.key, 'en'))
    .slice(0, MAX_SELECTED)
    .map((item) => item.value);
}

// Trusted operator entry, called once at Worker startup. Invalid snapshots
// do not abort the service and are never handed to the model unfiltered.
export async function readDailyOfficialSnapshot(path: string): Promise<unknown> {
  const max = 12 * 1024;
  let handle;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > max) return undefined;
    handle = await open(path, 'r');
    if (!(await handle.stat()).isFile()) return undefined;
    const buffer = Buffer.alloc(max + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > max) return undefined;
    const bytes = buffer.subarray(0, length);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
