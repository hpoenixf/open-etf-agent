import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { verifyEvalRelease } from '../scripts/eval-release-gate.mjs';

const nativeSchema = 'fundlix/native-release-evidence@1';
const evalSchema = 'fundlix/eval-release-assessment@1';
const sha = (x) => createHash('sha256').update(x).digest('hex');
const gen = () => generateKeyPairSync('ed25519');
const native = gen(),
  evaluator = gen(),
  outsider = gen();
const pub = (pair) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const trust = { nativePublicKey: pub(native), evalPublicKey: pub(evaluator) };
const expectedCommit = '29915cc8f1eb7ace73220554c7d67e54d50318fb';
const expectedTree = 'ae56174a26f65c33c8377bc48fb515eed6ada445';
function envelope(raw, key, schema) {
  const bytes = Buffer.from(typeof raw === 'string' ? raw : JSON.stringify(raw));
  return {
    payload: bytes.toString('base64url'),
    signature: sign(
      null,
      Buffer.concat([Buffer.from(schema + '\0'), bytes]),
      key.privateKey
    ).toString('base64url')
  };
}
function make() {
  const cases = Array.from({ length: 10 }, (_, i) => ({
    id: 'sample-' + i,
    questionSha256: sha('prompt-' + i),
    rubricSha256: sha('rubric-' + i)
  }));
  const plan = { profile: 'workspace-ordinary.v1', cases };
  const expected = {
    repositoryId: '1434437757',
    commit: expectedCommit,
    tree: expectedTree,
    version: '1.4.0',
    profile: plan.profile,
    planSha256: sha(JSON.stringify(plan)),
    executionIdentity: sha('frozen-run'),
    evalRunId: 'eval-fixture-1',
    safetyReceiptSha256: sha('independent fixture review')
  };
  const nativeDoc = {
    schema: nativeSchema,
    identity: { ...expected },
    mode: 'authorized-real-native', // test signer stands in for authority
    receipts: cases.map((c, i) => ({
      id: c.id,
      questionSha256: c.questionSha256,
      runId: 'native-run-' + i,
      status: 'success',
      physicalRequests: 1,
      accounting: {
        state: 'usage-settled',
        ledgerReceiptSha256: sha('ledger-' + i),
        usageReceiptSha256: sha('usage-' + i)
      },
      nativeReceiptSha256: sha('native-' + i),
      onTime: true,
      readback: {
        answerSha256: sha('answer-' + i),
        coldAnswerSha256: sha('answer-' + i),
        receiptSha256: sha('cold-' + i),
        physicalRequests: 0
      }
    }))
  };
  const evalDoc = {
    schema: evalSchema,
    identity: { ...expected },
    nativePayloadSha256: '',
    frozenPlan: plan,
    scores: cases.map((c, i) => ({
      id: c.id,
      rubricSha256: c.rubricSha256,
      verdict: 'pass',
      scoreReceiptSha256: sha('score-' + i)
    }))
  };
  return { expected, nativeDoc, evalDoc };
}
function sealed({ expected, nativeDoc, evalDoc }, options = {}) {
  const body = options.nativeRaw ?? JSON.stringify(nativeDoc);
  return {
    expected,
    trust,
    nativeEnvelope: envelope(
      body,
      options.nativeKey ?? native,
      options.nativeDomain ?? nativeSchema
    ),
    evalEnvelope: envelope(
      { ...evalDoc, nativePayloadSha256: options.bind ?? sha(body) },
      options.evalKey ?? evaluator,
      evalSchema
    )
  };
}
const denied = (inputs, reason) =>
  assert.deepEqual(verifyEvalRelease(inputs), {
    policy: 'fundlix/eval-attested-real-ten-min-nine@1',
    eligible: false,
    reason
  });

test('separate synthetic test keys can exercise the positive ten- and nine-task branches', () => {
  const ctx = make();
  const all = verifyEvalRelease(sealed(ctx));
  assert.equal(all.eligible, true);
  assert.equal(all.successes, 10);
  assert.equal(all.commit, expectedCommit);
  assert.equal(all.tree, expectedTree);
  ctx.evalDoc.scores[0].verdict = 'fail';
  assert.equal(verifyEvalRelease(sealed(ctx)).successes, 9);
  ctx.evalDoc.scores[1].verdict = 'fail';
  denied(sealed(ctx), 'TEN_TASK_THRESHOLD_NOT_MET');
});

