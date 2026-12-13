import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type {
  EmbeddingBackend,
  TokenizeRequest,
  EncodeRequest,
  TokenResponse,
  EncodeResponse
} from './embedding-protocol.mts';
import { isAbsolute } from 'node:path';
export type ModelIdentity = Readonly<{ model: string; manifestSha256: string }>;
interface LocalProcessOptions {
  command: string;
  args?: readonly string[];
  identity: ModelIdentity;
  maxTokens: number;
  timeoutMs?: number;
  maxInputBytes?: number;
  maxOutputBytes?: number;
}
type Operation = 'tokenize' | 'document' | 'query';
type Result = TokenResponse | EncodeResponse;
interface PendingRequest {
  id: number;
  operation: Operation;
  signal?: AbortSignal;
  timer: ReturnType<typeof setTimeout>;
  abort: () => void;
  resolve: (result: Result) => void;
  reject: (reason: unknown) => void;
}
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (v: unknown, expected: string): v is Record<string, unknown> =>
  object(v) && Object.keys(v).sort().join(',') === expected;
const error = (code: string) => Object.assign(new Error(code), { code });
function validResult(value: unknown, operation: Operation): value is Result {
  return (
    object(value) &&
    (operation === 'tokenize'
      ? keys(value, 'tokenIds,truncated') && Array.isArray(value.tokenIds)
      : keys(value, 'tokenIdsSha256,truncated,vector') &&
        Array.isArray(value.vector) &&
        typeof value.tokenIdsSha256 === 'string') &&
    value.truncated === false
  );
}
/** Trusted local executable only. One lazy child, sequential requests, no retries.
 * close/abort kills this child, not arbitrary descendants or remote processes.
 */
export function createLocalEmbeddingBackend(options: LocalProcessOptions) {
  if (!options) throw error('EMBEDDING_PROCESS_CONFIG');
  const {
    command,
    args = [],
    identity,
    maxTokens,
    timeoutMs = 30000,
    maxInputBytes = 2097152,
    maxOutputBytes = 2097152
  } = options;
  if (
    typeof command !== 'string' ||
    !isAbsolute(command) ||
    !Array.isArray(args) ||
    Array.from(args).some((a) => typeof a !== 'string') ||
    !identity ||
    typeof identity.model !== 'string' ||
    !identity.model ||
    !/^[a-f0-9]{64}$/.test(identity.manifestSha256) ||
    ![maxTokens, timeoutMs, maxInputBytes, maxOutputBytes].every(Number.isSafeInteger) ||
    maxTokens < 1 ||
    maxTokens > 1048576 ||
    timeoutMs < 1 ||
    timeoutMs > 120000 ||
    maxInputBytes < 128 ||
    maxInputBytes > 4194304 ||
    maxOutputBytes < 128 ||
    maxOutputBytes > 4194304
  )
    throw error('EMBEDDING_PROCESS_CONFIG');
  const fixed = Object.freeze({ model: identity.model, manifestSha256: identity.manifestSha256 }),
    argv = [...args];
  let child: ChildProcessWithoutNullStreams | undefined,
    closed = false,
    pending: PendingRequest | null = null,
    ordinal = 0,
    buffer = Buffer.alloc(0),
    stderrBytes = 0;
  const stop = (reason = error('EMBEDDING_PROCESS_CLOSED')) => {
    closed = true;
    child?.kill('SIGKILL');
    if (pending) {
      const p = pending;
      pending = null;
      clearTimeout(p.timer);
      p.signal?.removeEventListener('abort', p.abort);
      p.reject(reason);
    }
  };
  function start() {
    // Deliberately do not forward credential-bearing parent environment variables.
    child = spawn(command, argv, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: '/usr/bin:/bin',
        PYTHONNOUSERSITE: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1',
        TOKENIZERS_PARALLELISM: 'false'
      }
    });
    child.on('error', () => stop(error('EMBEDDING_PROCESS_START')));
    child.on('exit', () => stop(error('EMBEDDING_PROCESS_EXIT')));
    child.stdin.on('error', () => stop(error('EMBEDDING_PROCESS_WRITE')));
    child.stderr.on('data', (c: Buffer) => {
      stderrBytes += c.length;
      if (stderrBytes > maxOutputBytes) stop(error('EMBEDDING_PROCESS_OUTPUT_LIMIT'));
    });
    child.stdout.on('data', (c: Buffer) => {
      if (closed) return;
      if (!pending || buffer.length + c.length > maxOutputBytes) {
        stop(error('EMBEDDING_PROCESS_OUTPUT_LIMIT'));
        return;
      }
      buffer = Buffer.concat([buffer, c]);
      const newline = buffer.indexOf(10);
      if (newline < 0) return;
      // Exactly one response frame; unsolicited/trailing bytes fail closed.
      if (newline !== buffer.length - 1) {
        stop(error('EMBEDDING_PROCESS_PROTOCOL'));
        return;
      }
      let response: unknown;
      try {
        response = JSON.parse(buffer.subarray(0, newline).toString('utf8'));
      } catch {
        stop(error('EMBEDDING_PROCESS_PROTOCOL'));
        return;
      }
      if (
        !keys(response, 'id,manifestSha256,result') ||
        !validResult(response.result, pending.operation) ||
        response.id !== pending.id ||
        response.manifestSha256 !== fixed.manifestSha256
      ) {
        stop(error('EMBEDDING_PROCESS_PROTOCOL'));
        return;
      }
      const p = pending;
      pending = null;
      buffer = Buffer.alloc(0);
      clearTimeout(p.timer);
      p.signal?.removeEventListener('abort', p.abort);
      p.resolve(response.result);
    });
    return child;
  }
  function request(operation: 'tokenize', input: TokenizeRequest): Promise<TokenResponse>;
  function request(operation: 'document' | 'query', input: EncodeRequest): Promise<EncodeResponse>;
  async function request(
    operation: Operation,
    input: TokenizeRequest | EncodeRequest
  ): Promise<Result> {
    if (closed) throw error('EMBEDDING_PROCESS_CLOSED');
    const { signal, ...data } = input;
    signal?.throwIfAborted();
    if (pending) throw error('EMBEDDING_PROCESS_BUSY');
    const id = ++ordinal,
      wire = Buffer.from(
        JSON.stringify({ id, operation, manifestSha256: fixed.manifestSha256, input: data }) + '\n'
      );
    if (wire.length > maxInputBytes) throw error('EMBEDDING_PROCESS_INPUT_LIMIT');
    const worker = child ?? start();
    return new Promise<Result>((resolve, reject) => {
      const abort = () => stop(error('EMBEDDING_PROCESS_CANCELLED'));
      const timer = setTimeout(() => stop(error('EMBEDDING_PROCESS_TIMEOUT')), timeoutMs);
      pending = { id, operation, resolve, reject, signal, abort, timer };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) {
        abort();
        return;
      }
      worker.stdin.write(wire);
    });
  }
  return Object.freeze({
    identity: fixed,
    maxTokens,
    tokenize: (r) => request('tokenize', r),
    encodeDocument: (r) => request('document', r),
    encodeQuery: (r) => request('query', r),
    close: () => stop()
  } satisfies EmbeddingBackend & { identity: ModelIdentity; close(): void });
}
