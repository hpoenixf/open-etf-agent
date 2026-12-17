import {
  boundedTransientBackupExcerpt,
  DAILY_BACKUP_MAX_HITS,
  publicBackupPlan,
  publicBackupTopic,
  zonedBackupInstant,
  type BackupSearchHit,
  type DailyBackupSearch
} from './backup-discovery.mts';

const endpoint = 'https://api.tavily.com/search';
const maxResponseBytes = 64 * 1024;
const dayMs = 86400000;
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function estimate(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 40) return undefined;
  let t = zonedBackupInstant(value);
  if (
    !Number.isFinite(t) &&
    /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)
  ) {
    t = Date.parse(value);
    if (!Number.isFinite(t) || new Date(t).toUTCString() !== value) return undefined;
  }
  return Number.isFinite(t) && zonedBackupInstant(new Date(t).toISOString()) === t
    ? new Date(t).toISOString()
    : undefined;
}

const invalid = () => new Error('DAILY_BACKUP_RESPONSE_INVALID');

async function readBoundedJson(r: Response, signal: AbortSignal): Promise<unknown> {
  const media = r.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const bytes = Number(r.headers.get('content-length'));
  if (media !== 'application/json' || bytes > maxResponseBytes || !r.body) {
    void r.body?.cancel().catch(() => {});
    throw invalid();
  }
  const reader = r.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const abort = () => void reader.cancel().catch(() => {});
  let size = 0;
  let raw = '';
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        raw += decoder.decode();
        return JSON.parse(raw) as unknown;
      }
      size += value.byteLength;
      if (size > maxResponseBytes) throw invalid();
      raw += decoder.decode(value, { stream: true });
    }
  } catch {
    throw invalid();
  } finally {
    signal.removeEventListener('abort', abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Supply only the host's existing key after its permissions have been reviewed.
// This adapter is used by createDailyBackupDiscovery; it is not a public tool.
export function createTavilyBackupSearch(
  options: Readonly<{ existingKey?: string; fetchImpl?: typeof fetch }> = {}
): DailyBackupSearch | undefined {
  const key = options.existingKey;
  if (!key || !/^[a-zA-Z0-9._-]{8,256}$/.test(key)) return undefined;
  const transport = options.fetchImpl ?? fetch;
  return async ({ topic, start, end, excludedPublishers, reviewExcerpt, signal }) => {
    if (
      !publicBackupTopic(topic) ||
      !Number.isFinite(zonedBackupInstant(start)) ||
      !Number.isFinite(zonedBackupInstant(end))
    )
      throw new Error('DAILY_BACKUP_INPUT_INVALID');
    signal.throwIfAborted();
    const { query, domains } = publicBackupPlan(topic, excludedPublishers);
    if (!domains.length) return [];
    const response = await transport(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({
        query,
        include_domains: domains,
        include_domains_mode: 'restrict',
        topic: 'news',
        search_depth: 'basic',
        auto_parameters: false,
        max_results: DAILY_BACKUP_MAX_HITS,
        chunks_per_source: 1,
        // Tavily's end_date is a day boundary, not proof of publication.
        // Include the cutoff's UTC day for lookup only; the exact window admits evidence.
        start_date: new Date(start).toISOString().slice(0, 10),
        end_date: new Date(Date.parse(end) + dayMs).toISOString().slice(0, 10),
        include_published_date: true,
        include_answer: false,
        include_raw_content: false,
        include_images: false
      }),
      signal,
      redirect: 'error',
      credentials: 'omit'
    }).catch(() => {
      throw new Error('DAILY_BACKUP_REQUEST_FAILED');
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error('DAILY_BACKUP_REQUEST_FAILED');
    }
    const body = await readBoundedJson(response, signal);
    if (!record(body) || !Array.isArray(body.results)) throw invalid();
    return body.results
      .slice(0, DAILY_BACKUP_MAX_HITS)
      .flatMap((value: unknown): BackupSearchHit[] => {
        if (!record(value) || typeof value.url !== 'string' || value.url.length > 2048) return [];
        const date = estimate(value.published_date);
        const excerpt =
          reviewExcerpt === true ? boundedTransientBackupExcerpt(value.content) : undefined;
        return [
          {
            url: value.url,
            ...(date ? { estimatedPublishedOrUpdatedAt: date } : {}),
            ...(excerpt ? { transientExcerpt: excerpt } : {})
          }
        ];
      });
  };
}
