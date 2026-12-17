import { ownerDocumentUrl } from '../web/policy.mts';

const sources = {
  'federal-reserve': ['federalreserve.gov', 'www.federalreserve.gov'],
  bls: ['bls.gov', 'www.bls.gov'],
  bea: ['bea.gov', 'www.bea.gov'],
  'us-treasury': ['home.treasury.gov', 'www.treasury.gov'],
  'sec-edgar': ['sec.gov', 'www.sec.gov'],
  nyse: ['nyse.com', 'www.nyse.com'],
  nasdaq: ['nasdaq.com', 'www.nasdaq.com', 'nasdaqtrader.com', 'www.nasdaqtrader.com'],
  hkex: ['hkex.com.hk', 'www.hkex.com.hk', 'hkexnews.hk', 'www.hkexnews.hk'],
  sfc: ['sfc.hk', 'www.sfc.hk'],
  sse: ['sse.com.cn', 'www.sse.com.cn'],
  szse: ['szse.cn', 'www.szse.cn'],
  csrc: ['csrc.gov.cn', 'www.csrc.gov.cn']
} as const;
export type BackupPublisher = keyof typeof sources;

const topics = {
  'us-macro': {
    query: 'US Federal Reserve, Treasury, and official economic release announcements',
    publishers: ['federal-reserve', 'bls', 'bea', 'us-treasury']
  },
  'us-markets': {
    query: 'US exchange notices, SEC filings, and official US equities market announcements',
    publishers: ['sec-edgar', 'nyse', 'nasdaq']
  },
  'hong-kong-markets': {
    query: 'Hong Kong exchange notices, issuer disclosures, and regulator announcements',
    publishers: ['hkex', 'sfc']
  },
  'mainland-china-markets': {
    query: '上海深圳交易所公开公告、上市公司披露与证监会公告',
    publishers: ['sse', 'szse', 'csrc']
  }
} as const satisfies Record<string, { query: string; publishers: readonly BackupPublisher[] }>;
export type PublicBackupTopic = keyof typeof topics;

export function publicBackupTopic(value: unknown): PublicBackupTopic | undefined {
  return typeof value === 'string' && Object.hasOwn(topics, value)
    ? (value as PublicBackupTopic)
    : undefined;
}

export function publicBackupPlan(
  topic: PublicBackupTopic,
  excludedPublishers: readonly BackupPublisher[]
) {
  const plan = topics[topic];
  return {
    query: plan.query,
    domains: plan.publishers
      .filter((p) => !excludedPublishers.includes(p))
      .flatMap((p) => [...sources[p]])
  };
}

const maxHits = 3;
const maxLookupMs = 4000;
const maxTextChars = 360;
const maxSeen = 128;
const maxWindowMs = 72 * 3600 * 1000;
export const DAILY_BACKUP_MAX_HITS = maxHits;
const maxExcerptChars = 1000;

export type BackupSearchRequest = Readonly<{
  topic: PublicBackupTopic;
  start: string;
  end: string;
  excludedPublishers: readonly BackupPublisher[];
  reviewExcerpt: boolean;
  signal: AbortSignal;
}>;

export type BackupSearchHit = Readonly<{
  url: string;
  estimatedPublishedOrUpdatedAt?: string;
  // Transient. Never forward to prompts, diagnostics, or public output.
  transientExcerpt?: string;
}>;

export type DailyBackupSearch = (input: BackupSearchRequest) => Promise<readonly BackupSearchHit[]>;

type Reviewed = Readonly<{
  rights: 'publisher-permitted';
  support: 'direct-low-stakes';
  // Verified against the publisher or a dated first-party summary, not a search timestamp.
  publishedAt: string;
  // Short directly supported fact, not the provider result text or a model guess.
  fact: string;
  disclosureId?: string;
}>;

// A trusted editorial policy, not a model tool or a capability to request more data.
export type ReviewBackupExcerpt = (
  input: Readonly<{
    publisher: BackupPublisher;
    url: string;
    transientExcerpt: string;
  }>
) => Reviewed | undefined;

