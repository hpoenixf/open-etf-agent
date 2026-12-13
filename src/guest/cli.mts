import { startGuestSite } from './site.mts';

let site: Awaited<ReturnType<typeof startGuestSite>> | undefined;
try {
  const env = process.env;
  if (!/^\d+$/.test(env.ETF_GUEST_PORT ?? '')) throw new Error('GUEST_PORT_REQUIRED');
  site = await startGuestSite({
    origin: env.ETF_GUEST_ORIGIN,
    runtimeRoot: env.ETF_GUEST_RUNTIME_ROOT,
    phraseVerifier: env.ETF_GUEST_PHRASE_VERIFIER,
    provider: {
      provider: env.ETF_GUEST_PROVIDER,
      endpoint: env.ETF_GUEST_PROVIDER_ENDPOINT,
      model: env.ETF_GUEST_PROVIDER_MODEL
    },
    providerKey: env.ETF_GUEST_PROVIDER_KEY,
    port: Number(env.ETF_GUEST_PORT)
  });
  process.stdout.write(JSON.stringify({ status: 'guest-listening', port: site.port }) + '\n');
  await new Promise<void>((resolve) => {
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
  });
} catch (error) {
  const reported = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  const code =
    typeof reported === 'string' && /^GUEST_[A-Z_]+$/.test(reported)
      ? reported
      : 'GUEST_START_FAILED';
  process.stderr.write(code + '\n');
  process.exitCode = 1;
} finally {
  await site?.close();
}
