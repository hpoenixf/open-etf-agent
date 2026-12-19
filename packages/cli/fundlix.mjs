#!/usr/bin/env node
import { version } from './version.mjs';
import { main } from '../../src/agent/command.mts';
import { runResearchCli } from '../../src/research-project/cli.mts';

import { research, original } from './research.mjs';
import { observe, report } from './observation.mjs';
const [command, ...args] = process.argv.slice(2);
if (command !== 'research' && args.at(-1) === '--json') args.pop();
try {
  switch (command) {
    case 'init':
    case 'ask':
    case 'runs':
    case 'report':
      process.exitCode = await research(command, args);
      break;
    case 'data':
      if (args.length > 1) throw Error('Usage: fundlix data [FILE]');
      console.log(JSON.stringify(await observe(args[0])));
      break;
    case 'read':
      if (args.length !== 1) throw Error('Usage: fundlix read RUN_ID');
      console.log(JSON.stringify(await report(args[0])));
      break;
    case 'export':
      if (args.length !== 4 && !(args.length === 6 && args[4] === '--project' && args[5]))
        throw Error(
          'Usage: fundlix export RUN_ID CASE_ID CASE_VERSION RUBRIC_VERSION [--project DIR]'
        );
      const [runId, caseId, caseVersion, rubricVersion] = args;
      const answer =
        args.length === 6 ? await original(args[5], runId) : (await report(runId)).answer;
      console.log(
        JSON.stringify({
          schema: 'fundlix-eval-answers@1',
          answers: [{ caseId, caseVersion, rubricVersion, status: 'completed', answer }]
        })
      );
      break;
    case 'demo':
      await main(args.length ? args : ['--case', 'document-compare']);
      break;
    case 'research':
      process.exitCode = await runResearchCli(args);
      break;
    case '-v':
    case '--version':
      console.log(version);
      break;
    case 'doctor':
      if (args.length) throw Error('Usage: fundlix doctor [--json]');
      console.log(JSON.stringify({ version, node: process.version, data: hasData() }));
      break;
    case undefined:
    case '--help':
      console.log(`Fundlix CLI ${version}
  demo [--case ID | --observe DIR]     Run an offline example
  doctor                               Check Node and Data availability
  data [FILE] | read ID                Save or read a local observation
  init --project DIR [--config FILE]   Create a research project
  ask --project DIR --run ID --question FILE|- --approve-provider --approve-data --approve-cost
  runs --project DIR                   List local research Run IDs
  report --project DIR --run ID        Read a saved research result
  export ID CASE_ID CASE_VERSION RUBRIC_VERSION [--project DIR]
  research --help                      Advanced commands and Eval batch handoff

Ask can incur charges. Use ETF_OPENAI_API_KEY for the default project.
Use --key-stdin only with a question file. Research results are JSON by default.`);
      break;
    default:
      console.error('Unknown command. Run fundlix --help.');
      process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

function hasData() {
  try {
    import.meta.resolve('@fundlix/data');
    return true;
  } catch {
    return false;
  }
}