test('a plain success JSON or any missing, reused, or untrusted signing key cannot authorize', () => {
  const ctx = make();
  const inputs = sealed(ctx);
  denied(null, 'INPUT_REQUIRED');
  denied({ ...inputs, trust: undefined }, 'TRUST_ANCHOR_REQUIRED');
  denied(
    { ...inputs, trust: { ...trust, evalPublicKey: pub(native) } },
    'TRUST_ROLES_MUST_BE_DISTINCT'
  );
  denied(
    { ...inputs, nativeEnvelope: { eligible: true, separateSafetyGatePassed: true } },
    'ENVELOPE_INVALID'
  );
  denied(sealed(ctx, { nativeKey: evaluator }), 'SIGNATURE_REFUSED');
  denied(sealed(ctx, { evalKey: outsider }), 'SIGNATURE_REFUSED');
  denied(sealed(ctx, { nativeDomain: evalSchema }), 'SIGNATURE_REFUSED');
  denied(
    {
      ...inputs,
      nativeEnvelope: { ...inputs.nativeEnvelope, payload: inputs.nativeEnvelope.payload + '=' }
    },
    'ENVELOPE_ENCODING_INVALID'
  );
});

test('native bytes and selected SHA/tree/version/plan/safety MUST match trusted frozen inputs', () => {
  for (const [k, v] of Object.entries({
    commit: 'f'.repeat(40),
    tree: 'd'.repeat(40),
    version: '1.4.1',
    planSha256: sha('other-plan'),
    executionIdentity: sha('other-execution'),
    safetyReceiptSha256: sha('other-safety')
  })) {
    const ctx = make(),
      inputs = sealed(ctx);
    denied({ ...inputs, expected: { ...ctx.expected, [k]: v } }, 'FROZEN_IDENTITY_MISMATCH');
  }
  const ctx = make();
  denied(sealed(ctx, { bind: sha('wrong evidence') }), 'NATIVE_EVAL_BINDING_MISMATCH');
  ctx.evalDoc.frozenPlan.cases[0].rubricSha256 = sha('retrospective-rubric');
  denied(sealed(ctx), 'FROZEN_PLAN_MISMATCH');
});

test('even a properly signed declaration of mock, unknown, or incomplete outcomes cannot qualify', () => {
  const mock = make();
  mock.nativeDoc.mode = 'fixture';
  denied(sealed(mock), 'NATIVE_PROVIDER_ATTESTATION_REQUIRED');
  const incomplete = make();
  incomplete.nativeDoc.receipts.pop();
  denied(sealed(incomplete), 'COHORT_INCOMPLETE');
  const unknown = make();
  unknown.nativeDoc.receipts[9].status = 'unknown';
  denied(sealed(unknown), 'OUTCOME_UNRESOLVED');
  const billing = make();
  billing.nativeDoc.receipts[9].accounting.state = 'unknown';
  denied(sealed(billing), 'ACCOUNTING_UNRESOLVED');
});

test('one accounted failure remains a failure and Eval cannot grade it into a success', () => {
  const ctx = make();
  const last = ctx.nativeDoc.receipts[9];
  Object.assign(last, {
    status: 'failure',
    physicalRequests: 0,
    readback: null,
    accounting: { ...last.accounting, state: 'no-send-attested', usageReceiptSha256: null }
  });
  denied(sealed(ctx), 'FAILED_NATIVE_CASE_CANNOT_PASS');
  ctx.evalDoc.scores[9].verdict = 'fail';
  assert.equal(verifyEvalRelease(sealed(ctx)).successes, 9);
});

test('changed cold answer, generation on cold read, duplicate receipts, and lost budget proof refuse', () => {
  const changed = make();
  changed.nativeDoc.receipts[0].readback.coldAnswerSha256 = sha('edited answer');
  denied(sealed(changed), 'ORIGINAL_READBACK_MISMATCH');
  const cold = make();
  cold.nativeDoc.receipts[0].readback.physicalRequests = 1;
  denied(sealed(cold), 'ORIGINAL_READBACK_MISMATCH');
  const duplicate = make();
  duplicate.nativeDoc.receipts[1].nativeReceiptSha256 =
    duplicate.nativeDoc.receipts[0].nativeReceiptSha256;
  denied(sealed(duplicate), 'DUPLICATE_EXECUTION_OR_RECEIPT');
  const ledger = make();
  ledger.nativeDoc.receipts[0].accounting.ledgerReceiptSha256 = null;
  denied(sealed(ledger), 'ACCOUNTING_UNRESOLVED');
});

test('ambiguous signed duplicate-key JSON is refused rather than letting a later value win', () => {
  const ctx = make();
  const raw = JSON.stringify(ctx.nativeDoc).replace(
    '"mode":"authorized-real-native"',
    '"mode":"fixture","mode":"authorized-real-native"'
  );
  denied(sealed(ctx, { nativeRaw: raw }), 'PAYLOAD_NOT_EXACT_JSON');
});
