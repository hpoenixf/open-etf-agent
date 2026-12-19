#!/usr/bin/env node
import { main } from '../../src/agent/command.mts';
import { runResearchCli } from '../../src/research-project/cli.mts';

import { observe, report } from './observation.mjs';
const [command, ...args] = process.argv.slice(2);
if (args.at(-1) === '--json' && ['data', 'doctor', 'read', 'export', 'demo'].includes(command))
  args.pop();
try {
  switch (command) {
    case 'data':
      if (args.length > 1) throw Error('Usage: fundlix data [FILE]');
      console.log(JSON.stringify(await observe(args[0])));
      break;
    case 'read':
      if (args.length !== 1) throw Error('Usage: fundlix read RUN_ID');
      console.log(JSON.stringify(await report(args[0])));
      break;
    case 'export':
      if (args.length !== 4)
        throw Error('Usage: fundlix export RUN_ID CASE_ID CASE_VERSION RUBRIC_VERSION');
      const [runId, caseId, caseVersion, rubricVersion] = args;
      const { answer } = await report(runId);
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
    case 'doctor':
      console.log(JSON.stringify({ node: process.version, data: hasData() }));
      break;
    case undefined:
    case '--help':
      console.log(
        'fundlix demo [--case <id> | --observe <directory>] | research <command> | doctor | data [FILE] | read RUN_ID | export RUN_ID CASE_ID CASE_VERSION RUBRIC_VERSION'
      );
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
