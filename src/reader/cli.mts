import { startReader, type ProtectedStore } from './server.mts';
import { openSession } from '../session/owner.mts';
import { DOCUMENT_REVOCATION_PROFILE } from '../artifacts/source.mts';
type SessionOwner = Awaited<ReturnType<typeof openSession>>;
// Only this checked Session opener can produce the protected v4 contract.
// These are the method and profile checks performed by the Reader before
// reading any artifact; no alternate or partial Session owner is accepted.
function isProtectedReaderOwner(owner: SessionOwner): owner is SessionOwner & ProtectedStore {
  return (
    owner.schemaVersion === 4 &&
    'protectedOutput' in owner &&
    typeof owner.protectedOutput === 'function' &&
    'readProtectedOutput' in owner &&
    typeof owner.readProtectedOutput === 'function' &&
    'listProtectedOutputs' in owner &&
    typeof owner.listProtectedOutputs === 'function'
  );
}
let reader: Awaited<ReturnType<typeof startReader>> | undefined, store: SessionOwner | undefined;
const controller = new AbortController();
const stop = () => controller.abort();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
try {
  const options: Record<string, string> = {};
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (
      !['--run', '--port', '--session', '--run-id', '--profile'].includes(flag) ||
      Object.hasOwn(options, flag) ||
      !args[i + 1] ||
      args[i + 1].startsWith('--')
    )
      throw new Error('Arguments');
    options[flag] = args[++i];
  }
  if (!options['--run']) throw new Error('Run required');
  const protectedMode = ['--session', '--run-id', '--profile'].some((k) =>
    Object.hasOwn(options, k)
  );
  if (
    protectedMode &&
    (!options['--session'] ||
      !options['--run-id'] ||
      options['--profile'] !== DOCUMENT_REVOCATION_PROFILE)
  )
    throw new Error('Protected profile required');
  const port = options['--port'] === undefined ? 0 : Number(options['--port']);
  if (protectedMode)
    store = await openSession({
      directory: options['--session'],
      profile: DOCUMENT_REVOCATION_PROFILE,
      readOnly: true
    });
  const directory = options['--run'];
  if (protectedMode) {
    if (!store || !isProtectedReaderOwner(store))
      throw new Error('Protected Reader context required');
    const protectedStore: ProtectedStore = store;
    reader = await startReader({
      directory,
      port,
      protectedContext: { store: protectedStore, runId: options['--run-id'] }
    });
  } else {
    reader = await startReader({ directory, port });
  }
  process.stdout.write(
    JSON.stringify({
      origin: reader.origin,
      readOnly: true,
      scope: 'loopback only',
      modelCalls: 0
    }) + '\n'
  );
  if (!controller.signal.aborted)
    await new Promise<void>((resolve) =>
      controller.signal.addEventListener('abort', () => resolve(), { once: true })
    );
} catch {
  process.stderr.write('READER_START_FAILED\n');
  process.exitCode = 1;
} finally {
  try {
    await reader?.close();
  } finally {
    store?.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
