// Historical example entry point; preserve its explicit finance case for old links.
import { runAgentCli } from './agent/cli.mjs';

try {
  await runAgentCli(
    process.argv.slice(2),
    new Map([
      [
        'portfolio-rebalance',
        async (options) => {
          const { runPortfolioRebalance } = await import('./portfolio-rebalance-demo.mjs');
          return runPortfolioRebalance(options);
        }
      ]
    ])
  );
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 2;
}
