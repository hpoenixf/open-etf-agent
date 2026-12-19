#!/usr/bin/env node
import { readBankOfCanadaUsdCad } from './boc-fx.mts';
import { readFileSync } from 'node:fs';
import { exact, parseInput } from './input.mts';
import { selectFundObservation } from './fund-observation.mts';
import { readHiThinkUnitNav } from './hithink-nav.mts';
import { createSecEdgarReader, SecEdgarError } from './sec-edgar-annual-revenue.mts';

const args = process.argv.slice(2);
try {
  if (args.length === 1 && args[0] === '--help')
    console.log(
      'Usage: fundlix-data [--input FILE|-] (local)\n       fundlix-data hithink-nav --live VERIFIED_THSCODE SHARE_CLASS DATE CURRENCY (requires authorized Key)\n       fundlix-data sec-edgar --issuer AAPL --period-end YYYY-MM-DD (SEC contact, no Key)\n       fundlix-data boc-usd-cad --on YYYY-MM-DD (public, no Key)'
    );
  else if (args.length === 3 && args[0] === 'boc-usd-cad' && args[1] === '--on') {
    const result = await readBankOfCanadaUsdCad(args[2]);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'available') process.exitCode = 1;
  } else if (
    args.length === 5 &&
    args[0] === 'sec-edgar' &&
    args[1] === '--issuer' &&
    args[3] === '--period-end'
  ) {
    const reader = createSecEdgarReader({ userAgent: process.env.FUNDLIX_SEC_USER_AGENT ?? '' });
    console.log(
      JSON.stringify(await reader.annualRevenue({ issuer: args[2], periodEnd: args[4] }), null, 2)
    );
  } else if (args.length === 6 && args[0] === 'hithink-nav' && args[1] === '--live') {
    const [thscode, shareClass, on, currency] = args.slice(2);
    const result = await readHiThinkUnitNav({
      fund: { market: 'CN-OTC', code: thscode.slice(0, 6), shareClass },
      thscode,
      on,
      currency,
      apiKey: process.env.HITHINK_FINANCE_API_KEY
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'available') process.exitCode = 1;
  } else {
    if (args.length !== 0 && (args.length !== 2 || args[0] !== '--input'))
      throw new Error('FUND_DATA_USAGE');
    const file =
      args[1] === '-'
        ? 0
        : (args[1] ?? new URL('../examples/fund-observations.v1.json', import.meta.url));
    const data = exact(parseInput(readFileSync(file)), ['schemaVersion', 'query', 'observations']);
    if (data.schemaVersion !== 'fundlix-fund-observation-fixture@1')
      throw new Error('FUND_DATA_INVALID_INPUT');
    console.log(JSON.stringify(selectFundObservation(data.query, data.observations), null, 2));
  }
} catch (error) {
  console.error(
    error instanceof SecEdgarError
      ? error.code
      : error instanceof Error && /^FUND_DATA_[A-Z_]+$/.test(error.message)
        ? error.message
        : 'FUND_DATA_INVALID_INPUT'
  );
  process.exitCode = 1;
}
