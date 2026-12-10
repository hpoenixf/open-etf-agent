import { runResearchWorkbenchCli } from './workbench-cli.mts';

process.exitCode = await runResearchWorkbenchCli(process.argv.slice(2));
