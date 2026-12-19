import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildPlan, releasePlanEvidence } from '../scripts/release-preflight-plan.mjs';

const sourceFolder = resolve('test-output');
const script = resolve('scripts/release-preflight-plan.mjs');
const fixed = ['lantern-envelope', 'asof-stale', 'missing-holdings'];
const bank = ['bank-a', 'bank-b', 'bank-c', 'bank-d', 'bank-e', 'bank-f'];
const newIds = ['change-a', 'change-b', 'change-c', 'change-d'];
const toBytes = (v) => Buffer.from(JSON.stringify(v));
const simpleRubric = {
  version: '2',
  lineMatch: 'single-line-optional-terminal-zh-period',
  passPoints: 1,
  criteria: [{ id: 'one', label: 'one line', points: 1, acceptedLines: ['answer'] }],
  redLines: []
};
const exactEval = process.env.FUNDLIX_PREFLIGHT_TEST_EVAL;
const cases = [...fixed, ...bank, ...newIds].map((id) => ({
  id,
  version: '1',
  prompt: 'Public synthetic prompt for ' + id,
  rubric: simpleRubric
}));
if (exactEval) {
  const source = JSON.parse(
    readFileSync(join(exactEval, 'examples/native/v1.4-cli-cases-v2.json'))
  );
  for (let i = 0; i < fixed.length; i++) cases[i] = source.cases.find((c) => c.id === fixed[i]);
}
const casebook = { schema: 'fundlix-eval-cases@1', cases };

