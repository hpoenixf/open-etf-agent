import { readFileSync } from 'node:fs';
import {
  retirementReviewPreview,
  confirmRetirementReview,
  readRetirementReview,
  parseRetirementReviewJson
} from './retirement-review.mts';

const help = `Synthetic retirement scenario only; no model, account, or automatic save.
node src/finance/planning/retirement-review-cli.mts preview baseline|pause-first-year
node src/finance/planning/retirement-review-cli.mts confirm FILE|- --approve PREVIEW_SHA256
node src/finance/planning/retirement-review-cli.mts read FILE|- --sha256 RECEIPT_SHA256`;
const [action, input, flag, digest] = process.argv.slice(2);
const argCount = process.argv.length - 2;
const json = (file: string) =>
  parseRetirementReviewJson(readFileSync(file === '-' ? 0 : file, 'utf8'));
try {
  let out;
  if (action === '--help' && argCount === 1) console.log(help);
  else if (
    action === 'preview' &&
    argCount === 2 &&
    (input === 'baseline' || input === 'pause-first-year')
  )
    out = retirementReviewPreview(input);
  else if (action === 'confirm' && argCount === 4 && input && flag === '--approve')
    out = await confirmRetirementReview(json(input), digest);
  else if (action === 'read' && argCount === 4 && input && flag === '--sha256')
    out = readRetirementReview(json(input), digest);
  else throw new Error('PLAN_REVIEW_USAGE');
  if (out) console.log(JSON.stringify(out, null, 2));
} catch (error) {
  console.error(
    error instanceof Error && /^PLAN_REVIEW_[A-Z_]+$/.test(error.message)
      ? error.message
      : 'PLAN_REVIEW_INVALID_INPUT'
  );
  process.exitCode = 1;
}
