import { taskCosts, compareTaskCosts } from './task-cost.mts';

// Read private, already joined receipts via stdin. No dispatch or raw input logging.
try {
  const [mode, ...rest] = process.argv.slice(2);
  if (rest.length || !['run', 'compare'].includes(mode) || process.stdin.isTTY) throw Error();
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024) throw Error();
    chunks.push(chunk);
  }
  const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  console.log(JSON.stringify(mode === 'run' ? taskCosts(input) : compareTaskCosts(input), null, 2));
} catch {
  console.error(
    'Invalid or inconsistent task cost input. Use run or compare with private JSON on stdin.'
  );
  process.exitCode = 1;
}
