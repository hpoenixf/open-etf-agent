import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runResearchRecoveryCli } from './research-project/recovery-cli.mts';
export { RECOVERY_HELP, runResearchRecoveryCli } from './research-project/recovery-cli.mts';

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await runResearchRecoveryCli(process.argv.slice(2));