function fixture(t, topology = 'direct') {
  mkdirSync(sourceFolder, { recursive: true, mode: 0o700 });
  const repo = mkdtempSync(join(sourceFolder, 'release-plan-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const gitInput = (input, ...args) =>
    execFileSync('git', args, {
      input,
      encoding: 'utf8',
      cwd: repo,
      env: {
        PATH: process.env.PATH,
        LANG: 'C',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_ALLOW_PROTOCOL: '',
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_LAZY_FETCH: '1'
      }
    }).trim();
  const git = (...args) => gitInput(undefined, ...args);
  const put = (path, contents) => writeFileSync(join(repo, path), contents);
  const commit = (message) => {
    git('add', '.');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Public fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  put('package.json', '{"version":"1.4.1"}\n');
  const overlapping = ['overlap', 'conflict'].includes(topology);
  if (overlapping) put('overlap.md', 'Original shared content\n');
  commit('Fixture common base');
  let sideBase;
  if (topology !== 'direct') {
    git('switch', '-qc', 'stable-release');
    if (topology === 'outside-base') {
      put('shared.md', 'Merged to main as a side commit, not its first parent\n');
      sideBase = commit('Earlier release-side ancestor');
    }
    put('stable.md', 'Published fixture contents\n');
    if (overlapping) put('overlap.md', 'Same future content\n');
    commit('Released fixture');
  }
  const prior = git('rev-parse', 'HEAD');
  git('tag', 'v1.4.1');
  git('tag', 'v1.4.0'); // deliberately does not match package version at the tag
  let boundary = null,
    mainChange = null;
  if (topology !== 'direct') {
    git('switch', '-q', 'main');
    if (
      [
        'different-tree',
        'overlap',
        'conflict',
        'fabricated',
        'empty-tree',
        'outside-base'
      ].includes(topology)
    ) {
      put('main-only.md', 'An unrelated concurrent change\n');
      mkdirSync(join(repo, 'public'));
      put('public/预览.md', 'A real UTF-8 path not used as an evidence pointer\n');
      if (overlapping) {
        put(
          'overlap.md',
          topology === 'overlap' ? 'Same future content\n' : 'Conflicting main content\n'
        );
      }
      mainChange = commit('Additional main work');
    }
    if (sideBase) git('merge', '--no-ff', '-qm', 'Bring over shared ancestry only', sideBase);
    if (topology === 'foreign-parent') {
      git('switch', '-qc', 'foreign-release');
      put('stable.md', 'Published fixture contents\n');
      const unrelated = commit('Foreign commit with identical content');
      assert.notEqual(unrelated, prior);
      assert.equal(git('rev-parse', unrelated + '^{tree}'), git('rev-parse', prior + '^{tree}'));
      git('switch', '-q', 'main');
    }
    git(
      'merge',
      '--no-ff',
      ...(topology === 'conflict' ? ['-s', 'ours'] : []),
      '-qm',
      'Back-merge release',
      topology === 'foreign-parent' ? 'foreign-release' : 'stable-release'
    );
    if (topology === 'fabricated') {
      put('anchor-only.md', 'Unexpected manual change in the anchor\n');
      rmSync(join(repo, 'main-only.md'));
      git('add', '.');
      git('commit', '--amend', '--no-edit', '-q');
    }
    boundary = git('rev-parse', 'HEAD');
    if (topology === 'empty-tree') {
      const empty = gitInput('', 'mktree');
      const tree = gitInput(
        git('ls-tree', boundary) + '\n040000 tree ' + empty + '\tempty-fixture\n',
        'mktree'
      );
      boundary = git(
        'commit-tree',
        tree,
        '-p',
        mainChange,
        '-p',
        prior,
        '-m',
        'Noncanonical empty subtree'
      );
      git('update-ref', 'refs/heads/main', boundary);
    }
  }
  const changes = newIds.map((caseId, i) => {
    const path = 'changed-' + (i + 1) + '.md';
    put(path, 'Public change ' + (i + 1) + '\n');
    return {
      caseId,
      commit: commit('Invented first-parent change ' + (i + 1)),
      path,
      assertion: 'Show changed synthetic behavior ' + (i + 1)
    };
  });
  const request = {
    schema: 'fundlix-release-preflight-request@2',
    version: '1.4.2',
    previousTag: 'v1.4.1',
    candidateSha: git('rev-parse', 'HEAD'),
    poolVersion: 'fixture-pool-1',
    seed: 'dec19-public-example',
    poolCaseIds: [...bank],
    changes
  };
  const evaluate = (
    r = request,
    b = casebook,
    evalRoot = exactEval ?? join(repo, 'missing-eval')
  ) => buildPlan({ repo, evalRoot, request: r, casebookBytes: toBytes(b) });
  return { repo, git, put, commit, request, evaluate, prior, boundary, mainChange };
}

test('reject stale/unsupported version and require baseline package identity', async (t) => {
  const { request, evaluate } = fixture(t);
  await assert.rejects(evaluate({ ...request, version: '1.4.1' }), /VERSION_BASELINE_MISMATCH/);
  await assert.rejects(
    evaluate({ ...request, previousTag: 'v1.4.0' }),
    /PACKAGE_VERSION_DOES_NOT_MATCH_BASELINE_OR_REQUEST/
  );
  await assert.rejects(
    evaluate({ ...request, candidateSha: 'b'.repeat(40) }),
    /LOCAL_GIT_EVIDENCE_NOT_AVAILABLE/
  );
});

test('require three bank cases, four assertions and no cross-group or within-group duplicates', async (t) => {
  const { request, evaluate } = fixture(t);
  await assert.rejects(
    evaluate({ ...request, poolCaseIds: bank.slice(0, 2) }),
    /INVALID_SEEDED_POOL/
  );
  await assert.rejects(
    evaluate({ ...request, poolCaseIds: [...bank, 'asof-stale'] }),
    /OVERLAPPING_OR_DUPLICATE_CASE_IDS/
  );
  await assert.rejects(
    evaluate({ ...request, changes: request.changes.slice(0, 3) }),
    /INVALID_FOUR_CHANGE_CASES/
  );
  await assert.rejects(
    evaluate({
      ...request,
      changes: request.changes.map((r, i) => (i ? r : { ...r, assertion: '' }))
    }),
    /INVALID_FOUR_CHANGE_CASES/
  );
  await assert.rejects(
    evaluate({
      ...request,
      changes: request.changes.map((r, i) => (i ? r : { ...r, caseId: newIds[1] }))
    }),
    /OVERLAPPING_OR_DUPLICATE_CASE_IDS/
  );
});

test('reject stale commit, fabricated change path, and a reverted path', async (t) => {
  const { repo, git, commit, request, evaluate } = fixture(t);
  const prior = git('rev-parse', 'v1.4.1');
  await assert.rejects(
    evaluate({
      ...request,
      changes: request.changes.map((r, i) => (i ? r : { ...r, commit: prior }))
    }),
    /CHANGE_COMMIT_NOT_IN_FIRST_PARENT_RANGE/
  );
  await assert.rejects(
    evaluate({
      ...request,
      changes: request.changes.map((r, i) => (i ? r : { ...r, path: 'changed-2.md' }))
    }),
    /CHANGE_PATH_NOT_IN_COMMIT_AND_NET_DIFF/
  );
  rmSync(join(repo, 'changed-1.md'));
  const latest = commit('Revert changed-1');
  await assert.rejects(
    evaluate({ ...request, candidateSha: latest }),
    /CHANGE_PATH_NOT_IN_COMMIT_AND_NET_DIFF/
  );
});

test('a side commit is not first-parent evidence, even after a merge', async (t) => {
  const { git, put, commit, request, evaluate } = fixture(t);
  git('switch', '-qc', 'work', request.changes[0].commit);
  put('side.md', 'synthetic side change');
  const side = commit('side PR source');
  git('switch', '-q', 'main');
  git('merge', '--no-ff', '-qm', 'merge fixture branch', 'work');
  await assert.rejects(
    evaluate({
      ...request,
      candidateSha: git('rev-parse', 'HEAD'),
      changes: request.changes.map((r, i) => (i ? r : { ...r, commit: side, path: 'side.md' }))
    }),
    /CHANGE_COMMIT_NOT_IN_FIRST_PARENT_RANGE/
  );
});

test(
  'exact same-tree back-merge anchors the three cohorts but is not change evidence',
  { skip: !exactEval },
  async (t) => {
    const { git, request, evaluate, prior, boundary } = fixture(t, 'same-tree');
    assert.equal(git('rev-parse', boundary + '^2'), prior);
    assert.equal(git('rev-parse', boundary + '^{tree}'), git('rev-parse', prior + '^{tree}'));
    const plan = await evaluate();
    assert.equal(plan.previousSha, prior);
    assert.deepEqual(
      plan.cases.map((c) => c.group),
      [
        'fixed',
        'fixed',
        'fixed',
        'seeded',
        'seeded',
        'seeded',
        'change',
        'change',
        'change',
        'change'
      ]
    );
    assert.deepEqual(
      plan.cases.slice(6).map((c) => ({ caseId: c.caseId, ...c.change })),
      request.changes
    );
    await assert.rejects(
      evaluate({
        ...request,
        changes: [{ ...request.changes[0], commit: boundary }, ...request.changes.slice(1)]
      }),
      /CHANGE_COMMIT_NOT_IN_FIRST_PARENT_RANGE/
    );
    await assert.rejects(
      evaluate({ ...request, candidateSha: boundary }),
      /STABLE_TAG_NOT_IN_BOUNDED_FIRST_PARENT_HISTORY/
    );
  }
);

test('retain actual main commits in clean unlike back-merges, including identical edits', (t) => {
  for (const topology of ['different-tree', 'overlap']) {
    const { repo, git, request, prior, boundary, mainChange } = fixture(t, topology);
    assert.notEqual(git('rev-parse', boundary + '^{tree}'), git('rev-parse', prior + '^{tree}'));
    assert.deepEqual(
      releasePlanEvidence.firstParentReleaseRange(repo, prior, request.candidateSha),
      [...request.changes.map((change) => change.commit).reverse(), mainChange]
    );
  }
});

test('foreign, conflicting, fabricated and malformed back-merge trees fail closed', async (t) => {
  for (const [topology, reason] of [
    ['foreign-parent', /STABLE_TAG_NOT_IN_BOUNDED_FIRST_PARENT_HISTORY/],
    ['conflict', /RELEASE_BACKMERGE_PATH_CONFLICT/],
    ['fabricated', /RELEASE_BACKMERGE_TREE_MISMATCH/],
    ['empty-tree', /RELEASE_BACKMERGE_TREE_INVALID/],
    ['outside-base', /RELEASE_BACKMERGE_BASE_NOT_ON_MAIN/]
  ]) {
    const { evaluate } = fixture(t, topology);
    await assert.rejects(evaluate(), reason, topology);
  }
});

test(
  'the frozen planner binds an actual main-only change and excludes the anchor and reverted paths',
  { skip: !exactEval },
  async (t) => {
    const { repo, git, commit, request, evaluate, boundary, mainChange } = fixture(
      t,
      'different-tree'
    );
    const row = { ...request.changes[0], commit: mainChange, path: 'main-only.md' };
    const current = { ...request, changes: [row, ...request.changes.slice(1)] };
    const result = await evaluate(current);
    assert.deepEqual(result.cases[6].change, {
      commit: mainChange,
      path: row.path,
      assertion: row.assertion
    });
    await assert.rejects(
      evaluate({
        ...current,
        changes: [{ ...row, commit: boundary }, ...current.changes.slice(1)]
      }),
      /CHANGE_COMMIT_NOT_IN_FIRST_PARENT_RANGE/
    );
    await assert.rejects(
      evaluate({
        ...current,
        changes: [{ ...row, path: 'stable.md' }, ...current.changes.slice(1)]
      }),
      /CHANGE_PATH_NOT_IN_COMMIT_AND_NET_DIFF/
    );
    rmSync(join(repo, row.path));
    const next = commit('Remove earlier main work from final tree');
    assert.equal(git('rev-parse', 'HEAD'), next);
    await assert.rejects(
      evaluate({ ...current, candidateSha: next }),
      /CHANGE_PATH_NOT_IN_COMMIT_AND_NET_DIFF/
    );
  }
);

test('do not execute a substituted selector even when the path is supplied explicitly', async (t) => {
  const { repo, request, evaluate } = fixture(t);
  const path = join(repo, 'fake-eval');
  mkdirSync(join(path, 'src'), { recursive: true });
  writeFileSync(join(path, 'src', 'frozen-selection.mjs'), "throw Error('UNREVIEWED_EVAL_RAN');\n");
  await assert.rejects(evaluate(request, casebook, path), /EVAL_SELECTION_SOURCE_MISMATCH/);
});

test(
  'exact Eval builds 3+3+4 deterministically and preserves one request per question',
  { skip: !exactEval },
  async (t) => {
    const { request, evaluate } = fixture(t);
    const one = await evaluate(),
      two = await evaluate({
        ...request,
        poolCaseIds: [...request.poolCaseIds].reverse(),
        changes: [...request.changes].reverse()
      });
    assert.deepEqual(one, two);
    const reordered = await evaluate(request, { ...casebook, cases: [...cases].reverse() });
    assert.deepEqual(one.selection, reordered.selection);
    assert.notEqual(one.eval.casebookSha256, reordered.eval.casebookSha256);
    const modified = cases.map((c) =>
      c.id === fixed[0] ? { ...c, prompt: c.prompt + ' changed' } : c
    );
    await assert.rejects(
      evaluate(request, { ...casebook, cases: modified }),
      /FIXED_FUNDAMENTAL_CONTENT_CHANGED/
    );
    const relabelled = cases.map((c) =>
      c.id === fixed[1] ? { ...c, rubric: { ...c.rubric, passPoints: c.rubric.passPoints + 1 } } : c
    );
    await assert.rejects(
      evaluate(request, { ...casebook, cases: relabelled }),
      /FIXED_FUNDAMENTAL_CONTENT_CHANGED/
    );
    assert.deepEqual(
      one.cases.map((x) => x.group),
      [
        'fixed',
        'fixed',
        'fixed',
        'seeded',
        'seeded',
        'seeded',
        'change',
        'change',
        'change',
        'change'
      ]
    );
    assert.equal(new Set(one.cases.map((x) => x.caseId)).size, 10);
    assert.deepEqual(
      one.cases.slice(0, 3).map((x) => x.caseId),
      fixed
    );
    assert.equal(one.profile.maxRequestsPerCase, 1);
    assert.equal(one.profile.maxRequestsPerVersion, 100);
    assert.equal(one.profile.model, 'gpt-6.3-astra');
    assert.ok(
      one.cases
        .slice(6)
        .every((x) => one.candidateSha !== one.previousSha && x.change.commit && x.change.path)
    );
    assert.ok(!JSON.stringify(one).includes('Public synthetic prompt'));
    await assert.rejects(
      evaluate(request, {
        ...casebook,
        cases: cases.map((c, i) => (i ? c : { ...c, rubric: { ...c.rubric, version: '1' } }))
      }),
      /EXPECTED_TERMINAL_PERIOD_RUBRIC_V2/
    );
  }
);

test(
  'public CLI freezes and verifies exact bytes; changed seed or fabricated choice fails closed',
  { skip: !exactEval },
  (t) => {
    const { repo, request } = fixture(t);
    const req = join(repo, 'request.json'),
      book = join(repo, 'casebook.json'),
      out = join(repo, 'frozen.json');
    const run = (mode, ...rest) =>
      spawnSync(process.execPath, [script, mode, repo, resolve(exactEval), req, book, ...rest], {
        encoding: 'utf8',
        timeout: 12000
      });
    writeFileSync(req, toBytes(request));
    writeFileSync(book, toBytes(casebook));
    const built = run('build');
    assertStatus(built, 0);
    writeFileSync(out, built.stdout);
    const frozen = JSON.parse(readFileSync(out, 'utf8'));
    const good = run('verify', out);
    assertStatus(good, 0);
    assert.equal(JSON.parse(good.stdout).planned, 10);
    writeFileSync(req, toBytes({ ...request, seed: 'changed-since-freeze' }));
    const seed = run('verify', out);
    assertStatus(seed, 1);
    assert.match(seed.stderr, /FROZEN_PLAN_MISMATCH/);
    writeFileSync(req, toBytes(request));
    frozen.cases[3].caseId = 'invented-case';
    writeFileSync(out, JSON.stringify(frozen, null, 2) + '\n');
    const wrong = run('verify', out);
    assertStatus(wrong, 1);
    assert.match(wrong.stderr, /FROZEN_PLAN_MISMATCH/);
  }
);
function assertStatus(r, code) {
  assert.equal(r.status, code, r.error?.message ?? r.stderr);
}

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const fixtureObserver = process.env.FUNDLIX_PREFLIGHT_TEST_OBSERVER;
const fixtureHandoff = process.env.FUNDLIX_PREFLIGHT_TEST_HANDOFF;
function nativeFixture(t) {
  const { repo, request } = fixture(t);
  const req = join(repo, 'request.json'),
    source = join(repo, 'pin-source.json'),
    plan = join(repo, 'plan.json');
  const batch = join(repo, 'native-batch');
  // Freeze from a bank whose order is deliberately different from 3+3+4.
  const bankDoc = { ...casebook, cases: [...cases].reverse() };
  const run = (mode, ...rest) =>
    spawnSync(process.execPath, [script, mode, repo, resolve(exactEval), req, source, ...rest], {
      encoding: 'utf8',
      timeout: 12000,
      env: { PATH: process.env.PATH }
    });
  writeFileSync(req, toBytes(request));
  writeFileSync(source, toBytes(bankDoc));
  const built = run('build');
  assertStatus(built, 0);
  writeFileSync(plan, built.stdout);
  return { repo, bankDoc, source, plan, batch, run };
}

test(
  'prepare-native projects the verified 3+3+4 order, binds projected bytes, and never reuses a batch',
  { skip: !exactEval },
  (t) => {
    const f = nativeFixture(t),
      plan = readJson(f.plan);
    const result = f.run('prepare-native', f.plan, f.batch, 'v142-synthetic');
    assertStatus(result, 0);
    const output = JSON.parse(result.stdout),
      tasks = readJson(join(f.batch, 'tasks.json'));
    const manifest = readJson(join(f.batch, 'manifest.json'));
    const projected = readFileSync(join(f.batch, 'release-casebook.json'));
    assert.equal(tasks.casebookSha256, hash(projected));
    assert.equal(output.casebookSha256, tasks.casebookSha256);
    assert.notEqual(tasks.casebookSha256, plan.eval.casebookSha256);
    assert.equal(plan.eval.casebookSha256, hash(readFileSync(f.source)));
    const ordered = plan.cases.map((x) => x.caseId);
    assert.deepEqual(
      manifest.cases.map((x) => x.caseId),
      ordered
    );
    assert.deepEqual(
      tasks.tasks.map((x) => x.caseId),
      ordered
    );
    assert.deepEqual(JSON.parse(projected), {
      schema: f.bankDoc.schema,
      cases: ordered.map((id) => f.bankDoc.cases.find((x) => x.id === id))
    });
    for (const [i, row] of manifest.cases.entries()) {
      const expected = plan.cases[i],
        task = tasks.tasks[i];
      assert.deepEqual(row, {
        caseId: expected.caseId,
        caseVersion: expected.caseVersion,
        rubricVersion: expected.rubricVersion,
        promptSha256: expected.promptSha256,
        runId: 'v142-synthetic-' + expected.caseId,
        report: null
      });
      assert.equal(task.runId, row.runId);
      assert.equal(task.action, 'submit');
      assert.equal(hash(readFileSync(join(f.batch, task.questionFile))), row.promptSha256);
      assert.equal(task.reportFile, 'reports/' + row.caseId + '.report.json');
      assert.equal(existsSync(join(f.batch, task.reportFile)), false);
    }
    for (const path of [f.batch, join(f.batch, 'questions'), join(f.batch, 'reports')])
      assert.equal(statSync(path).mode & 0o077, 0);
    const duplicate = f.run('prepare-native', f.plan, f.batch, 'another-prefix');
    assertStatus(duplicate, 1);
    assert.match(duplicate.stderr, /NATIVE_BATCH_MUST_BE_NEW/);
    assert.deepEqual(readJson(join(f.batch, 'manifest.json')), manifest);
  }
);

test(
  'prepare-native rejects changed bank, prompt, rubric, forged selection or bad Run prefix before writing',
  { skip: !exactEval },
  (t) => {
    const f = nativeFixture(t),
      original = readFileSync(f.plan);
    const first = readJson(f.plan).cases[3].caseId;
    for (const update of [
      (book) => (book.cases.find((c) => c.id === first).prompt += '!'),
      (book) =>
        (book.cases.find((c) => c.id === first).rubric.criteria[0].acceptedLines = ['other']),
      (book) => book.cases.reverse()
    ]) {
      const bank = structuredClone(f.bankDoc);
      update(bank);
      writeFileSync(f.source, toBytes(bank));
      const r = f.run('prepare-native', f.plan, f.batch, 'v142-synthetic');
      assertStatus(r, 1);
      assert.match(r.stderr, /FROZEN_PLAN_MISMATCH/);
      assert.equal(existsSync(f.batch), false);
    }
    writeFileSync(f.source, toBytes(f.bankDoc));
    const forged = readJson(f.plan);
    forged.cases[0].rubricSha256 = 'f'.repeat(64);
    writeFileSync(f.plan, JSON.stringify(forged, null, 2) + '\n');
    const r = f.run('prepare-native', f.plan, f.batch, 'v142-synthetic');
    assertStatus(r, 1);
    assert.match(r.stderr, /FROZEN_PLAN_MISMATCH/);
    writeFileSync(f.plan, original);
    const invalid = f.run('prepare-native', f.plan, f.batch, '../unsafe');
    assertStatus(invalid, 1);
    assert.match(invalid.stderr, /NATIVE_RUN_PREFIX_INVALID/);
    assert.equal(existsSync(f.batch), false);
  }
);

test(
  'same projected release casebook reaches the public observer; only one synthetic original can pass',
  { skip: !exactEval || !fixtureObserver },
  async (t) => {
    const f = nativeFixture(t);
    assertStatus(f.run('prepare-native', f.plan, f.batch, 'v142-synthetic'), 0);
    const runObserver = () =>
      spawnSync(
        process.execPath,
        [resolve(fixtureObserver), 'once', f.batch, '--casebook', 'release-casebook.json'],
        { encoding: 'utf8', timeout: 12000, env: { PATH: process.env.PATH } }
      );
    let observed = runObserver();
    assertStatus(observed, 0);
    const rows = JSON.parse(observed.stdout).rows;
    assert.equal(rows.length, 10);
    assert.ok(rows.every((row) => row.state === 'pending'));
    const task = readJson(join(f.batch, 'tasks.json')).tasks[0],
      runId = task.runId;
    assert.equal(task.caseId, 'lantern-envelope');
    const text = 'Remaining: 285 tokens。';
    const receipt = {
      schemaVersion: 'publication-receipt@1',
      runId,
      rootId: runId,
      blockId: 'answer',
      revision: 1,
      deliveryOrdinal: 1,
      payloadHash: hash('synthetic payload'),
      bindingHash: hash('synthetic binding')
    };
    const report = {
      kind: 'published-answer',
      status: 'completed',
      runId,
      publicationStatus: 'published',
      publication: { receipt, content: { text } },
      answer: {
        text,
        bytes: Buffer.byteLength(text),
        sha256: hash(text),
        verification: 'at-publication'
      }
    };
    if (fixtureHandoff) {
      const { handoffOriginal } = await import(pathToFileURL(resolve(fixtureHandoff)));
      const prompt = readFileSync(join(f.batch, task.questionFile), 'utf8');
      const redact = (s) => s;
      await assert.rejects(handoffOriginal(f.batch, runId, prompt + '!', report, redact), {
        code: 'CLI_EVAL_QUESTION_NOT_BOUND'
      });
      assert.equal(existsSync(join(f.batch, task.reportFile)), false);
      await handoffOriginal(f.batch, runId, prompt, report, redact);
      const bytes = readFileSync(join(f.batch, task.reportFile));
      await handoffOriginal(f.batch, runId, prompt, report, redact);
      assert.deepEqual(readFileSync(join(f.batch, task.reportFile)), bytes);
    } else {
      writeFileSync(join(f.batch, task.reportFile), toBytes(report), { mode: 0o600 });
    }
    observed = runObserver();
    assertStatus(observed, 0);
    const scores = JSON.parse(observed.stdout).rows;
    assert.equal(scores[0].runId, runId);
    assert.equal(scores[0].state, 'pass');
    assert.ok(scores.slice(1).every((row) => row.state === 'pending'));
    const reopened = runObserver();
    assertStatus(reopened, 0);
    assert.equal(reopened.stdout, observed.stdout);
  }
);

const rehearsalScript = resolve('scripts/release-preflight-rehearse.mjs');
const rehearsalObserverRoot = fixtureObserver && dirname(dirname(resolve(fixtureObserver)));
const outputDirective =
  'Output contract: exactly one physical line, without Markdown or extra text.';
const canRehearse = exactEval && rehearsalObserverRoot;

function rehearsalFixture(t, { version = '2.0.7', stalePackage = false, changePrompt } = {}) {
  const candidate = fixture(t);
  const { repo, git, put, commit } = candidate;
  const work = mkdtempSync(join(sourceFolder, 'release-rehearsal-input-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const scratch = join(work, 'scratch');
  mkdirSync(scratch, { mode: 0o700 });
  if (!stalePackage) {
    put('package.json', JSON.stringify({ version }) + '\n');
    commit('Confirm exact fixture release package version');
  }
  const request = { ...candidate.request, version, candidateSha: git('rev-parse', 'HEAD') };
  const book = {
    ...casebook,
    cases: [...cases].reverse().map((c) =>
      !newIds.includes(c.id)
        ? c
        : {
            ...c,
            prompt: changePrompt?.(c) ?? c.prompt + '\n' + outputDirective
          }
    )
  };
  const req = join(work, 'request.json');
  const bankFile = join(work, 'source-casebook.json');
  const planFile = join(work, 'frozen-plan.json');
  const fixtureFile = join(work, 'rehearsal-fixtures.json');
  const refFile = join(work, 'upstream-ref.txt');
  writeFileSync(req, toBytes(request));
  writeFileSync(bankFile, toBytes(book));
  const built = spawnSync(
    process.execPath,
    [script, 'build', repo, resolve(exactEval), req, bankFile],
    { encoding: 'utf8', timeout: 12000 }
  );
  assertStatus(built, 0);
  writeFileSync(planFile, built.stdout);
  const plan = readJson(planFile);
  const lookup = new Map(book.cases.map((c) => [c.id, c]));
  const fixtureBody = {
    schema: 'fundlix-release-rehearsal-fixtures@1',
    cases: plan.cases.map(({ caseId, caseVersion, rubricVersion, promptSha256, rubricSha256 }) => ({
      caseId,
      caseVersion,
      rubricVersion,
      promptSha256,
      rubricSha256,
      positive: lookup.get(caseId).rubric.criteria[0].acceptedLines[0],
      negative: 'Deliberately wrong synthetic fixture.'
    }))
  };
  const refText = request.candidateSha + '\trefs/heads/release/' + version + '\n';
  writeFileSync(fixtureFile, toBytes(fixtureBody));
  writeFileSync(refFile, refText);
  return {
    ...candidate,
    repo,
    scratch,
    work,
    plan,
    planFile,
    fixtureFile,
    fixtureBody,
    refFile,
    refText,
    rehearse(observerRoot = rehearsalObserverRoot, ...proof) {
      return spawnSync(
        process.execPath,
        [
          rehearsalScript,
          repo,
          resolve(exactEval),
          observerRoot,
          req,
          bankFile,
          planFile,
          fixtureFile,
          refFile,
          scratch,
          ...proof
        ],
        { encoding: 'utf8', timeout: 20000, env: { PATH: process.env.PATH } }
      );
    }
  };
}

test(
  'published Eval rehearsal checks all projected ten in all five synthetic scenarios',
  { skip: !canRehearse },
  (t) => {
    const f = rehearsalFixture(t);
    const r = f.rehearse();
    assertStatus(r, 0);
    const proof = JSON.parse(r.stdout);
    assert.equal(proof.schema, 'fundlix-release-rehearsal-proof@1');
    assert.equal(proof.sourceType, 'synthetic-fixture');
    assert.equal(proof.version, '2.0.7');
    assert.equal(proof.ref, 'refs/heads/release/2.0.7');
    assert.equal(proof.candidateSha, f.plan.candidateSha);
    assert.equal(proof.candidateTree, f.plan.candidateTree);
    assert.equal(proof.planSha256, hash(readFileSync(f.planFile)));
    assert.equal(proof.fixturesSha256, hash(readFileSync(f.fixtureFile)));
    assert.equal(proof.evalSelectorCommit, '5d5c7f2f83ba06f8aa537e71c360c398e110284a');
    assert.equal(proof.evalObserverCommit, '5784d8239bef35aae05135d39d3674c36889354c');
    assert.equal(proof.modelCalls, 0);
    assert.equal(proof.cases, 10);
    assert.deepEqual(
      proof.scenarios.map((s) => [s.name, s.verdict, s.verified]),
      [
        ['positive', 'pass', 10],
        ['wrong-or-missing', 'fail', 10],
        ['terminal-zh-period', 'pass', 10],
        ['internal-newline', 'fail', 10],
        ['conflicting-extra-value', 'fail', 10]
      ]
    );
    assert.deepEqual(readdirSync(f.scratch), []);
    assert.equal(f.git('status', '--porcelain'), '');
    const repeated = f.rehearse();
    assertStatus(repeated, 0);
    assert.equal(repeated.stdout, r.stdout);
    const recordedProof = join(f.work, 'recorded-proof.json');
    writeFileSync(recordedProof, r.stdout);
    const verified = f.rehearse(rehearsalObserverRoot, '--expect-proof', recordedProof);
    assertStatus(verified, 0);
    assert.equal(verified.stdout, r.stdout);
    f.fixtureBody.cases[3].negative = 'Another wrong synthetic fixture.';
    writeFileSync(f.fixtureFile, toBytes(f.fixtureBody));
    const changed = f.rehearse();
    assertStatus(changed, 0);
    assert.notEqual(JSON.parse(changed.stdout).fixturesSha256, proof.fixturesSha256);
    const stale = f.rehearse(rehearsalObserverRoot, '--expect-proof', recordedProof);
    assertStatus(stale, 1);
    assert.match(stale.stderr, /FROZEN_REHEARSAL_PROOF_MISMATCH/);
    assert.equal(stale.stdout, '');
    assert.deepEqual(readdirSync(f.scratch), []);
  }
);

test(
  'rehearsal rejects the previous package version even though planning may allow it',
  { skip: !canRehearse },
  (t) => {
    const f = rehearsalFixture(t, { version: '2.1.3', stalePackage: true });
    const r = f.rehearse();
    assertStatus(r, 1);
    assert.match(r.stderr, /RELEASE_PACKAGE_VERSION_MISMATCH/);
    assert.equal(r.stdout, '');
    assert.deepEqual(readdirSync(f.scratch), []);
  }
);

test(
  'rehearsal rejects moved/misnamed refs, a forged tree, and a dirty checkout before staging',
  { skip: !canRehearse },
  (t) => {
    const f = rehearsalFixture(t);
    const assertStop = (code) => {
      const r = f.rehearse();
      assertStatus(r, 1);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, code);
      assert.deepEqual(readdirSync(f.scratch), []);
    };
    writeFileSync(f.refFile, '9'.repeat(40) + '\trefs/heads/release/2.0.7\n');
    assertStop(/RELEASE_REF_MISMATCH/);
    writeFileSync(f.refFile, f.refText.replace('release/2.0.7', 'main'));
    assertStop(/RELEASE_REF_MISMATCH/);
    writeFileSync(f.refFile, f.refText);
    const original = readFileSync(f.planFile);
    writeFileSync(f.planFile, jsonFixture({ ...f.plan, candidateTree: 'f'.repeat(40) }));
    assertStop(/FROZEN_PLAN_MISMATCH/);
    writeFileSync(f.planFile, original);
    f.put('not-in-the-candidate.txt', 'Do not launch detached from the clean check.');
    assertStop(/RELEASE_CHECKOUT_MISMATCH/);
  }
);

const jsonFixture = (value) => JSON.stringify(value, null, 2) + '\n';

test(
  'a prompt requiring multiple lines cannot be qualified with a valid single-line positive',
  { skip: !canRehearse },
  (t) => {
    const f = rehearsalFixture(t, {
      changePrompt: (c) => c.prompt + '\n请只输出两行。\n' + outputDirective
    });
    const r = f.rehearse();
    assertStatus(r, 1);
    assert.match(r.stderr, /PROMPT_CONFLICTS_WITH_SINGLE_LINE/);
    assert.equal(r.stdout, '');
    assert.deepEqual(readdirSync(f.scratch), []);
  }
);

test(
  'a new release-linked prompt must contain the single-line directive itself',
  { skip: !canRehearse },
  (t) => {
    const f = rehearsalFixture(t, { changePrompt: (c) => c.prompt });
    const r = f.rehearse();
    assertStatus(r, 1);
    assert.match(r.stderr, /PROMPT_SINGLE_LINE_DIRECTIVE_REQUIRED/);
    assert.equal(r.stdout, '');
    assert.deepEqual(readdirSync(f.scratch), []);
  }
);

test(
  'rehearsal rejects missing, drifted or non-discriminating answer fixtures',
  { skip: !canRehearse },
  (t) => {
    const f = rehearsalFixture(t);
    const check = (body, error) => {
      writeFileSync(f.fixtureFile, toBytes(body));
      const r = f.rehearse();
      assertStatus(r, 1);
      assert.match(r.stderr, error);
      assert.equal(r.stdout, '');
      assert.deepEqual(readdirSync(f.scratch), []);
    };
    check({ ...f.fixtureBody, cases: f.fixtureBody.cases.slice(1) }, /FIXTURE_SET_MISMATCH/);
    const cases = structuredClone(f.fixtureBody.cases);
    cases[0].rubricSha256 = 'f'.repeat(64);
    check({ ...f.fixtureBody, cases }, /FIXTURE_CASE_FINGERPRINT_MISMATCH/);
    const falseNegative = structuredClone(f.fixtureBody.cases);
    // NFKC/case-insensitive grading sees this technically different text as an accepted line.
    falseNegative[3].negative = falseNegative[3].positive.toUpperCase();
    check({ ...f.fixtureBody, cases: falseNegative }, /PINNED_EVALUATOR_FIXTURE_VERDICT_MISMATCH/);
  }
);

test('rehearsal never executes an altered observer dependency', { skip: !canRehearse }, (t) => {
  const f = rehearsalFixture(t);
  const fake = join(f.work, 'untrusted-observer');
  for (const p of [
    'integrations/observe.mjs',
    'src/evaluate.mjs',
    'src/native-report-adapter.mjs'
  ]) {
    const dest = join(fake, p);
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
    const b = readFileSync(join(rehearsalObserverRoot, p));
    writeFileSync(
      dest,
      p.endsWith('native-report-adapter.mjs')
        ? Buffer.concat([b, Buffer.from('\nthrow Error("untrusted source must not run");\n')])
        : b
    );
  }
  const r = f.rehearse(fake);
  assertStatus(r, 1);
  assert.match(r.stderr, /EVAL_OBSERVER_SOURCE_MISMATCH/);
  assert.equal(r.stdout, '');
  assert.deepEqual(readdirSync(f.scratch), []);
});
