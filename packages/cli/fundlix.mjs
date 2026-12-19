#!/usr/bin/env node
import { main } from '../../src/agent/command.mts';
import { runResearchCli } from '../../src/research-project/cli.mts';

const [command, ...args] = process.argv.slice(2);
switch (command) {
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
    console.log('fundlix demo [--case <id> | --observe <directory>] | research <command> | doctor');
    break;
  default:
    console.error('Unknown command. Run fundlix --help.');
    process.exitCode = 2;
}

function hasData() {
  try {
    import.meta.resolve('@fundlix/data');
    return true;
  } catch {
    return false;
  }
}
