import { readFileSync } from 'node:fs';
import { judgments, verifySnapshot } from './judgments.mts';
import { executionReplay, revisionReplay } from './returns.mts';

const [mode, file, snapshot, ...extra] = process.argv.slice(2);
const runners = new Map<string, (input: unknown) => unknown>([
  ['judgments', judgments],
  ['revision', revisionReplay],
  ['execution', executionReplay]
]);
const run = runners.get(mode);
const read = (path: string) => JSON.parse(readFileSync(path === '-' ? 0 : path, 'utf8'));
if (!run || !file || extra.length || (snapshot && mode !== 'judgments')) {
  console.error(
    'Usage: node src/evaluation/replay-cli.mts judgments|revision|execution FILE.json [FROZEN.json for judgments]'
  );
  process.exitCode = 2;
} else {
  try {
    const input = read(file);
    console.log(
      JSON.stringify(snapshot ? verifySnapshot(read(snapshot), input) : run(input), null, 2)
    );
  } catch (error) {
    console.error(
      'Replay failed:',
      error instanceof SyntaxError ? 'Invalid JSON' : (error as Error).message
    );
    process.exitCode = 1;
  }
}
