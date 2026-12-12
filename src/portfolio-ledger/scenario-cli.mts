import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import { readPrivatePortfolioJson } from '../owner-portfolio-snapshot.mjs';
import { analyzePortfolioScenarios } from './scenarios.mts';
import { exportPortfolioScenarios } from './scenario-export.mts';

import { readCsvStatement } from './scenario-statement-csv.mts';
const usage =
  'Usage: node src/portfolio-scenario-cli.mjs --example [--out /absolute/new-report-directory]\n' +
  '       node src/portfolio-scenario-cli.mjs (--statement /private/statement.json | --csv-stdin --as-of YYYY-MM-DD --total-cny AMOUNT) --composition /private/compositions.json --factors /private/risk-factors.json --scenarios /private/scenarios.json [--out /absolute/new-report-directory]\n' +
  'Private inputs must be ordinary owner-only files (0600). Without --out, writes the report JSON to stdout. No source or ledger writes.\n';

try {
  const { values, tokens } = parseArgs({
    options: {
      example: { type: 'boolean' },
      help: { type: 'boolean' },
      out: { type: 'string' },
      'csv-stdin': { type: 'boolean' },
      'as-of': { type: 'string' },
      'total-cny': { type: 'string' },
      statement: { type: 'string' },
      composition: { type: 'string' },
      factors: { type: 'string' },
      scenarios: { type: 'string' }
    },
    tokens: true
  });
  if (
    new Set(tokens.map((token) => (token.kind === 'option' ? token.name : ''))).size !==
    tokens.length
  )
    throw new Error('INVALID_ARGUMENTS');
  if (values.help) {
    if (tokens.length !== 1) throw new Error('INVALID_ARGUMENTS');
    process.stdout.write(usage);
  } else {
    const sourceKeys = ['composition', 'factors', 'scenarios'] as const;
    const invalid = (): never => {
      throw new Error('INVALID_ARGUMENTS');
    };
    const csv = values['csv-stdin'] === true;
    if (values.out !== undefined && !isAbsolute(values.out)) invalid();
    if (!csv && (values['as-of'] !== undefined || values['total-cny'] !== undefined)) invalid();
    if (values.example) {
      if (csv || values.statement !== undefined || sourceKeys.some((k) => values[k] !== undefined))
        invalid();
    } else {
      if (sourceKeys.some((k) => !values[k] || !isAbsolute(values[k]!))) invalid();
      if (csv) {
        if (values.statement !== undefined || !values['as-of'] || !values['total-cny']) invalid();
      } else if (!values.statement || !isAbsolute(values.statement)) invalid();
    }
    let input: unknown;
    if (values.example)
      input = JSON.parse(
        await readFile(new URL('../../fixtures/portfolio-scenarios.json', import.meta.url), 'utf8')
      );
    else {
      const [compositions, riskFactors, scenarios] = await Promise.all(
        sourceKeys.map((key) => readPrivatePortfolioJson(values[key] ?? invalid()))
      );
      const statement = values['csv-stdin']
        ? await readCsvStatement(process.stdin, values['as-of']!, values['total-cny']!)
        : await readPrivatePortfolioJson(values.statement ?? invalid());
      input = { statement, compositions, riskFactors, scenarios };
    }
    const report = analyzePortfolioScenarios(input);
    const result = values.out
      ? {
          status: 'exported',
          ...(await exportPortfolioScenarios({ directory: values.out, report })),
          scenarios: report.comparisons.map(
            ({ id, status, knownImpactCents, portfolioImpactCents, coverage }) => ({
              id,
              status,
              knownImpactCents,
              portfolioImpactCents,
              coverage
            })
          )
        }
      : report;
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  }
} catch (error) {
  const codes = [
    'INVALID_ARGUMENTS',
    'INVALID_STATEMENT_CSV',
    'UNSUPPORTED_PRIVATE_FILE',
    'INVALID_PORTFOLIO_INPUT',
    'INVALID_PORTFOLIO_SCENARIOS',
    'INVALID_PORTFOLIO_FACTORS',
    'INVALID_STATEMENT',
    'INVALID_STATEMENT_ROW',
    'STATEMENT_TOTAL_MISMATCH',
    'INVALID_PORTFOLIO_COMPOSITION',
    'UNSAFE_PRIVATE_FILE',
    'EEXIST'
  ];
  const candidate =
    error instanceof Error ? ('code' in error ? String(error.code) : error.message) : '';
  const code = codes.includes(candidate) ? candidate : 'PORTFOLIO_SCENARIO_FAILED';
  process.stderr.write(code + '\n' + usage);
  process.exitCode = code === 'INVALID_ARGUMENTS' ? 2 : 1;
}
