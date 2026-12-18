import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyEvalReleasePush } from '../scripts/eval-release-gate-ci.mjs';

const repo = 'hpoenixf/fundlix';
const url = 'https://api.github.com/repos/' + repo;
const identity = { id: 1434437757, full_name: repo, owner: { login: 'hpoenixf' } };
const sha = (v) => createHash('sha256').update(v).digest('hex');
const nativeSchema = 'fundlix/native-release-evidence@1';
const evalSchema = 'fundlix/eval-release-assessment@1';
const before = '1'.repeat(40),
  after = '2'.repeat(40),
  tree = '3'.repeat(40);
const trustApproval = '4'.repeat(40);
const reviewedTrustHead = '5'.repeat(40);
const trustPath = '.github/eval-release-trust.json';
const key = () => generateKeyPairSync('ed25519');
const nativeSigner = key(),
  evalSigner = key(),
  attacker = key();
const pub = (k) => k.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const encode = (v) => Buffer.from(JSON.stringify(v));
function blob(v) {
  const contents = encode(v);
  return {
    sha: createHash('sha1')
      .update('blob ' + contents.length + '\0')
      .update(contents)
      .digest('hex'),
    size: contents.length,
    encoding: 'base64',
    content: contents.toString('base64')
  };
}
function seal(payload, schema, signer) {
  const raw = encode(payload);
  return {
    payload: raw.toString('base64url'),
    signature: sign(
      null,
      Buffer.concat([Buffer.from(schema + '\0'), raw]),
      signer.privateKey
    ).toString('base64url')
  };
}