type Candidate =
  | Readonly<{
      kind: 'discovery-only';
      publisher: BackupPublisher;
      url: string;
      estimatedPublishedOrUpdatedAt?: string;
    }>
  | Readonly<{
      kind: 'provider-excerpt';
      publisher: BackupPublisher;
      url: string;
      publishedAt: string;
      fact: string;
    }>;

type Options = Readonly<{
  search?: DailyBackupSearch;
  authorization?: Readonly<{
    watchAllowsBackup: true;
    effectiveAccountTermsPermitDiscovery: true;
    maxSearchCredits: 1;
    effectiveAccountTermsPermitExcerpt?: true;
  }>;
  reviewExcerpt?: ReviewBackupExcerpt;
}>;

type Input = Readonly<{
  // Selected by the trusted Watch, not parsed from a user question or a portfolio.
  topic?: unknown;
  window: Readonly<{ start: string; end: string; endInclusive: boolean }>;
  remainingMs: number;
  officialLookupSettled: boolean;
  qualifyingSourceCount: number;
  failedFirstReads: number;
  seenUrls?: readonly string[];
  // Omit publishers already selected or whose originals were already attempted.
  excludedPublishers?: readonly BackupPublisher[];
  seenDisclosureIds?: readonly string[];
  signal?: AbortSignal;
}>;

type Result = Readonly<{
  status: 'disabled' | 'not-needed' | 'exhausted' | 'unavailable' | 'complete';
  candidates: readonly Candidate[];
}>;

const no = (status: Result['status']): Result => ({ status, candidates: [] });

export function zonedBackupInstant(value: unknown): number {
  if (typeof value !== 'string') return NaN;
  const parts =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      value
    );
  if (!parts || parts[1] < '2000-01-01' || parts[1] > '2199-12-31') return NaN;
  const day = new Date(parts[1] + 'T00:00:00Z');
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== parts[1]) return NaN;
  return Date.parse(value);
}

function originalUrl(value: unknown) {
  try {
    const url = new URL(ownerDocumentUrl(value));
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_[a-z_]+|gclid|fbclid)$/i.test(key)) url.searchParams.delete(key);
      else return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

const sourceByUrl = (topic: PublicBackupTopic, url: URL) =>
  topics[topic].publishers.find((p) => (sources[p] as readonly string[]).includes(url.hostname));
const urlKey = (url: URL | undefined) => url && url.hostname.replace(/^www\./, '') + url.pathname;

function boundedText(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string' || value.length > limit * 2) return undefined;
  const cleaned = value.replace(/\s+/gu, ' ').trim();
  return cleaned && Array.from(cleaned).length <= limit && !/[<>\p{Cc}\p{Cf}]/u.test(cleaned)
    ? cleaned
    : undefined;
}
export const boundedTransientBackupExcerpt = (value: unknown) =>
  boundedText(value, maxExcerptChars);

const disclosure = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9:._/-]{1,120}$/.test(value);

