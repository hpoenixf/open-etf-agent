import {readFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {parseArgs} from 'node:util';
import {readPrivatePortfolioJson} from './owner-portfolio-snapshot.mjs';
import {analyzePortfolioScenarios} from './portfolio-scenarios.mjs';
import {exportPortfolioScenarios} from './portfolio-scenario-export.mjs';

const usage = 'Usage: node src/portfolio-scenario-cli.mjs --example [--out /absolute/new-report-directory]\n' +
  '       node src/portfolio-scenario-cli.mjs --statement /private/statement.json --composition /private/compositions.json --factors /private/risk-factors.json --scenarios /private/scenarios.json [--out /absolute/new-report-directory]\n' +
  'Private inputs must be ordinary owner-only files (0600). Without --out, writes the report JSON to stdout. No source or ledger writes.\n';

try {
  const {values, tokens} = parseArgs({options: {
    example: {type: 'boolean'}, help: {type: 'boolean'}, out: {type: 'string'},
    statement: {type: 'string'}, composition: {type: 'string'}, factors: {type: 'string'}, scenarios: {type: 'string'},
  }, tokens: true});
  if (new Set(tokens.map(token => token.name)).size !== tokens.length) throw new Error('INVALID_ARGUMENTS');
  if (values.help) {
    if (tokens.length !== 1) throw new Error('INVALID_ARGUMENTS');
    process.stdout.write(usage);
  } else {
    const sourceKeys = ['statement', 'composition', 'factors', 'scenarios'];
    if (values.out !== undefined && !isAbsolute(values.out) ||
      values.example && sourceKeys.some(key => values[key] !== undefined) ||
      !values.example && !sourceKeys.every(key => typeof values[key] === 'string' && isAbsolute(values[key]))) throw new Error('INVALID_ARGUMENTS');
    let input;
    if (values.example) input = JSON.parse(await readFile(new URL('../fixtures/portfolio-scenarios.json', import.meta.url), 'utf8'));
    else {
      const [statement, compositions, riskFactors, scenarios] = await Promise.all(sourceKeys.map(key => readPrivatePortfolioJson(values[key])));
      input = {statement, compositions, riskFactors, scenarios};
    }
    const report = analyzePortfolioScenarios(input);
    const result = values.out ? {status: 'exported', ...(await exportPortfolioScenarios({directory: values.out, report})),
      scenarios: report.comparisons.map(({id, status, knownImpactCents, portfolioImpactCents, coverage}) => ({id, status, knownImpactCents, portfolioImpactCents, coverage}))} : report;
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  }
} catch (error) {
  const codes = ['INVALID_ARGUMENTS', 'INVALID_PORTFOLIO_SCENARIOS', 'INVALID_PORTFOLIO_FACTORS', 'INVALID_STATEMENT',
    'INVALID_STATEMENT_ROW', 'STATEMENT_TOTAL_MISMATCH', 'INVALID_PORTFOLIO_COMPOSITION', 'UNSAFE_PRIVATE_FILE', 'EEXIST'];
  const code = codes.includes(error.code ?? error.message) ? error.code ?? error.message : 'PORTFOLIO_SCENARIO_FAILED';
  process.stderr.write(code + '\n' + usage);
  process.exitCode = code === 'INVALID_ARGUMENTS' ? 2 : 1;
}
