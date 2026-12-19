import { readFileSync } from 'node:fs';
import { diagnoseWatch } from './watch-diagnostics.mts';

// Scope is provided separately from the selected private export.
const [file, owner, watchId, ...extra] = process.argv.slice(2);
try {
  if (!file || !owner || !watchId || extra.length) throw Error();
  const input = JSON.parse(readFileSync(file, 'utf8'));
  console.log(JSON.stringify(diagnoseWatch({ ...input, owner, watchId }), null, 2));
} catch {
  console.error(
    'Unable to verify schedule. Usage: node src/schedule/watch-diagnose-cli.mts EXPORT.json OWNER WATCH_ID'
  );
  process.exitCode = 1;
}