// Create once for a single authorized editorial pass. This closure bounds a
// local attempt; it is not a retry policy or a replacement for durable ownership.
export function createDailyBackupDiscovery({ search, authorization, reviewExcerpt }: Options = {}) {
  const enabled =
    authorization?.watchAllowsBackup === true &&
    authorization.effectiveAccountTermsPermitDiscovery === true &&
    authorization.maxSearchCredits === 1;
  const review =
    authorization?.effectiveAccountTermsPermitExcerpt === true ? reviewExcerpt : undefined;
  let attempted = false;
  return async (input: Input): Promise<Result> => {
    if (!enabled || !search) return no('disabled');
    if (attempted) return no('exhausted');
    const topic = publicBackupTopic(input.topic);
    const start = zonedBackupInstant(input.window?.start);
    const end = zonedBackupInstant(input.window?.end);
    if (
      !topic ||
      input.officialLookupSettled !== true ||
      input.qualifyingSourceCount !== 0 ||
      !Number.isSafeInteger(input.failedFirstReads) ||
      input.failedFirstReads < 1 ||
      !Number.isSafeInteger(input.remainingMs) ||
      input.remainingMs < 1 ||
      input.signal?.aborted ||
      typeof input.window?.endInclusive !== 'boolean' ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      end - start > maxWindowMs ||
      (input.seenUrls?.length ?? 0) > maxSeen ||
      (input.excludedPublishers?.length ?? 0) > maxSeen ||
      (input.seenDisclosureIds?.length ?? 0) > maxSeen
    )
      return no('not-needed');
    const { endInclusive } = input.window;
    const inWindow = (t: number) => t >= start && (endInclusive ? t <= end : t < end);
    const seenUrls = new Set(input.seenUrls?.map((u) => urlKey(originalUrl(u))));
    const blockedPublishers = new Set(input.excludedPublishers);
    const seenDisclosures = new Set(input.seenDisclosureIds?.filter(disclosure));
    if (topics[topic].publishers.every((p) => blockedPublishers.has(p))) return no('not-needed');

    attempted = true;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), Math.min(maxLookupMs, input.remainingMs));
    const signal = input.signal
      ? AbortSignal.any([input.signal, deadline.signal])
      : deadline.signal;
    let onAbort!: () => void;
    const stopped = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error('DAILY_BACKUP_STOPPED'));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const hits = await Promise.race([
        Promise.resolve().then(() => {
          signal.throwIfAborted();
          return search({
            topic,
            start: new Date(start).toISOString(),
            end: new Date(end).toISOString(),
            excludedPublishers: [...blockedPublishers],
            reviewExcerpt: !!review,
            signal
          });
        }),
        stopped
      ]);
      if (signal.aborted || !Array.isArray(hits)) return no('unavailable');

      const candidates: Candidate[] = [];
      for (const hit of hits.slice(0, maxHits) as readonly BackupSearchHit[]) {
        const url = originalUrl(hit?.url);
        const publisher = url && sourceByUrl(topic, url);
        const original = urlKey(url);
        if (!url || !publisher || seenUrls.has(original) || blockedPublishers.has(publisher))
          continue;
        const estimate = zonedBackupInstant(hit.estimatedPublishedOrUpdatedAt);
        const excerpt = review && boundedTransientBackupExcerpt(hit.transientExcerpt);
        let checked: Reviewed | undefined;
        if (excerpt && review) {
          try {
            checked = review({ publisher, url: url.href, transientExcerpt: excerpt });
          } catch {
            // Do not expose the provider text, key, or policy exception.
          }
        }
        const verified = zonedBackupInstant(checked?.publishedAt);
        if (
          (Number.isFinite(estimate) && !inWindow(estimate)) ||
          (Number.isFinite(verified) && !inWindow(verified))
        )
          continue;
        const key = checked?.disclosureId;
        if (disclosure(key) && seenDisclosures.has(key)) continue;
        const fact = boundedText(checked?.fact, maxTextChars);
        if (
          checked?.rights === 'publisher-permitted' &&
          checked.support === 'direct-low-stakes' &&
          inWindow(verified) &&
          fact
        ) {
          candidates.push({
            kind: 'provider-excerpt',
            publisher,
            url: url.href,
            publishedAt: new Date(verified).toISOString(),
            fact
          });
          if (disclosure(key)) seenDisclosures.add(key);
        } else {
          candidates.push({
            kind: 'discovery-only',
            publisher,
            url: url.href,
            ...(Number.isFinite(estimate)
              ? { estimatedPublishedOrUpdatedAt: new Date(estimate).toISOString() }
              : {})
          });
        }
        seenUrls.add(original);
      }
      return { status: 'complete', candidates };
    } catch {
      // Includes rate limits, provider failure and outcome-unknown. Never retry.
      return no('unavailable');
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  };
}
