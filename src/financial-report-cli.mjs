#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { runFinancialReportEntrypoint } from './finance/report/financial-report-cli.mts';

export { runFinancialReportCli } from './finance/report/financial-report-cli.mts';

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await runFinancialReportEntrypoint();
