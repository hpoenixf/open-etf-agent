import { object, parseInput } from './input.mts';

export type FailureState =
  | 'missing'
  | 'forbidden'
  | 'rate-limited'
  | 'daily-limited'
  | 'unavailable'
  | 'invalid-response';

export type Transport = {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => Date;
};

async function boundedBody(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('FUND_DATA_NO_RESPONSE');
  const chunks: Uint8Array[] = [];
  let used = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      used += part.value.byteLength;
      if (used > 131072) throw new Error('FUND_DATA_RESPONSE_TOO_LARGE');
      chunks.push(part.value);
    }
    const all = new Uint8Array(used);
    let index = 0;
    for (const chunk of chunks) {
      all.set(chunk, index);
      index += chunk.byteLength;
    }
    return parseInput(all);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function classify(status: number, body: unknown): FailureState | undefined {
  const code = object(body) ? body.code : undefined;
  const message = object(body) ? body.message : undefined;
  if (status === 429 || code === 4001)
    return message === 'daily_limited' ? 'daily-limited' : 'rate-limited';
  if (status === 401 || status === 403 || code === 2001 || code === 2003 || code === 2004)
    return 'forbidden';
  if (status === 404 || code === 3001 || code === 3002) return 'missing';
  if (status >= 500 || code === 5001 || code === 5002 || code === 5003) return 'unavailable';
  if (status !== 200 || code !== 0) return 'invalid-response';
}

export async function readItems(
  url: URL,
  { apiKey, fetchImpl = fetch, signal }: Transport
): Promise<{ status: FailureState } | { status: 'ok'; items: unknown[] }> {
  const unavailable = (status: FailureState) => ({ status });
  if (url.origin !== 'https://fuyao.aicubes.cn') return unavailable('forbidden');
  if (
    !apiKey ||
    apiKey.trim() !== apiKey ||
    apiKey.length > 512 ||
    !/[!-~]/.test(apiKey) ||
    /[^!-~]/.test(apiKey)
  )
    return unavailable('forbidden');
  const deadline = AbortSignal.timeout(8000);
  const guard = signal ? AbortSignal.any([signal, deadline]) : deadline;
  if (guard.aborted) return unavailable('unavailable');
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { 'X-api-key': apiKey, Accept: 'application/json' },
      signal: guard,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit'
    });
  } catch {
    return unavailable('unavailable');
  }
  let body: unknown;
  try {
    body = await boundedBody(response);
  } catch {
    return unavailable(
      response.status === 200
        ? 'invalid-response'
        : (classify(response.status, null) ?? 'invalid-response')
    );
  }
  const state = classify(response.status, body);
  if (state) return unavailable(state);

  if (!object(body) || !object(body.data) || !Array.isArray(body.data.item))
    return unavailable('invalid-response');
  return { status: 'ok', items: body.data.item };
}
