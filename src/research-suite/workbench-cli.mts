import { resolve } from 'node:path';
import { listResearchResults, readResearchResult, organizeResearchResult } from './workbench.mts';
import { errorCode } from './boundary.mts';
const usage =
  'npm run research:workbench -- list|read|organize --project DIR [--query TEXT --searchIn title|body|all --from YYYY-MM-DD --to YYYY-MM-DD --status completed --tag TAG --archived active|archived|all --limit 20 --cursor TOKEN] [--run ID --revision N --patch JSON]';
export async function runResearchWorkbenchCli(argv: string[]): Promise<number> {
  if (!argv.length || (argv.length === 1 && ['--help', 'help'].includes(argv[0]))) {
    process.stdout.write(usage + '\n');
    return 0;
  }
  try {
    const [command, ...args] = argv;
    const o: Record<string, string> = Object.create(null);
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
    return 0;
  } catch (e) {
    process.stderr.write(
      (errorCode(e) ?? (e instanceof Error ? e.message : 'WORKBENCH_FAILED')) + '\n'
    );
    return 1;
  }
}
