// Optional node:test reporter. Emits per-file elapsed time at serial concurrency for shard rebalancing.
import { relative } from 'node:path';

export default async function* timing(source) {
  for await (const { type, data } of source) {
    if (type !== 'test:summary' || !data.file) continue;
    const path = relative(process.cwd(), data.file);
    yield JSON.stringify({ path, milliseconds: Math.max(1, Math.round(data.duration_ms)) }) + '\n';
  }
}
