import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { canonical, digest, fail, fields, hash, object, parsed } from '../../session/codec.mts';
import { syntheticRetirementExample } from './retirement-example.mts';

// A single built-in offline tool and sample. No caller-supplied code, tool, or permission.
const catalog = new URL(
  '../../../fixtures/wealth-life/retirement-review-pack.v1.json',
  import.meta.url
);
const calculator = new URL('./retirement-gap.mts', import.meta.url);
const maxJsonBytes = 32768;
const previewSchema = 'retirement-review-preview@1';
const receiptSchema = 'retirement-review-receipt@1';
const packId = 'retirement-synthetic';
const tool = 'retirement-gap';
const previewFields = [
  'schemaVersion',
  'packId',
  'scenario',
  'tool',
  'permissions',
  'rules',
  'question',
  'source',
  'input',
  'previewSha256'
];
type Rules = { version: string; implementationSha256: string; ruleSha256: string };
type Question = { revision: number; text: string; templateSha256: string };
type Scenario = 'baseline' | 'pause-first-year';
const scenario = (s: unknown): s is Scenario => s === 'baseline' || s === 'pause-first-year';
const encode = (x: unknown) => digest(canonical(x));
function checked(value: unknown, keys: string[], code: string) {
  fields(value, keys, [], code);
  if (!object(value)) return fail(code);
  return value;
}
function rulesFor(version: string, implementationSha256: string) {
  return {
    version,
    implementationSha256,
    ruleSha256: encode({ packId, tool, version, implementationSha256 })
  };
}
function questionFor(revision: number, text: string) {
  return { revision, text, templateSha256: encode({ revision, text }) };
}
function validVersion(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,8}$/.test(value);
}
function validRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 1000000;
}
function validText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() === value &&
    !!value &&
    Buffer.byteLength(value) <= 800
  );
}
function loadPack() {
  const code = 'PLAN_REVIEW_BAD_PACK';
  const p = checked(
    parsed(readFileSync(catalog, 'utf8'), maxJsonBytes),
    ['schemaVersion', 'id', 'enabled', 'tool', 'rules', 'question'],
    code
  );
  const r = checked(p.rules, ['version', 'implementationSha256'], code);
  const q = checked(p.question, ['revision', 'text'], code);
  if (
    p.schemaVersion !== 'fundlix-retirement-review-pack@1' ||
    p.id !== packId ||
    typeof p.enabled !== 'boolean' ||
    p.tool !== tool ||
    !validVersion(r.version) ||
    !hash(r.implementationSha256) ||
    !validRevision(q.revision) ||
    !validText(q.text)
  )
    return fail(code);
  const liveSha256 = createHash('sha256').update(readFileSync(calculator)).digest('hex');
  if (r.implementationSha256 !== liveSha256) return fail('PLAN_REVIEW_RULE_BYTES_CHANGED');
  return {
    enabled: p.enabled,
    rules: rulesFor(r.version, liveSha256),
    question: questionFor(q.revision, q.text)
  };
}
export function retirementReviewPreview(selected: Scenario) {
  const { enabled, rules, question } = loadPack();
  if (!enabled) return fail('PLAN_REVIEW_DISABLED');
  const { source, input } = syntheticRetirementExample(selected === 'pause-first-year');
  const body = {
    schemaVersion: previewSchema,
    packId,
    scenario: selected,
    tool,
    permissions: [],
    rules,
    question,
    source,
    input
  };
  return { ...body, previewSha256: encode(body) };
}
function checkPreview(raw: unknown) {
  const bad = 'PLAN_REVIEW_INVALID_PREVIEW';
  const p = checked(raw, previewFields, bad);
  const r = checked(p.rules, ['version', 'implementationSha256', 'ruleSha256'], bad);
  const q = checked(p.question, ['revision', 'text', 'templateSha256'], bad);
  const s = checked(p.source, ['kind', 'path', 'version', 'caseId', 'sha256'], bad);
  const i = checked(
    p.input,
    [
      'schemaVersion',
      'currency',
      'annualNetReturnBps',
      'annualInflationBps',
      'currentAge',
      'stopWorkAge',
      'planThroughAge',
      'availableRetirementPrincipal',
      'monthlySaving',
      'monthlySpending',
      'pension',
      ...(p.scenario === 'pause-first-year' ? ['savingPause'] : [])
    ],
    bad
  );
  checked(i.pension, ['kind', 'startsAtAge', 'monthlyAmount'], bad);
  if (p.scenario === 'pause-first-year')
    checked(i.savingPause, ['firstMonth', 'lastMonth', 'livingCostsFundedSeparately'], bad);
  const { previewSha256, ...body } = p;
  if (
    p.schemaVersion !== previewSchema ||
    p.packId !== packId ||
    !scenario(p.scenario) ||
    p.tool !== tool ||
    !Array.isArray(p.permissions) ||
    p.permissions.length !== 0 ||
    !validVersion(r.version) ||
    !hash(r.implementationSha256) ||
    r.ruleSha256 !== rulesFor(r.version, r.implementationSha256).ruleSha256 ||
    !validRevision(q.revision) ||
    !validText(q.text) ||
    q.templateSha256 !== questionFor(q.revision, q.text).templateSha256 ||
    s.kind !== 'synthetic' ||
    s.path !== 'fixtures/wealth-life/reference-cases.v1.json' ||
    s.version !== 'fundlix-wealth-life-reference@1' ||
    s.caseId !== 'pension-bridge' ||
    !hash(s.sha256) ||
    i.schemaVersion !== 'retirement-gap@1' ||
    i.currency !== 'CNY' ||
    !hash(previewSha256) ||
    encode(body) !== previewSha256
  )
    return fail(bad);
  return p as typeof p & {
    scenario: Scenario;
    rules: Rules;
    question: Question;
    previewSha256: string;
  };
}
export async function confirmRetirementReview(raw: unknown, reviewedSha256: unknown) {
  const supplied = checkPreview(raw);
  if (!hash(reviewedSha256) || reviewedSha256 !== supplied.previewSha256)
    return fail('PLAN_REVIEW_CONFIRMATION_REQUIRED');
  const current = retirementReviewPreview(supplied.scenario);
  if (current.previewSha256 !== reviewedSha256) return fail('PLAN_REVIEW_PREVIEW_STALE');
  // A fixed native built-in. The digest checks bracket loading and calculation.
  const { projectRetirementGap } = await import('./retirement-gap.mts');
  const result = projectRetirementGap(current.input);
  if (retirementReviewPreview(supplied.scenario).previewSha256 !== reviewedSha256)
    return fail('PLAN_REVIEW_PREVIEW_STALE');
  const body = {
    schemaVersion: receiptSchema,
    confirmation: 'explicit-local',
    preview: current,
    outcome: {
      schemaVersion: result.schemaVersion,
      unit: result.unit,
      currency: result.currency,
      gapCents: result.gapCents,
      projectedPrincipalCents: result.projectedPrincipalCents,
      requiredPrincipalCents: result.requiredPrincipalCents,
      pausedMonths: result.pausedMonths
    }
  };
  return { ...body, receiptSha256: encode(body) };
}
export function readRetirementReview(raw: unknown, expectedReceiptSha256: unknown) {
  const bad = 'PLAN_REVIEW_INVALID_RECEIPT';
  const r = checked(
    raw,
    ['schemaVersion', 'confirmation', 'preview', 'outcome', 'receiptSha256'],
    bad
  );
  const preview = checkPreview(r.preview);
  const outcome = checked(
    r.outcome,
    [
      'schemaVersion',
      'unit',
      'currency',
      'gapCents',
      'projectedPrincipalCents',
      'requiredPrincipalCents',
      'pausedMonths'
    ],
    bad
  );
  const { receiptSha256, ...body } = r;
  if (
    r.schemaVersion !== receiptSchema ||
    r.confirmation !== 'explicit-local' ||
    !hash(receiptSha256) ||
    receiptSha256 !== expectedReceiptSha256 ||
    encode(body) !== receiptSha256 ||
    outcome.schemaVersion !== 'retirement-gap-result@1' ||
    outcome.unit !== 'cents' ||
    outcome.currency !== 'CNY' ||
    !['gapCents', 'projectedPrincipalCents', 'requiredPrincipalCents'].every(
      (k) => typeof outcome[k] === 'string' && /^\d{1,24}$/.test(outcome[k])
    ) ||
    !Array.isArray(outcome.pausedMonths) ||
    outcome.pausedMonths.length > 120 ||
    !outcome.pausedMonths.every((x) => Number.isSafeInteger(x) && x > 0 && x <= 1500)
  )
    return fail(bad);
  let localRules: 'matches-record' | 'different-version' | 'unavailable' = 'unavailable';
  let newSelection: 'available' | 'disabled' | 'unavailable' = 'unavailable';
  try {
    const p = loadPack();
    localRules =
      p.rules.ruleSha256 === preview.rules.ruleSha256 ? 'matches-record' : 'different-version';
    newSelection = p.enabled ? 'available' : 'disabled';
  } catch {
    // Rendering a digest-pinned receipt never depends on the old calculator being installed.
  }
  return {
    mode: 'historical-snapshot',
    recalculated: false,
    localRules,
    newSelection,
    receipt: r
  };
}
export function parseRetirementReviewJson(text: string) {
  return parsed(text, maxJsonBytes);
}
