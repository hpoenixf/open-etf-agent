import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runResearchTemplateCli } from './template-cli.mts';

export { runResearchTemplateCli };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await runResearchTemplateCli(process.argv.slice(2));
