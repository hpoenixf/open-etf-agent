import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';

const workflow = (name) =>
  readFileSync(new URL('../.github/workflows/' + name + '.yml', import.meta.url), 'utf8');
const yaml = workflow('release');
const repositoryId = 1434437757;
const owner = 'hpoenixf';
const originalRepo = 'hpoenixf/open-etf-agent';
const renamedRepo = 'hpoenixf/fundlix';
const sha = '1'.repeat(40);
const before = '2'.repeat(40);
const head = '3'.repeat(40);
const candidate = '4'.repeat(40);
const liveTree = '5'.repeat(40);
const candidateTree = '6'.repeat(40);
const planPath = '.github/eval-release/v1.1.18.plan.json';
const receiptPath = '.github/eval-release/v1.1.18.receipt.json';
const tag = 'v1.1.18';
const notes = "Release notes\n\n'\nNODE\n$(echo literal)\n::warning::literal";
const release = {
  tag_name: tag,
  name: tag,
  target_commitish: sha,
  body: notes,
  draft: false,
  prerelease: false,
  published_at: '2026-12-15T00:00:00Z'
};

test('only main and release branch intent pushes, all four successful same-commit workflows, isolated writer', () => {
  assert.match(
    yaml,
    /on:\n  push:\n    branches: \[main, 'release\/\*'\]\n    paths: \['\.github\/release\.json'\]/
  );
  assert.doesNotMatch(yaml, /^  (pull_request.*|workflow_.*|release|create):/m);
  assert.match(yaml, /needs: \[verify, quickstart, postgres, memory\]/);
  for (const [job, file] of Object.entries({
    verify: 'verify',
    quickstart: 'quickstart',
    postgres: 'postgres-runtime',
    memory: 'owner-memory-postgres'
  })) {
    assert.ok(yaml.includes('  ' + job + ':\n    uses: ./.github/workflows/' + file + '.yml'));
    assert.ok(yaml.includes('needs.' + job + ".result == 'success'"));
    const called = workflow(file);
    assert.match(called, /^  workflow_call:/m);
    assert.doesNotMatch(called, /contents: write|secrets: inherit|continue-on-error:/);
    for (const [, ref] of called.matchAll(/uses: ([^\s]+)/g)) assert.match(ref, /@[0-9a-f]{40}$/);
  }
  assert.match(yaml, /full_qualification: true/);
  assert.equal(workflow('postgres-runtime').match(/if: inputs\.full_qualification/g).length, 4);
  assert.equal(yaml.match(/contents: write/g).length, 1);
  const writer = yaml.split('  publish:\n')[1];
  assert.ok(
    writer.includes(
      "github.repository_id == '1434437757' && github.repository_owner == 'hpoenixf' &&"
    )
  );
  assert.ok(
    writer.includes(
      "(github.repository == 'hpoenixf/open-etf-agent' || github.repository == 'hpoenixf/fundlix') &&"
    )
  );
  assert.match(writer, /github\.event_name == 'push'/);
  assert.match(writer, /github\.ref == 'refs\/heads\/main'/);
  assert.match(writer, /startsWith\(github\.ref, 'refs\/heads\/release\/'\)/);
  assert.match(writer, /github\.sha == github\.event\.after && !github\.event\.forced/);
  assert.match(writer, /!github\.event\.created && !github\.event\.deleted/);
  assert.match(writer, /contents: write/);
  assert.doesNotMatch(writer, /uses:|npm |secrets\./);
  assert.doesNotMatch(writer.split('run: |')[1], /\$\{\{/);
});

test('native macOS verifies the same release-intent push independently', () => {
  const portable = workflow('quickstart');
  const macos = workflow('macos-release-verification');
  const pushTrigger =
    "  push:\n    branches: [main, 'release/*']\n    paths: ['.github/release.json']";
  assert.ok(yaml.includes(pushTrigger));
  assert.ok(macos.includes(pushTrigger));
  assert.doesNotMatch(yaml, /macos-release-verification|macos-latest|macos-15/);
  assert.doesNotMatch(portable, /macos-latest|macos-15|macos-storage-root/);
  const nodeLanes = [...portable.matchAll(/os: ubuntu-latest\n\s+node: '([0-9.]+)'/g)].map(
    (entry) => entry[1]
  );
  assert.deepEqual(nodeLanes, ['22.23.2', '24.12.0', '26.15.1']);
  assert.match(portable, /node: '26\.15\.1'\n\s+release: true/);
  assert.equal(portable.match(/release: true/g).length, 1);
  assert.match(portable, /Build and extract the real release archive/);
  assert.match(macos, /runs-on: macos-15/);
  assert.match(macos, /github\.sha == github\.event\.after/);
  assert.match(macos, /startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(macos, /git rev-parse HEAD[^\n]+GITHUB_SHA/);
  assert.match(macos, /test\/macos-storage-root\.test\.mjs/);
  assert.match(macos, /node scripts\/ci\/quickstart-smoke\.mjs/);
  assert.doesNotMatch(macos, /contents: write|secrets\.|continue-on-error|workflow_run/);
  for (const [, ref] of macos.matchAll(/uses: ([^\s]+)/g)) assert.match(ref, /@[0-9a-f]{40}$/);
});

test('build, launcher, pinned proxy and both Compose stages use the same patched Node 26', () => {
  const file = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const manifest = JSON.parse(file('package.json'));
  const lock = JSON.parse(file('package-lock.json'));
  const selected = workflow('quickstart').match(/node: '(26\.[\d.]+)'\n\s+release: true/)?.[1];
  assert.equal(selected, '26.15.1');
  assert.equal(lock.packages[''].engines.node, manifest.engines.node);
  assert.ok(manifest.engines.node.includes('>=' + selected + ' <27'));
  assert.ok(file('scripts/deploy/build-open-release.sh').includes("== '" + selected + "'"));
  assert.ok(
    file('scripts/deploy/run-open-owner.sh').includes('/opt/node-' + selected + '/bin/node')
  );
  assert.ok(
    file('src/web/platform-profile.mts').includes("process.versions.node !== '" + selected + "'")
  );
  const bases = [...file('scripts/compose/Dockerfile').matchAll(/^FROM (node:\S+)/gm)].map(
    (entry) => entry[1]
  );
  assert.equal(bases.length, 2);
  assert.equal(bases[0], bases[1]);
  assert.ok(bases[0].startsWith('node:' + selected + '-bookworm-slim@sha256:'));
  assert.match(bases[0], /@sha256:[a-f0-9]{64}$/);
  assert.ok(workflow('compose-tryout').includes("node-version: '" + selected + "'"));
  assert.ok(workflow('compose-tryout').includes(' = v' + selected + '\n'));
});

// Execute the inline writer itself, not a second implementation of the policy.
const source = yaml
  .split("<<'NODE'\n")[1]
  .split('\n          NODE\n')[0]
  .replace(/^ +import .+;$/gm, '');
const encoded = (value) => Buffer.from(JSON.stringify(value));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const caseIds = [
  'lantern-envelope',
  'career-buffer',
  'allocation-drift',
  'near-term-goal',
  'return-basis',
  'asof-stale',
  'holding-overlap',
  'missing-holdings',
  'cashflow-vs-profit',
  'corrected-source'
];
function evalFixtures(options = {}) {
  const plan = {
    schema: 'fundlix-eval-release-plan@1',
    version: '1.1.18',
    candidateSha: candidate,
    evalCommit: 'a00a25dde83b78a0e9b8048b40cf3c569eeeb0d6',
    casebookSha256: '62edeb52c2a61d44620aa40679956967a6b0f0d78b645fb80a151929f6593fa9',
    ...options.plan
  };
  const receipt = {
    schema: 'fundlix-eval-release-receipt@1',
    source: 'owner-attested-live-cli-originals',
    planSha256: digest(encoded(plan)),
    results: caseIds.map((caseId, index) => ({
      caseId,
      runCommitment: digest(Buffer.from('synthetic run ' + index)),
      originalAnswerCommitment: digest(Buffer.from('synthetic original ' + index)),
      passed: index < (options.passes ?? 9)
    })),
    ...options.receipt
  };
  options.editResults?.(receipt.results);
  const evalGate = { receiptSha256: digest(encoded(receipt)), ...options.intent };
  const file = (path, sha, mode = '100644') => ({ path, sha, mode, type: 'blob' });
  const getTree = (sha, ref) => ({
    sha,
    truncated: ref === candidate && options.truncated === true,
    tree: [
      file('src/cli.mts', ref === candidate && options.changeSource ? head : candidate),
      file('README.md', ref), // admissible release metadata drift
      file('package.json', ref, ref === candidate && options.symlinkPackage ? '120000' : '100644'),
      file('package-lock.json', ref),
      ...(ref === candidate && options.extraWrite ? [file('scripts/start.mjs', head)] : [])
    ]
  });
  return { plan, receipt, evalGate, getTree };
}

const repository = (full_name) => ({ id: repositoryId, full_name, owner: { login: owner } });
function fixture(options = {}) {
  const posts = [];
  const requests = [];
  const repo = options.repo ?? originalRepo;
  const branch = options.branch ?? 'main';
  const event = {
    merged: true,
    merged_by: { login: owner },
    merge_commit_sha: sha,
    base: { ref: branch, repo: repository(repo) },
    head: { sha: head, repo: repository(repo) },
    ...options.pr
  };
  let ref = options.tag;
  let releases = options.releases ?? [];
  let reads = 0;
  const deployed = options.deployment;
  const assets = [...(deployed?.assets ?? [])];
  const evalData = options.eval && evalFixtures(options.eval);
  async function fetch(url, init) {
    requests.push(url);
    const base = 'https://api.github.com/repos/' + repo;
    if (deployed && url === candidateBlobUrl) {
      assert.equal(init.headers, undefined);
      assert.equal(init.redirect, 'error');
      return { ok: true, body: [deployed.zip] };
    }
    if (deployed && url.startsWith('https://uploads.github.com/repos/' + repo + '/')) {
      assert.equal(init.headers.Authorization, 'Bearer fake');
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      const name = new URL(url).searchParams.get('name');
      assert.equal(
        url.split('?')[0],
        'https://uploads.github.com/repos/' + repo + '/releases/71/assets'
      );
      assert.ok(deployed.files.has(name));
      assert.deepEqual(init.body, deployed.files.get(name));
      posts.push('asset:' + name);
      assert.equal(releases[0].draft, true);
      assert.equal(
        assets.some((asset) => asset.name === name),
        false
      );
      if (deployed.denyAsset === name) return { ok: false, status: 403 };
      assets.push(mockAsset(name, init.body));
      if (deployed.lostAsset === name) throw new Error('asset response lost');
      return { ok: true };
    }
    assert.ok(url === base || url.startsWith(base + '/'));
    assert.equal(init.headers.Authorization, 'Bearer fake');
    const path = url.slice(base.length + 1);
    if (deployed && path === 'actions/artifacts/72/zip') {
      assert.equal(init.redirect, 'manual');
      return { status: 302, headers: { get: () => deployed.redirect ?? candidateBlobUrl } };
    }
    assert.equal(init.redirect, 'error');
    const ok = (value) => ({ ok: true, json: async () => value });
    if (path === '') {
      assert.equal(init.method, 'GET');
      if (options.redirect) throw new TypeError('redirect rejected');
      return ok({ ...repository(repo), ...options.apiRepository });
    }
    const file = (value) =>
      ok({
        type: 'file',
        encoding: 'base64',
        content: encoded(value).toString('base64')
      });
    const readme = /^contents\/(README(?:\.zh-CN)?\.md)\?ref=(.+)$/.exec(path);
    if (readme) {
      const zh = readme[1] === 'README.zh-CN.md';
      const heading = zh ? '**最近三个 GitHub 正式发布**' : '**Three recent GitHub releases**';
      const summary = readme[2] === sha && options.branchReadmeDrift ? 'unsanctioned' : 'Intro';
      const entry = readme[2] === before ? 'old rows' : 'new rows';
      return ok({
        type: 'file',
        encoding: 'base64',
        content: Buffer.from(summary + '\n' + heading + '\n\n' + entry + '\n\nArchive\n').toString(
          'base64'
        )
      });
    }
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      posts.push(path);
      if (options.denied === path) return { ok: false, status: 403 };
      if (path === 'git/refs') {
        assert.equal(body.ref, 'refs/tags/' + tag);
        assert.equal(body.sha, sha);
        assert.equal(ref, undefined);
        ref = { type: 'commit', sha };
      } else {
        assert.equal(path, 'releases');
        assert.equal(body.target_commitish, sha);
        assert.equal(body.body, notes);
        assert.equal(body.tag_name, tag);
        assert.equal(body.draft, Boolean(deployed));
        if (!options.noCommit)
          releases = [
            {
              ...body,
              ...(deployed ? { id: 71 } : {}),
              target_commitish: 'main',
              published_at: deployed ? null : '2026-12-15T00:00:00Z'
            }
          ];
      }
      if (options.unknown) throw new Error('lost response');
      return ok({});
    }
    if (deployed && init.method === 'PATCH') {
      assert.equal(path, 'releases/71');
      assert.deepEqual(JSON.parse(init.body), { draft: false });
      assert.equal(releases[0].draft, true);
      assert.deepEqual(assets.map((asset) => asset.name).sort(), [checksumsName, bundleName]);
      posts.push('publish-draft');
      releases[0] = { ...releases[0], draft: false, published_at: release.published_at };
      if (deployed.lostPublish) throw new Error('publish response lost');
      return ok(releases[0]);
    }
    assert.equal(init.method, 'GET');
    if (path.startsWith('contents/.github?ref=')) {
      const rev = path.split('=')[1];
      const digest =
        rev === before
          ? (options.previous ?? (options.previousIntent ? before : undefined))
          : rev === head
            ? (options.approved ?? sha)
            : sha;
      return ok([
        { name: 'workflows', sha: rev === before && options.workflowChange ? before : head },
        { name: 'release.json', sha: digest }
      ]);
    }
    switch (path) {
      case 'actions/artifacts/72':
        return deployed.denyRead ? { ok: false, status: 403 } : ok(deployed.artifact);
      case 'actions/workflows/quickstart.yml':
        return ok({ id: 73, path: '.github/workflows/quickstart.yml' });
      case 'actions/runs/74':
        return ok(deployed.run);
      case 'releases/71/assets?per_page=3':
        return ok(assets);
      case 'commits/' + sha:
        return ok({ sha, parents: [{ sha: before }], commit: { tree: { sha: liveTree } } });
      case 'commits/' + before:
        return ok({ sha: before, commit: { tree: { sha: candidateTree } } });
      case 'commits/' + tag:
        return ok({ sha: candidate });
      case 'compare/' + candidate + '...' + sha:
        return ok({ merge_base_commit: { sha: options.backMergeMissingTag ? head : candidate } });
      case 'commits/' + candidate:
        assert.ok(evalData);
        return ok({ sha: candidate, commit: { tree: { sha: candidateTree } } });
      case 'git/trees/' + liveTree + '?recursive=1':
        return evalData
          ? ok(evalData.getTree(liveTree, sha))
          : ok({
              sha: liveTree,
              truncated: false,
              tree: [
                {
                  path: 'src/cli.mts',
                  type: 'blob',
                  mode: '100644',
                  sha: options.branchDrift ? head : candidate
                }
              ]
            });
      case 'git/trees/' + candidateTree + '?recursive=1':
        return evalData
          ? ok(evalData.getTree(candidateTree, candidate))
          : ok({
              sha: candidateTree,
              truncated: Boolean(options.branchTruncated),
              tree: [{ path: 'src/cli.mts', type: 'blob', mode: '100644', sha: candidate }]
            });
      case 'commits/' + sha + '/pulls':
        return ok(options.direct ? [] : [{ merge_commit_sha: sha, number: 99 }]);
      case 'pulls/99':
        return ok(event);
      case 'contents/.github/release.json?ref=' + sha:
        return file({
          publish: true,
          version: '1.1.18',
          notes,
          ...(evalData ? { evalGate: evalData.evalGate } : {}),
          ...(branch !== 'main' ? { candidateSha: before } : {}),
          ...options.intent
        });
      case 'contents/' + planPath + '?ref=' + before:
        return options.eval.missingPlan ? { ok: false, status: 404 } : file(evalData.plan);
      case 'contents/' + planPath + '?ref=' + sha:
        return file({
          ...evalData.plan,
          ...(options.eval.changedPlan ? { version: '1.1.19' } : {})
        });
      case 'contents/' + receiptPath + '?ref=' + head:
        return file({ ...evalData.receipt, ...(options.eval.headReceipt ?? {}) });
      case 'contents/' + receiptPath + '?ref=' + sha:
        if (options.eval.missingReceipt) return { ok: false, status: 404 };
        return file(options.eval.oversized ? 'x'.repeat(32769) : evalData.receipt);
      case 'contents/.github/release.json?ref=' + before:
        return file(options.previousIntent);
      case 'contents/package.json?ref=' + sha:
        return file({ version: '1.1.18' });
      case 'contents/package.json?ref=' + before:
        return file({ version: options.oldVersion ?? '1.1.17' });
      case 'contents/package.json?ref=' + candidate:
        return file({
          version: '1.1.17',
          ...(options.eval.changedPackage ? { scripts: { start: 'node changed.mjs' } } : {})
        });
      case 'contents/package-lock.json?ref=' + sha:
        return file({
          version: options.lockVersion ?? '1.1.18',
          packages: { '': { version: options.lockRoot ?? '1.1.18' } }
        });
      case 'contents/package-lock.json?ref=' + candidate:
        return file({
          version: '1.1.17',
          packages: {
            '': { version: '1.1.17' },
            ...(options.eval.changedLock ? { 'node_modules/changed': { version: '1.0.0' } } : {})
          }
        });
      case 'git/ref/heads/' + branch:
        return ok({ object: { sha: ++reads === options.moved ? head : sha } });
      case 'git/ref/tags/' + tag:
        return ref ? ok({ ref: 'refs/tags/' + tag, object: ref }) : { ok: false, status: 404 };
      case 'git/tags/' + head:
        return ok({ object: { type: 'commit', sha } });
      case 'releases?per_page=100&page=1':
        return ok(releases);
      case 'releases/latest':
        return ok({ tag_name: options.latest ?? 'v1.1.17' });
      case 'releases/tags/' + tag:
        return ok(releases[0]);
      default:
        throw new Error('Unexpected REST operation: ' + path);
    }
  }
  const run = async () => {
    const stop = Symbol();
    const process = {
      env: {
        GITHUB_SHA: sha,
        GITHUB_REF: 'refs/heads/' + branch,
        BEFORE: before,
        GITHUB_TOKEN: 'fake',
        GITHUB_REPOSITORY: repo,
        GITHUB_REPOSITORY_ID: String(repositoryId),
        GITHUB_REPOSITORY_OWNER: owner,
        ...options.context
      },
      exit: () => {
        throw stop;
      }
    };
    try {
      await runInNewContext('(async () => {' + source + '})()', {
        assert,
        process,
        fetch,
        createHash,
        isDeepStrictEqual,
        console: { log() {} },
        AbortSignal,
        Buffer,
        URL,
        execFileSync,
        mkdtempSync,
        rmSync,
        writeFileSync,
        tmpdir,
        join
      });
    } catch (error) {
      if (error !== stop) throw error;
    }
  };
  return { posts, requests, run, assets, currentRelease: () => releases[0] };
}

test('fixed repository can publish under either approved canonical slug', async () => {
  for (const repo of [originalRepo, renamedRepo]) {
    const f = fixture({ repo });
    await f.run();
    assert.equal(f.requests[0], 'https://api.github.com/repos/' + repo);
    assert.deepEqual(f.posts, ['git/refs', 'releases']);
    assert.ok(f.requests.every((url) => !/eval-release|git\/trees/.test(url)));
  }
});

test('refuse invalid repository context before any API request', async () => {
  for (const context of [
    { GITHUB_REPOSITORY_ID: '1' },
    { GITHUB_REPOSITORY_ID: undefined },
    { GITHUB_REPOSITORY_OWNER: 'other' },
    { GITHUB_REPOSITORY: 'other/fundlix' },
    { GITHUB_REPOSITORY: 'hpoenixf/etf-agent' },
    { GITHUB_REPOSITORY: undefined }
  ]) {
    const f = fixture({ context });
    await assert.rejects(f.run(), /Wrong push repository/);
    assert.deepEqual(f.requests, []);
  }
});

test('refuse a renamed API target with a different identity or a redirect', async () => {
  for (const options of [
    { apiRepository: { id: 1 } },
    { apiRepository: { full_name: originalRepo } },
    { apiRepository: { owner: { login: 'other' } } },
    { redirect: true }
  ]) {
    const f = fixture({ repo: renamedRepo, ...options });
    await assert.rejects(
      f.run(),
      options.redirect ? /redirect rejected/ : /Unexpected repository identity at API target/
    );
    assert.deepEqual(f.requests, ['https://api.github.com/repos/' + renamedRepo]);
    assert.deepEqual(f.posts, []);
  }
});

test('both pull request sides must match the current repository identity after rename', async () => {
  for (const repo of [
    { ...repository(renamedRepo), id: 1 },
    { ...repository(renamedRepo), owner: { login: 'other' } },
    repository(originalRepo),
    null
  ]) {
    for (const pr of [{ base: { ref: 'main', repo } }, { head: { sha: head, repo } }]) {
      const f = fixture({ repo: renamedRepo, pr });
      await assert.rejects(f.run(), /Expected owner-approved merge/);
      assert.deepEqual(f.posts, []);
    }
  }
});

test('ordinary merge carrying an old intent never writes', async () => {
  const f = fixture({ previous: sha });
  await f.run();
  assert.deepEqual(f.posts, []);
});

test('reject direct push, changed approval, fork, wrong owner, bad version, stale target and conflicting records', async () => {
  for (const options of [
    { direct: true },
    { approved: before },
    { workflowChange: true },
    { pr: { merged: false } },
    { pr: { merge_commit_sha: head } },
    { pr: { merged_by: { login: 'other' } } },
    { pr: { head: { sha: head, repo: { full_name: 'other/fork' } } } },
    { intent: { notes: ' ' } },
    { intent: { publish: false } },
    { intent: { version: '1.1.18-beta' } },
    { intent: { version: '1.1.19' } },
    { oldVersion: '1.1.18' },
    { oldVersion: '1.1.19' },
    { lockVersion: '1.1.17' },
    { lockRoot: '1.1.17' },
    { latest: 'v1.1.19' },
    { moved: 1 },
    { tag: { type: 'commit', sha: head } },
    { releases: [release] },
    { tag: { type: 'commit', sha }, releases: [{ ...release, draft: true }] },
    { tag: { type: 'commit', sha }, releases: [{ ...release, body: 'other' }] },
    { tag: { type: 'commit', sha: head }, releases: [{ ...release, target_commitish: sha }] }
  ]) {
    const f = fixture(options);
    await assert.rejects(f.run(), { name: 'AssertionError' });
    assert.deepEqual(f.posts, []);
  }
});

test('recover an unpublished version from a fresh approved intent without rebumping', async () => {
  const approvedEarlier = {
    oldVersion: '1.1.18',
    previousIntent: { publish: true, version: '1.1.18' }
  };
  const valid = fixture(approvedEarlier);
  await valid.run();
  await valid.run();
  assert.deepEqual(valid.posts, ['git/refs', 'releases']);
  for (const change of [
    { previous: sha },
    { previousIntent: { publish: false, version: '1.1.18' } },
    { previousIntent: { publish: true, version: '1.1.17' } },
    { latest: 'v1.1.18' },
    { latest: 'v1.1.19' },
    { tag: { type: 'commit', sha: head } },
    { releases: [release] },
    { lockRoot: '1.1.17' },
    { approved: before },
    { workflowChange: true }
  ]) {
    const f = fixture({ ...approvedEarlier, ...change });
    if (change.previous === sha) await f.run();
    else await assert.rejects(f.run(), { name: 'AssertionError' });
    assert.deepEqual(f.posts, []);
  }
});

test('publish once with verbatim notes, reconcile lost acknowledgements, never retag', async () => {
  for (const options of [
    {},
    { unknown: true },
    { tag: { type: 'commit', sha } },
    { tag: { type: 'tag', sha: head } }
  ]) {
    const f = fixture(options);
    await f.run();
    await f.run();
    assert.deepEqual(f.posts, options.tag ? ['releases'] : ['git/refs', 'releases']);
  }
});

test('tag rules, main advancing mid-write and unknown publication stop without blind retry', async () => {
  for (const [options, pattern] of [
    [{ denied: 'git/refs' }, /HTTP 403/],
    [{ moved: 2 }, /Superseded release branch; review partial tag .* manually/],
    [{ unknown: true, noCommit: true }, /lost response/]
  ]) {
    const f = fixture(options);
    await assert.rejects(f.run(), pattern);
    assert.deepEqual(f.posts, options.unknown ? ['git/refs', 'releases'] : ['git/refs']);
  }
});

test('explicit Eval gate admits nine of ten v2 originals for an equivalent merged source', async () => {
  const f = fixture({ eval: {} });
  await f.run();
  await f.run();
  assert.deepEqual(f.posts, ['git/refs', 'releases']);
  assert.ok(f.requests.some((url) => url.endsWith(planPath + '?ref=' + before)));
  assert.ok(f.requests.some((url) => url.endsWith('git/trees/' + liveTree + '?recursive=1')));
  assert.ok(f.requests.some((url) => url.endsWith('git/trees/' + candidateTree + '?recursive=1')));
});

test('Eval fails closed on off-spec or unapproved evidence before making any publishing writes', async () => {
  const variants = [
    [{ passes: 8 }, /fewer than nine/],
    [{ missingPlan: true }, /plan.json.*HTTP 404/],
    [{ missingReceipt: true }, /receipt.json.*HTTP 404/],
    [{ oversized: true }, /File too large/],
    [{ headReceipt: { source: 'synthetic-demo' } }, /differs from the approved/],
    [{ receipt: { source: 'synthetic-demo' } }, /not ten originals/],
    [{ receipt: { results: [] } }, /not ten originals/],
    [{ receipt: { planSha256: 'f'.repeat(64) } }, /not ten originals/],
    [{ plan: { version: '1.1.17' } }, /unsupported pre-registered v2/],
    [
      { plan: { evalCommit: '835f25606173fb33803b2909d09a762d53244f2b' } },
      /unsupported pre-registered v2/
    ],
    [{ plan: { casebookSha256: 'f'.repeat(64) } }, /unsupported pre-registered v2/],
    [
      {
        editResults: (r) => {
          r[1].caseId = r[0].caseId;
        }
      },
      /duplicate/
    ],
    [
      {
        editResults: (r) => {
          r[1].runCommitment = r[0].runCommitment;
        }
      },
      /duplicate/
    ],
    [
      {
        editResults: (r) => {
          delete r[1].originalAnswerCommitment;
        }
      },
      /uncommitted original/
    ],
    [
      {
        editResults: (r) => {
          r[1].originalAnswerCommitment = '0'.repeat(64);
        }
      },
      /uncommitted original/
    ],
    [
      {
        editResults: (r) => {
          r[1].originalAnswer = 'do not publish raw answers';
        }
      },
      /uncommitted original/
    ],
    [{ intent: { receiptSha256: 'e'.repeat(64) } }, /differs from the approved/],
    [{ changedPlan: true }, /plan changed in the release merge/],
    [{ plan: { candidateSha: candidate + '\n' } }, /unsupported pre-registered v2/],
    [
      {
        editResults: (r) => {
          r[1].runCommitment = r[0].runCommitment + '\n';
        }
      },
      /uncommitted original/
    ],
    [{ truncated: true }, /incomplete source tree/],
    [{ symlinkPackage: true }, /non-regular package metadata/],
    [{ changeSource: true }, /execution inputs differ/],
    [{ extraWrite: true }, /execution inputs differ/],
    [{ changedPackage: true }, /execution inputs differ/],
    [{ changedLock: true }, /execution inputs differ/]
  ];
  for (const [evalOptions, pattern] of variants) {
    const f = fixture({ eval: evalOptions });
    await assert.rejects(f.run(), pattern);
    assert.deepEqual(f.posts, []);
  }
});

test('invalid opt-in cannot be mistaken for legacy, and recovery cannot drop an enabled gate', async () => {
  for (const evalGate of [false, null, {}, { receiptSha256: 'short' }]) {
    const f = fixture({ intent: { evalGate } });
    await assert.rejects(f.run(), /expected a SHA-256 pinned receipt/);
    assert.deepEqual(f.posts, []);
  }
  const f = fixture({
    oldVersion: '1.1.18',
    previousIntent: { publish: true, version: '1.1.18', evalGate: {} }
  });
  await assert.rejects(f.run(), /Do not remove the Eval gate/);
  assert.deepEqual(f.posts, []);
});

test('isolated release publishes only the Stage-tested first parent with unchanged files', async () => {
  const base = { branch: 'release/1.1.18', oldVersion: '1.1.18' };
  const passed = fixture(base);
  await passed.run();
  assert.deepEqual(passed.posts, ['git/refs', 'releases']);
  for (const options of [
    { intent: { candidateSha: candidate } },
    { branch: 'release/1.1.19' },
    { branchDrift: true },
    { branchReadmeDrift: true },
    { branchTruncated: true },
    { moved: 1 },
    { workflowChange: true },
    { oldVersion: '1.1.17' }
  ]) {
    const f = fixture({ ...base, ...options });
    await assert.rejects(f.run());
    assert.deepEqual(f.posts, []);
  }
});

test('main back-merge never republishes a release and requires its published tag as an ancestor', async () => {
  const base = { intent: { candidateSha: before }, releases: [release], workflowChange: true };
  const valid = fixture(base);
  await valid.run();
  assert.deepEqual(valid.posts, []);
  for (const options of [
    { backMergeMissingTag: true },
    { releases: [{ ...release, draft: true }] }
  ]) {
    const f = fixture({ ...base, ...options });
    await assert.rejects(f.run());
    assert.deepEqual(f.posts, []);
  }
});

const bundleName = 'fundlix-linux-x64.tar.gz';
const checksumsName = 'SHA256SUMS';
const candidateBlobUrl = 'https://resultsreceiver.blob.core.windows.net/fixture/exact';
const mockAsset = (name, bytes, fields) => ({
  name,
  state: 'uploaded',
  digest: 'sha256:' + digest(bytes),
  size: bytes.length,
  ...fields
});

function deploymentFixture(options = {}) {
  const stableBranch = 'release/1.1.18';
  // A provider-free gzip fixture, never executed or expanded by the publisher.
  const archive = gzipSync(Buffer.from('synthetic candidate archive'));
  const sha256 = digest(archive);
  const checksum = Buffer.from(sha256 + '  ' + bundleName + '\n');
  const files = new Map([
    [bundleName, options.changedBundle ? gzipSync(Buffer.from('different bytes')) : archive],
    [checksumsName, options.badChecksum ? Buffer.from('wrong checksum\n') : checksum]
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'fundlix-publisher-test-'));
  let zip;
  try {
    for (const [name, bytes] of files) writeFileSync(join(dir, name), bytes);
    const inputs = [...files.keys()];
    if (options.extraEntry) {
      writeFileSync(join(dir, 'unexpected.txt'), options.extraEntry);
      inputs.push('unexpected.txt');
    }
    execFileSync('zip', ['-q', '-0', 'candidate.zip', ...inputs], { cwd: dir });
    zip = readFileSync(join(dir, 'candidate.zip'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const artifact = {
    id: 72,
    name: 'fundlix-release-linux-x64-' + before,
    expired: false,
    size_in_bytes: zip.length,
    digest: 'sha256:' + digest(zip),
    workflow_run: {
      id: 74,
      repository_id: repositoryId,
      head_repository_id: repositoryId,
      head_branch: stableBranch,
      head_sha: before
    },
    ...options.artifact
  };
  const run = {
    id: 74,
    workflow_id: 73,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    repository: { id: repositoryId },
    head_repository: { id: repositoryId },
    head_branch: stableBranch,
    head_sha: before,
    ...options.run
  };
  return {
    branch: stableBranch,
    oldVersion: '1.1.18',
    intent: { deploymentAsset: { artifactId: 72, sha256 } },
    deployment: { ...options, files, zip, artifact, run }
  };
}

test('promote one verified Stage ZIP with byte-identical release assets', async () => {
  const options = deploymentFixture({ lostAsset: bundleName, lostPublish: true });
  const f = fixture(options);
  await f.run();
  assert.deepEqual(f.posts, [
    'git/refs',
    'releases',
    'asset:' + bundleName,
    'asset:' + checksumsName,
    'publish-draft'
  ]);
  assert.equal(f.currentRelease().draft, false);
  assert.deepEqual(
    f.assets,
    [...options.deployment.files].map(([name, bytes]) => mockAsset(name, bytes))
  );
  const stable = fixture({
    ...options,
    tag: { type: 'commit', sha },
    releases: [f.currentRelease()],
    deployment: { ...options.deployment, assets: f.assets, denyRead: true }
  });
  await stable.run();
  assert.deepEqual(stable.posts, []);
  assert.ok(stable.requests.every((url) => !url.includes('/actions/')));
  const backMerge = fixture({
    ...options,
    branch: 'main',
    intent: { ...options.intent, candidateSha: before },
    releases: [f.currentRelease()],
    deployment: { ...options.deployment, assets: f.assets, denyRead: true }
  });
  await backMerge.run();
  assert.deepEqual(backMerge.posts, []);
  assert.ok(backMerge.requests.every((url) => !url.includes('/actions/')));
});

test('resume missing draft assets without overwriting conflicting assets', async () => {
  const options = deploymentFixture({ denyAsset: checksumsName });
  const f = fixture(options);
  await assert.rejects(f.run(), /upload failed: HTTP 403/);
  assert.equal(f.currentRelease().draft, true);
  assert.deepEqual(
    f.assets.map((asset) => asset.name),
    [bundleName]
  );
  assert.ok(!f.posts.includes('publish-draft'));
  const resume = {
    ...options,
    tag: { type: 'commit', sha },
    releases: [f.currentRelease()],
    deployment: { ...options.deployment, denyAsset: undefined }
  };
  const recovered = fixture({
    ...resume,
    deployment: { ...resume.deployment, assets: f.assets }
  });
  await recovered.run();
  assert.deepEqual(recovered.posts, ['asset:' + checksumsName, 'publish-draft']);
  const conflict = fixture({
    ...resume,
    deployment: {
      ...resume.deployment,
      assets: [mockAsset(bundleName, Buffer.from('another bundle'))]
    }
  });
  await assert.rejects(conflict.run(), /never overwrite/);
  assert.deepEqual(conflict.posts, []);
});

test('unapproved or invalid artifact input causes zero writes', async () => {
  const variants = [
    [{ denyRead: true }, /HTTP 403/],
    [{ artifact: { expired: true } }, /Not the approved candidate artifact/],
    [{ run: { workflow_id: 75 } }, /successful Stage packaging/],
    [{ run: { event: 'pull_request' } }, /successful Stage packaging/],
    [{ run: { head_sha: candidate } }, /successful Stage packaging/],
    [
      { redirect: 'https://not-github.example.invalid/fixture' },
      /Unexpected candidate download host/
    ],
    [{ artifact: { size_in_bytes: 1 } }, /byte bound/],
    [{ artifact: { digest: 'sha256:' + 'a'.repeat(64) } }, /ZIP digest mismatch/],
    [{ extraEntry: 'not part of this asset' }, /only the fixed bundle/],
    [{ badChecksum: true }, /checksum differs from Stage/],
    [{ changedBundle: true }, /bundle differs from Stage/]
  ];
  for (const [options, reason] of variants) {
    const f = fixture(deploymentFixture(options));
    await assert.rejects(f.run(), reason);
    assert.deepEqual(f.posts, []);
  }
  const f = fixture({
    ...deploymentFixture(),
    intent: { deploymentAsset: { artifactId: '72', sha256: '0'.repeat(64) } }
  });
  await assert.rejects(f.run(), /Invalid deployment asset intent/);
  assert.deepEqual(f.posts, []);
});

test('a stable release missing an approved asset is never mutated or back-merged', async () => {
  const options = deploymentFixture();
  const incomplete = {
    ...options,
    tag: { type: 'commit', sha },
    releases: [{ ...release, id: 71 }],
    deployment: { ...options.deployment, denyRead: true }
  };
  const failed = fixture(incomplete);
  await assert.rejects(failed.run(), /Release assets are incomplete/);
  assert.deepEqual(failed.posts, []);
  const backMerge = fixture({
    ...incomplete,
    branch: 'main',
    intent: { ...incomplete.intent, candidateSha: before }
  });
  await assert.rejects(backMerge.run(), /Release assets are incomplete/);
  assert.deepEqual(backMerge.posts, []);
});
