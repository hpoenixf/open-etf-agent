// Cryptographic, provider-free release evidence intake. No publication or accounting authority.
// A release job must supply trusted expected identities + independent public keys from its control plane.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { evaluateReleaseQualification } from './release-qualification.mjs';

const repoId = '1434437757';
const nativeSchema = 'fundlix/native-release-evidence@1';
const evalSchema = 'fundlix/eval-release-assessment@1';
const policy = 'fundlix/eval-attested-real-ten-min-nine@1';
const SHA256 = /^[a-f0-9]{64}$/;
const GitSHA = /^[a-f0-9]{40}$/;
const safeId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const version = /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/;
const eligibleStatus = new Set(['success', 'failure', 'timeout', 'cancelled']);
const checks = [
  'repositoryId',
  'commit',
  'tree',
  'version',
  'profile',
  'planSha256',
  'executionIdentity',
  'evalRunId',
  'safetyReceiptSha256'
];
const status = (entry) => typeof entry === 'string' && safeId.test(entry);
const hex = (entry) => typeof entry === 'string' && SHA256.test(entry);
const git = (entry) => typeof entry === 'string' && GitSHA.test(entry);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const own = (value, keys) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
class Refusal extends Error {}
function need(condition, reason) {
  if (!condition) throw new Refusal(reason);
}

function publicKey(value) {
  need(
    typeof value === 'string' &&
      value.length <= 2048 &&
      value.startsWith('-----BEGIN PUBLIC KEY-----'),
    'TRUST_ANCHOR_REQUIRED'
  );
  let key;
  try {
    key = createPublicKey({ key: value, format: 'pem' });
  } catch {
    throw new Refusal('TRUST_ANCHOR_INVALID');
  }
  need(key.asymmetricKeyType === 'ed25519', 'TRUST_ANCHOR_INVALID');
  return key;
}

function decode(value, max) {
  need(
    typeof value === 'string' &&
      value.length > 0 &&
      value.length <= Math.ceil((max * 4) / 3) &&
      /^[A-Za-z0-9_-]+$/.test(value),
    'ENVELOPE_ENCODING_INVALID'
  );
  const bytes = Buffer.from(value, 'base64url');
  need(bytes.length <= max && bytes.toString('base64url') === value, 'ENVELOPE_ENCODING_INVALID');
  return bytes;
}

function authenticated(envelope, key, domain) {
  need(own(envelope, ['payload', 'signature']), 'ENVELOPE_INVALID');
  const bytes = decode(envelope.payload, 65536);
  const signature = decode(envelope.signature, 64);
  need(
    signature.length === 64 &&
      verify(null, Buffer.concat([Buffer.from(domain + '\0'), bytes]), key, signature),
    'SIGNATURE_REFUSED'
  );
  let text, record;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    record = JSON.parse(text);
  } catch {
    throw new Refusal('PAYLOAD_INVALID');
  }
  // This wire uses compact UTF-8 JSON from JSON.stringify; discard duplicate fields rather
  // than choosing a winning field across parsers. Sign and hash the original bytes.
  need(JSON.stringify(record) === text, 'PAYLOAD_NOT_EXACT_JSON');
  return { record, hash: sha(bytes) };
}

function checkExpected(expected) {
  need(
    own(expected, checks) &&
      expected.repositoryId === repoId &&
      git(expected.commit) &&
      git(expected.tree) &&
      typeof expected.version === 'string' &&
      version.test(expected.version) &&
      status(expected.profile) &&
      hex(expected.planSha256) &&
      hex(expected.executionIdentity) &&
      status(expected.evalRunId) &&
      hex(expected.safetyReceiptSha256),
    'FROZEN_EXPECTED_CONTEXT_REQUIRED'
  );
}

function checkIdentity(actual, expected) {
  need(
    own(actual, checks) && checks.every((key) => actual[key] === expected[key]),
    'FROZEN_IDENTITY_MISMATCH'
  );
}

function checkPlan(plan, expected) {
  need(
    own(plan, ['profile', 'cases']) &&
      plan.profile === expected.profile &&
      Array.isArray(plan.cases) &&
      plan.cases.length === 10 &&
      plan.cases.every(
        (item) =>
          own(item, ['id', 'questionSha256', 'rubricSha256']) &&
          status(item.id) &&
          hex(item.questionSha256) &&
          hex(item.rubricSha256)
      ) &&
      new Set(plan.cases.map((item) => item.id)).size === 10 &&
      sha(JSON.stringify(plan)) === expected.planSha256,
    'FROZEN_PLAN_MISMATCH'
  );
}

