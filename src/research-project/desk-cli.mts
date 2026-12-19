// Only explicit local paths are opened. No path, grant or executable is taken from a report.
import { readFileSync } from 'node:fs';
import { previewBatch } from './batch-plan.mts';
import { compareReports, renderComparison } from './report-change.mts';
import { sourceChoice } from './source-choice.mts';
const [command, ...args] = process.argv.slice(2);
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
try {
  if (command === 'compare' && (args.length === 1 || args.length === 2)) {
    const reports = args.map(read);
    const selected = new Map(reports.map((r) => [r.version, r]));
    const result = compareReports({
      previous: reports.length === 1 ? null : reports[0].version,
      current: reports.at(-1).version,
      authorize: (key) => selected.has(key),
      read: (key) => selected.get(key)
    });
    if (result.status === 'unavailable' || selected.size !== reports.length) throw Error();
    console.log(renderComparison(result));
  } else if (command === 'preview' && args.length === 1) {
    console.log(JSON.stringify(previewBatch(read(args[0])), null, 2));
  } else if (command === 'sources' && args.length === 3) {
    const [file, primary, backup] = args;
    const permit = (role: string) => (role === 'primary' ? primary : backup);
    console.log(
      JSON.stringify(
        sourceChoice(read(file), (role) => (permit(role) === '-' ? null : permit(role))),
        null,
        2
      )
    );
  } else throw Error();
} catch {
  console.error(
    'Check input and access: compare [previous.json] current.json | preview plan.json | sources receipt.json PRIMARY BACKUP (use - for denied)'
  );
  process.exitCode = 1;
}
