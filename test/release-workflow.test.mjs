import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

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

test('only main intent pushes, four same-commit checks and mandatory Eval, isolated writer', () => {
  assert.match(
    yaml,
    /on:\n  push:\n    branches: \[main\]\n    paths: \['\.github\/release\.json'\]/
  );
  assert.doesNotMatch(yaml, /^  (pull_request.*|workflow_.*|release|create):/m);
  assert.match(yaml, /needs: \[verify, quickstart, postgres, memory, eval_qualification\]/);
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
  const reader = yaml.split('  eval_qualification:\n')[1].split('  publish:\n')[0];
  assert.match(reader, /permissions:\n      contents: read\n      pull-requests: read/);
  assert.doesNotMatch(reader, /FUNDLIX_EVAL_(NATIVE_)?PUBLIC_KEY/);
  assert.match(reader, /github\.sha == github\.event\.after/);
  assert.match(reader, /ref: \$\{\{ github\.event\.before \}\}/);
  assert.match(reader, /persist-credentials: false/);
  assert.match(reader, /run: node scripts\/eval-release-gate-ci\.mjs/);
  assert.doesNotMatch(
    reader,
    /contents: write|id-token: write|continue-on-error:|secrets: inherit/
  );
  assert.match(yaml.split('  publish:\n')[1], /needs\.eval_qualification\.result == 'success'/);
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
  assert.match(writer, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  assert.match(writer, /github\.sha == github\.event\.after && !github\.event\.forced/);
  assert.match(writer, /!github\.event\.created && !github\.event\.deleted/);
  assert.match(writer, /contents: write/);
  assert.doesNotMatch(writer, /uses:|npm |secrets\.|workflow_dispatch/);
  assert.doesNotMatch(writer.split('run: |')[1], /\$\{\{/);
});

test('native macOS verifies the same release-intent push independently', () => {
  const portable = workflow('quickstart');
  const macos = workflow('macos-release-verification');
  const pushTrigger = "  push:\n    branches: [main]\n    paths: ['.github/release.json']";
  assert.ok(yaml.includes(pushTrigger));
  assert.ok(macos.includes(pushTrigger));
  assert.doesNotMatch(yaml, /macos-release-verification|macos-latest|macos-15/);
  assert.doesNotMatch(portable, /macos-latest|macos-15|macos-storage-root/);
  const nodeLanes = [...portable.matchAll(/os: ubuntu-latest\n\s+node: '([0-9.]+)'/g)].map(
    (entry) => entry[1]
  );
  assert.deepEqual(nodeLanes, ['22.23.2', '24.12.0', '26.8.1', '26.11.1']);
  assert.match(portable, /node: '26\.11\.1'\n\s+release: true/);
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

// Execute the inline writer itself, not a second implementation of the policy.
const source = yaml
  .split("<<'NODE'\n")[1]
  .split('\n          NODE\n')[0]
  .replace("import assert from 'node:assert/strict';", '');
const repository = (full_name) => ({ id: repositoryId, full_name, owner: { login: owner } });
function fixture(options = {}) {
  const posts = [];
  const requests = [];
  const repo = options.repo ?? originalRepo;
  const event = {
    merged: true,
    merged_by: { login: owner },
    merge_commit_sha: sha,
    base: { ref: 'main', repo: repository(repo) },
    head: { sha: head, repo: repository(repo) },
    ...options.pr
  };
  let ref = options.tag;
  let releases = options.releases ?? [];
  let reads = 0;
  async function fetch(url, init) {
    requests.push(url);
    const base = 'https://api.github.com/repos/' + repo;
    assert.ok(url === base || url.startsWith(base + '/'));
    assert.equal(init.headers.Authorization, 'Bearer fake');
    assert.equal(init.redirect, 'error');
    const path = url.slice(base.length + 1);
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
        content: Buffer.from(JSON.stringify(value)).toString('base64')
      });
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
        assert.equal(body.draft, false);
        if (!options.noCommit)
          releases = [{ ...body, target_commitish: 'main', published_at: '2026-12-15T00:00:00Z' }];
      }
      if (options.unknown) throw new Error('lost response');
      return ok({});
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
      case 'commits/' + sha:
        return ok({ sha, parents: [{ sha: before }] });
      case 'commits/' + sha + '/pulls':
        return ok(options.direct ? [] : [{ merge_commit_sha: sha, number: 99 }]);
      case 'pulls/99':
        return ok(event);
      case 'contents/.github/release.json?ref=' + sha:
        return file({ publish: true, version: '1.1.18', notes, ...options.intent });
      case 'contents/.github/release.json?ref=' + before:
        return file(options.previousIntent);
      case 'contents/package.json?ref=' + sha:
        return file({ version: '1.1.18' });
      case 'contents/package.json?ref=' + before:
        return file({ version: options.oldVersion ?? '1.1.17' });
      case 'contents/package-lock.json?ref=' + sha:
        return file({
          version: options.lockVersion ?? '1.1.18',
          packages: { '': { version: options.lockRoot ?? '1.1.18' } }
        });
      case 'git/ref/heads/main':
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
        AbortSignal,
        Buffer
      });
    } catch (error) {
      if (error !== stop) throw error;
    }
  };
  return { posts, requests, run };
}

test('fixed repository can publish under either approved canonical slug', async () => {
  for (const repo of [originalRepo, renamedRepo]) {
    const f = fixture({ repo });
    await f.run();
    assert.equal(f.requests[0], 'https://api.github.com/repos/' + repo);
    assert.deepEqual(f.posts, ['git/refs', 'releases']);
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
    [{ moved: 2 }, /Superseded main; review partial tag .* manually/],
    [{ unknown: true, noCommit: true }, /lost response/]
  ]) {
    const f = fixture(options);
    await assert.rejects(f.run(), pattern);
    assert.deepEqual(f.posts, options.unknown ? ['git/refs', 'releases'] : ['git/refs']);
  }
});
