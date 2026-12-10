import { resolve } from 'node:path';
import { listResearchResults, readResearchResult, organizeResearchResult } from './workbench.mjs';
const usage =
  'npm run research:workbench -- list|read|organize --project DIR [--query TEXT --searchIn title|body|all --from YYYY-MM-DD --to YYYY-MM-DD --status completed --tag TAG --archived active|archived|all --limit 20 --cursor TOKEN] [--run ID --revision N --patch JSON]';
if (
  process.argv.length === 2 ||
  (process.argv.length === 3 && ['--help', 'help'].includes(process.argv[2]))
)
  process.stdout.write(usage + '\n');
else
  try {
    const [command, ...args] = process.argv.slice(2),
      o = {};
    if (args.length % 2) throw Error(usage);
    for (let i = 0; i < args.length; i += 2) {
      if (!args[i].startsWith('--') || Object.hasOwn(o, args[i].slice(2))) throw Error(usage);
      o[args[i].slice(2)] = args[i + 1];
    }
    if (!o.project) throw Error(usage);
    const projectDir = resolve(o.project);
    let result;
    if (command === 'list') {
      const { project, limit, cursor, ...filters } = o;
      result = await listResearchResults({
        projectDir,
        limit: limit === undefined ? 20 : Number(limit),
        cursor,
        filters
      });
    } else if (command === 'read') result = await readResearchResult({ projectDir, runId: o.run });
    else if (command === 'organize')
      result = await organizeResearchResult({
        projectDir,
        runId: o.run,
        expectedRevision: Number(o.revision),
        patch: JSON.parse(o.patch)
      });
    else throw Error(usage);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (e) {
    process.stderr.write((e.code ?? e.message) + '\n');
    process.exitCode = 1;
  }