function fixture(changes = {}) {
  const plan = {
    profile: 'fixture-ordinary.v1',
    cases: Array.from({ length: 10 }, (_, n) => ({
      id: 'fixture-' + n,
      questionSha256: sha('q' + n),
      rubricSha256: sha('r' + n)
    }))
  };
  const expected = {
    repositoryId: String(identity.id),
    commit: after,
    tree,
    version: '1.4.0',
    profile: plan.profile,
    planSha256: sha(encode(plan)),
    executionIdentity: sha('fixture execution'),
    safetyReceiptSha256: sha('fixture separate safety receipt'),
    evalRunId: 'eval-fixture'
  };
  const nativeRecord = {
    schema: nativeSchema,
    identity: expected,
    mode: 'authorized-real-native',
    receipts: plan.cases.map((c, i) => ({
      id: c.id,
      questionSha256: c.questionSha256,
      runId: 'native-' + i,
      status: 'success',
      physicalRequests: 1,
      onTime: true,
      nativeReceiptSha256: sha('native original receipt ' + i),
      accounting: {
        state: 'usage-settled',
        usageReceiptSha256: sha('usage' + i),
        ledgerReceiptSha256: sha('ledger' + i)
      },
      readback: {
        answerSha256: sha('body' + i),
        coldAnswerSha256: sha('body' + i),
        receiptSha256: sha('readback receipt' + i),
        physicalRequests: 0
      }
    }))
  };
  const evidence = blob({
    nativeEnvelope: seal(nativeRecord, nativeSchema, changes.signer ?? nativeSigner),
    evalEnvelope: seal(
      {
        schema: evalSchema,
        identity: expected,
        frozenPlan: plan,
        nativePayloadSha256: sha(encode(nativeRecord)),
        scores: plan.cases.map((c, i) => ({
          id: c.id,
          rubricSha256: c.rubricSha256,
          verdict: 'pass',
          scoreReceiptSha256: sha('score' + i)
        }))
      },
      evalSchema,
      evalSigner
    )
  });
  const trustedBlob = blob({
    schema: changes.trustSchema ?? 'fundlix/eval-release-trust@1',
    nativePublicKey: pub(nativeSigner),
    evalPublicKey: pub(evalSigner)
  });
  const substituted = blob({
    schema: 'fundlix/eval-release-trust@1',
    nativePublicKey: pub(attacker),
    evalPublicKey: pub(evalSigner)
  });
  const paths = [];
  const event = {
    ref: 'refs/heads/main',
    before,
    after,
    created: false,
    deleted: false,
    forced: false,
    repository: identity
  };
  const inputs = {
    event,
    eventName: 'push',
    currentRef: event.ref,
    repository: repo,
    repositoryId: String(identity.id),
    repositoryOwner: 'hpoenixf',
    pushSha: after,
    trustedCheckoutSha: before,
    token: 'synthetic-github-fixture',
    config: {
      schema: 'fundlix/release-gate-protected-config@1',
      expected,
      evidenceBlobSha: evidence.sha,
      trustApprovalCommit: trustApproval
    },
    async fetchImpl(target, init) {
      assert.ok(target === url || target.startsWith(url + '/'));
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, 'Bearer synthetic-github-fixture');
      const path = target.slice(url.length + 1);
      paths.push(path);
      if (changes.decay === path) return new Response(null, { status: 404 });
      if (path === '') return Response.json(changes.repository ?? identity);
      if (path === 'commits/' + after)
        return Response.json({
          sha: after,
          parents: [{ sha: changes.parent ?? before }],
          commit: { tree: { sha: changes.tree ?? tree } }
        });
      if (path === 'contents/.github/release.json?ref=' + after)
        return Response.json({
          type: 'file',
          ...blob({
            version: '1.4.0',
            publish: changes.publish ?? true,
            notes: 'fixture description'
          })
        });
      if (path === 'commits/' + trustApproval + '?per_page=2')
        return Response.json({
          sha: trustApproval,
          files: changes.mixedInstall
            ? [
                { filename: trustPath, status: 'modified' },
                { filename: '.github/release.json', status: 'modified' }
              ]
            : [{ filename: trustPath, status: 'added' }]
        });
      if (path === 'compare/' + trustApproval + '...' + before + '?per_page=1')
        return Response.json({
          status: changes.offMain ? 'diverged' : 'ahead',
          base_commit: { sha: trustApproval },
          merge_base_commit: { sha: trustApproval }
        });
      if (path === 'commits/' + trustApproval + '/pulls')
        return Response.json(
          changes.directInstall ? [] : [{ number: 42, merge_commit_sha: trustApproval }]
        );
      if (path === 'pulls/42')
        return Response.json({
          merged: true,
          merge_commit_sha: trustApproval,
          merged_by: { login: changes.approver ?? 'hpoenixf' },
          base: { ref: 'main', repo: identity },
          head: { sha: reviewedTrustHead, repo: identity }
        });
      if (path.startsWith('contents/' + trustPath + '?ref=')) {
        const ref = path.slice(('contents/' + trustPath + '?ref=').length);
        assert.ok([trustApproval, reviewedTrustHead, before, after].includes(ref));
        return Response.json({
          type: 'file',
          ...(changes.trustDrift && ref === after ? substituted : trustedBlob)
        });
      }
      if (path === 'git/blobs/' + evidence.sha)
        return Response.json(
          changes.tamper
            ? { ...evidence, content: Buffer.from('{}').toString('base64'), size: 2 }
            : evidence
        );
      if (
        /^contents\/(\.github\/workflows\/release\.yml|scripts\/[-\w]+\.mjs)\?ref=[a-f0-9]{40}$/.test(
          path
        )
      )
        return Response.json({
          type: 'file',
          sha: changes.drift && path.endsWith(after) ? '8'.repeat(40) : '9'.repeat(40)
        });
      throw Error('unexpected fixture path');
    }
  };
  return { inputs, paths, evidence };
}

test('exact GitHub push, reviewed before and pinned Git blob verify using GET only', async () => {
  const f = fixture();
  const result = await verifyEvalReleasePush(f.inputs);
  assert.equal(result.eligible, true);
  assert.equal(result.commit, after);
  assert.equal(result.tree, tree);
  assert.equal(result.successes, 10);
  assert.equal(f.paths.length, 20);
  assert.equal(f.paths.at(-1), 'git/blobs/' + f.evidence.sha);
});

