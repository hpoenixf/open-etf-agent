import { main } from './command.mts';
export { runAgentCli } from './command.mts';
if (import.meta.main) await main(process.argv.slice(2));
