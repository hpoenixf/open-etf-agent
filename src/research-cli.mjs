import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runResearchCli } from './research-project/cli.mts';

export {
  runResearchCli,
  parseResearchArguments,
  RESEARCH_HELP,
  researchError
} from './research-project/cli.mts';

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await runResearchCli(process.argv.slice(2));