test('missing frozen pointers and untrusted event/checkout refuse without egress', async () => {
  for (const [change, reason] of [
    [{ config: undefined }, 'PROTECTED_CONFIG_REQUIRED'],
    [{ contract: { approved: true }, config: { approved: true } }, 'PROTECTED_CONFIG_REQUIRED'],
    [{ currentRef: 'refs/heads/other' }, 'PUSH_CONTEXT_REFUSED'],
    [{ eventName: 'workflow_dispatch' }, 'PUSH_CONTEXT_REFUSED'],
    [{ trustedCheckoutSha: after }, 'REVIEWED_BASE_REQUIRED']
  ]) {
    const f = fixture();
    assert.deepEqual(await verifyEvalReleasePush({ ...f.inputs, ...change }), {
      eligible: false,
      reason
    });
    assert.deepEqual(f.paths, []);
  }
});

test('foreign repo, moved tree, unrelated merge, and unapproved intent cannot reach evidence', async () => {
  for (const [change, reason] of [
    [{ repository: { ...identity, id: 1 } }, 'GITHUB_REPOSITORY_IDENTITY_MISMATCH'],
    [{ tree: 'f'.repeat(40) }, 'RELEASE_CANDIDATE_TREE_MISMATCH'],
    [{ parent: 'f'.repeat(40) }, 'RELEASE_CANDIDATE_TREE_MISMATCH'],
    [{ publish: false }, 'RELEASE_INTENT_MISMATCH'],
    [{ drift: true }, 'RELEASE_CONTROL_CHANGED_WITH_INTENT']
  ]) {
    const f = fixture(change);
    assert.deepEqual(await verifyEvalReleasePush(f.inputs), { eligible: false, reason });
    assert.equal(
      f.paths.some((p) => p.startsWith('git/blobs/')),
      false
    );
  }
});

test('missing or tampered blobs and untrusted signed native claims have no legacy backup', async () => {
  for (const [change, reason] of [
    [{ tamper: true }, 'GIT_BLOB_BYTES_MISMATCH'],
    [{ signer: attacker }, 'SIGNATURE_REFUSED']
  ]) {
    const f = fixture(change);
    assert.deepEqual(await verifyEvalReleasePush(f.inputs), { eligible: false, reason });
  }
  const f = fixture();
  const original = f.inputs.fetchImpl;
  const result = await verifyEvalReleasePush({
    ...f.inputs,
    fetchImpl: (target, init) =>
      target.includes('/git/blobs/') ? new Response(null, { status: 404 }) : original(target, init)
  });
  assert.deepEqual(result, { eligible: false, reason: 'GITHUB_READ_UNAVAILABLE' });
});

test('trust bootstrap and rotation require distinct same-repo owner-merged install on reviewed main', async () => {
  for (const [change, reason] of [
    [{ mixedInstall: true }, 'TRUST_INSTALL_MUST_BE_SEPARATE'],
    [{ offMain: true }, 'TRUST_INSTALL_NOT_ON_REVIEWED_MAIN'],
    [{ directInstall: true }, 'TRUST_INSTALL_OWNER_APPROVAL_REQUIRED'],
    [{ approver: 'someone-other-than-owner' }, 'TRUST_INSTALL_OWNER_APPROVAL_REQUIRED'],
    [{ trustDrift: true }, 'ACTIVE_TRUST_ANCHOR_DRIFT'],
    [{ trustSchema: 'unregistered-trust-format' }, 'ACTIVE_TRUST_ANCHORS_REQUIRED'],
    [{ decay: 'contents/' + trustPath + '?ref=' + trustApproval }, 'GITHUB_READ_UNAVAILABLE']
  ]) {
    const f = fixture(change);
    assert.deepEqual(await verifyEvalReleasePush(f.inputs), { eligible: false, reason });
    assert.equal(
      f.paths.some((p) => p.startsWith('git/blobs/')),
      false
    );
  }
});

test('candidate or caller-supplied replacement keys cannot become an active anchor', async () => {
  const f = fixture({ signer: attacker });
  assert.deepEqual(
    await verifyEvalReleasePush({
      ...f.inputs,
      trust: { nativePublicKey: pub(attacker), evalPublicKey: pub(evalSigner) }
    }),
    { eligible: false, reason: 'SIGNATURE_REFUSED' }
  );
});
