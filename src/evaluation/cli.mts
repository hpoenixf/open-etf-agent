import { open, constants } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { safeDirectory } from '../storage-files.mjs';
import { evaluateRuns } from './evaluate.mts';
let file: Awaited<ReturnType<typeof open>> | null = null;
try {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--input' || !args[1] || args[1].startsWith('--'))
    throw new Error('Input required');
  const path = resolve(args[1]);
  await safeDirectory(dirname(path));
  file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const stat = await file.stat();
  if (!stat.isFile() || stat.size > 2097152) throw new Error('Input bound');
  const bytes = Buffer.alloc(2097153);
  let at = 0;
  while (at < bytes.length) {
    const { bytesRead } = await file.read(bytes, at, bytes.length - at);
    if (!bytesRead) break;
    at += bytesRead;
  }
  if (at > 2097152) throw new Error('Input bound');
  const input: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, at))
  );
  await file.close();
  file = null;
  const cases =
    input !== null && typeof input === 'object' && 'cases' in input ? input.cases : undefined;
  const result = await evaluateRuns({ cases });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (result.cases.some((c) => c.status === 'failed')) process.exitCode = 1;
} catch {
  process.stderr.write('HTTP_EVALUATION_FAILED\n');
  process.exitCode = 1;
} finally {
  await file?.close();
}
