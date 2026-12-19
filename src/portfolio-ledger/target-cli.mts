import { readPrivatePortfolioJson } from './statement.mts';
import { checkTargets } from './target-check.mts';
import { isAbsolute } from 'node:path';
try {
  const [file, ...extra] = process.argv.slice(2);
  if (!isAbsolute(file) || extra.length) throw Error();
  console.log(JSON.stringify(await checkTargets(await readPrivatePortfolioJson(file)), null, 2));
} catch {
  console.error('Expected a private absolute JSON path with snapshot, rules and targets.');
  process.exitCode = 1;
}