function verifiedRow(native, scored, planned, executionIdentity) {
  need(
    own(native, [
      'id',
      'questionSha256',
      'runId',
      'status',
      'physicalRequests',
      'accounting',
      'nativeReceiptSha256',
      'onTime',
      'readback'
    ]) &&
      native.id === planned.id &&
      native.questionSha256 === planned.questionSha256 &&
      status(native.runId) &&
      hex(native.nativeReceiptSha256) &&
      typeof native.onTime === 'boolean',
    'NATIVE_RECEIPT_MISMATCH'
  );
  need(
    own(scored, ['id', 'rubricSha256', 'verdict', 'scoreReceiptSha256']) &&
      scored.id === planned.id &&
      scored.rubricSha256 === planned.rubricSha256 &&
      ['pass', 'fail'].includes(scored.verdict) &&
      hex(scored.scoreReceiptSha256),
    'EVAL_SCORE_MISMATCH'
  );

  // Do not accept an unknown attempt, treat unknown billing as zero, or fabricate a no-send record.
  // The authority's signed accounting references are audit evidence only, never refunds/budget writes.
  need(
    eligibleStatus.has(native.status) &&
      Number.isSafeInteger(native.physicalRequests) &&
      native.physicalRequests >= 0,
    'OUTCOME_UNRESOLVED'
  );
  const count = native.physicalRequests;
  const accounting = native.accounting;
  need(
    own(accounting, ['state', 'ledgerReceiptSha256', 'usageReceiptSha256']) &&
      hex(accounting.ledgerReceiptSha256) &&
      (count > 0
        ? accounting.state === 'usage-settled' && hex(accounting.usageReceiptSha256)
        : accounting.state === 'no-send-attested' && accounting.usageReceiptSha256 === null),
    'ACCOUNTING_UNRESOLVED'
  );

  const readback = native.readback;
  const completed = native.status === 'success';
  if (completed) {
    need(
      count > 0 &&
        native.onTime &&
        own(readback, ['answerSha256', 'coldAnswerSha256', 'receiptSha256', 'physicalRequests']) &&
        hex(readback.answerSha256) &&
        readback.answerSha256 === readback.coldAnswerSha256 &&
        hex(readback.receiptSha256) &&
        readback.physicalRequests === 0,
      'ORIGINAL_READBACK_MISMATCH'
    );
  } else {
    need(readback === null && scored.verdict !== 'pass', 'FAILED_NATIVE_CASE_CANNOT_PASS');
  }

  const passed = completed && scored.verdict === 'pass';
  return {
    id: planned.id,
    executionIdentity,
    status: completed && !passed ? 'failure' : native.status,
    realProvider: true,
    physicalRequests: count,
    eligibleSuccess: passed,
    runtimeAccepted: completed,
    workflowCompleted: completed,
    deliveryReadback: completed,
    onTime: native.onTime,
    unknownEffects: false
  };
}

// The old verifier sees only our derived declarations, after both independent signatures have
// been verified. A JSON object passed in from Eval cannot supply that authority.
export function verifyEvalRelease(input) {
  try {
    need(own(input, ['expected', 'trust', 'nativeEnvelope', 'evalEnvelope']), 'INPUT_REQUIRED');
    const { expected, trust, nativeEnvelope, evalEnvelope } = input;
    checkExpected(expected);
    need(own(trust, ['nativePublicKey', 'evalPublicKey']), 'TRUST_ANCHOR_REQUIRED');
    const nativeKey = publicKey(trust.nativePublicKey),
      evalKey = publicKey(trust.evalPublicKey);
    const spki = (key) => key.export({ type: 'spki', format: 'der' });
    need(!spki(nativeKey).equals(spki(evalKey)), 'TRUST_ROLES_MUST_BE_DISTINCT');
    const n = authenticated(nativeEnvelope, nativeKey, nativeSchema);
    const e = authenticated(evalEnvelope, evalKey, evalSchema);
    const native = n.record,
      assessment = e.record;
    need(
      own(native, ['schema', 'identity', 'mode', 'receipts']) &&
        native.schema === nativeSchema &&
        native.mode === 'authorized-real-native',
      'NATIVE_PROVIDER_ATTESTATION_REQUIRED'
    );
    need(
      own(assessment, ['schema', 'identity', 'nativePayloadSha256', 'frozenPlan', 'scores']) &&
        assessment.schema === evalSchema &&
        assessment.nativePayloadSha256 === n.hash,
      'NATIVE_EVAL_BINDING_MISMATCH'
    );
    checkIdentity(native.identity, expected);
    checkIdentity(assessment.identity, expected);
    checkPlan(assessment.frozenPlan, expected);
    need(
      Array.isArray(native.receipts) &&
        native.receipts.length === 10 &&
        Array.isArray(assessment.scores) &&
        assessment.scores.length === 10,
      'COHORT_INCOMPLETE'
    );
    const all = assessment.frozenPlan.cases;
    const tasks = all.map((p, i) =>
      verifiedRow(native.receipts[i], assessment.scores[i], p, expected.executionIdentity)
    );
    for (const list of [
      native.receipts.map((r) => r.runId),
      native.receipts.map((r) => r.nativeReceiptSha256),
      native.receipts.map((r) => r.accounting.ledgerReceiptSha256),
      native.receipts.filter((r) => r.status === 'success').map((r) => r.readback.receiptSha256),
      assessment.scores.map((s) => s.scoreReceiptSha256)
    ])
      need(new Set(list).size === list.length, 'DUPLICATE_EXECUTION_OR_RECEIPT');
    const successes = tasks.filter((t) => t.eligibleSuccess).length;
    const result = evaluateReleaseQualification({
      executionIdentity: expected.executionIdentity,
      realProviderApplicability: 'supported-with-stated-scope',
      separateSafetyGatePassed: true, // Derived from the independently signed, expected safety binding.
      normalGate: {
        planned: 10,
        requiredSuccesses: 9,
        threshold: 0.9,
        taskIds: all.map((x) => x.id),
        attempted: 10,
        notRun: 0,
        tasks,
        successes,
        observedRate: successes / 10
      }
    });
    need(result.eligible, 'TEN_TASK_THRESHOLD_NOT_MET');
    return {
      policy,
      eligible: true,
      successes,
      planned: 10,
      commit: expected.commit,
      tree: expected.tree,
      version: expected.version,
      executionIdentity: expected.executionIdentity,
      planSha256: expected.planSha256,
      nativePayloadSha256: n.hash,
      evalPayloadSha256: e.hash
    };
  } catch (error) {
    return {
      policy,
      eligible: false,
      reason: error instanceof Refusal ? error.message : 'INVALID_EVIDENCE'
    };
  }
}
