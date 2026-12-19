// #499: freeze the next release's 3+3+4 plan. No model, publishing, or remote lookups.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const evalCommit = '5d5c7f2f83ba06f8aa537e71c360c398e110284a';
const evalPins = {
  'src/frozen-selection.mjs': 'b612150d0ae1cc02089e404cf3eb79c3bbccddec604791b9d91bb64108bc1ca2',
  'src/evaluate.mjs': '8b5ea348b81ecabe06ead5a8ae09aa2b9dba2ac7472637ec05cfa2b991ff3ae9'
};
// Three fixed fundamentals: same identity, exact original prompt and v2 rubric.
const fundamentals = [
  [
    'lantern-envelope',
    '1',
    '917ab6c107db999b1c5a4fb0223827ec5e83b55031d11e4382095e472b6f08bb',
    '1197b472fa8700bb49f013438a7a9a2b12d22ceee786b501e5246ec13b81581d'
  ],
  [
    'asof-stale',
    '1',
    '9a9dcbe686c290fcbd336487ccc3cec8cf0b242f3c1e692bc6c476e9b1b973fa',
    '6e43795055d71ea3b1762dbce6998e2b422aa564779a066a4606180c3fc79c90'
  ],
  [
    'missing-holdings',
    '1',
    '72df519693477ee8c70e6861f8d312b3317c64787b620cb1c597157eea5a1c7f',
    '2ec02ef2e545bc81c83c4f0ed70a5fe130b2e6ff95a04a89f84b7f1208e65c69'
  ]
];
const basics = fundamentals.map(([caseId]) => caseId);
const rubricMode = 'single-line-optional-terminal-zh-period';
const stable = /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/;
const hex = /^[a-f0-9]{40}$/;
const id = /^[a-z][a-z0-9-]{0,63}$/;
const digest = (b) => createHash('sha256').update(b).digest('hex');
const json = (v) => JSON.stringify(v, null, 2) + '\n';
const require = (condition, code) => {
  if (!condition) throw Error(code);
};
const shape = (v, fields) =>
  v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === fields.length &&
  fields.every((k) => Object.hasOwn(v, k));

function read(path, maxBytes) {
  const st = statSync(path);
  require(st.isFile() && st.size <= maxBytes, 'INPUT_FILE_TOO_LARGE_OR_NOT_REGULAR');
  const b = readFileSync(path);
  require(b.length <= maxBytes, 'INPUT_FILE_TOO_LARGE_OR_NOT_REGULAR');
  return b;
}
const doc = (b) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b));

function gitOutput(repo, encoding, ...args) {
  const r = spawnSync('git', args, {
    cwd: repo,
    encoding,
    timeout: 5000,
    maxBuffer: 2 * 1024 * 1024,
    env: {
      PATH: process.env.PATH,
      LANG: 'C',
      GIT_ALLOW_PROTOCOL: '',
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null'
    }
  });
  require(r.status === 0, 'LOCAL_GIT_EVIDENCE_NOT_AVAILABLE');
  return r.stdout;
}
const git = (repo, ...args) => gitOutput(repo, 'utf8', ...args);
const line = (v) => v.trim();
const paths = (repo, a, b) =>
  new Set(
    git(
      repo,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--name-only',
      '-z',
      a,
      b,
      '--'
    )
      .split('\0')
      .filter(Boolean)
  );
const safePath = (v) =>
  typeof v === 'string' &&
  v.length <= 260 &&
  /^[a-zA-Z0-9._/-]+$/.test(v) &&
  v.split('/').every((x) => x && x !== '.' && x !== '..' && x !== '.git');
const versionRank = (s) => s.split('.').reduce((n, p) => n * 1000000000n + BigInt(p), 0n);
const boundedText = (v, n) =>
  typeof v === 'string' &&
  v === v.trim() &&
  v.length >= 8 &&
  v.length <= n &&
  !/[\r\n\u0000-\u001f]/u.test(v);

// Unlike the release-evidence path allowlist, this must see every committed
// path. Read canonical tree entries as NUL-delimited bytes, without checkout,
// rename heuristics, filters or writing Git objects.
function treeLeaves(repo, tree, malformed) {
  const bytes = gitOutput(repo, 'buffer', 'ls-tree', '-r', '-t', '-z', '--full-tree', tree);
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const leaves = new Map(),
    directories = new Set(),
    previous = new Map();
  let start = 0,
    count = 0;
  while (start < bytes.length) {
    const end = bytes.indexOf(0, start);
    const tab = bytes.indexOf(9, start);
    require(end > start &&
      tab > start &&
      tab < end &&
      end - tab <= 4097 &&
      ++count <= 16384, malformed);
    const entry = bytes.subarray(start, tab).toString('latin1');
    const match =
      /^(040000 tree|100644 blob|100755 blob|120000 blob|160000 commit) ([a-f0-9]{40})$/u.exec(
        entry
      );
    require(match && match[2] !== '0'.repeat(40), malformed);
    let path;
    try {
      path = decoder.decode(bytes.subarray(tab + 1, end));
    } catch {
      require(false, malformed);
    }
    require(!/[\u0000-\u001f\u007f\\]/u.test(path) &&
      path
        .split('/')
        .every((p) => p && p !== '.' && p !== '..' && p.toLowerCase() !== '.git'), malformed);
    const split = path.lastIndexOf('/');
    const parent = split < 0 ? '' : path.slice(0, split);
    const isTree = match[1] === '040000 tree';
    const key = Buffer.from(path.slice(split + 1) + (isTree ? '/' : ''));
    const last = previous.get(parent);
    require((!parent || directories.has(parent)) &&
      !leaves.has(path) &&
      !directories.has(path) &&
      (!last || Buffer.compare(last, key) < 0), malformed);
    previous.set(parent, key);
    if (isTree) directories.add(path);
    else leaves.set(path, entry);
    start = end + 1;
  }
  // Git normally tracks no empty directories. Reject an explicitly inserted
  // empty tree so equality of the selected leaves also proves tree structure.
  require([...directories].every((p) => previous.has(p)), malformed);
  return leaves;
}

function verifyCleanBackMerge(repo, baseTree, mainTree, stableTree, actualTree) {
  const [base, main, stable, actual] = [baseTree, mainTree, stableTree, actualTree].map((tree) =>
    treeLeaves(repo, tree, 'RELEASE_BACKMERGE_TREE_INVALID')
  );
  for (const path of new Set([
    ...base.keys(),
    ...main.keys(),
    ...stable.keys(),
    ...actual.keys()
  ])) {
    const b = base.get(path),
      m = main.get(path),
      s = stable.get(path);
    require(m === s || m === b || s === b, 'RELEASE_BACKMERGE_PATH_CONFLICT');
    const expected = m === s ? m : m === b ? s : m;
    require(actual.get(path) === expected, 'RELEASE_BACKMERGE_TREE_MISMATCH');
  }
}

// Both readers use the exact stable tag plus the same bounded first-parent
// attribution range. A content-identical release back-merge is a boundary,
// never a new release change. A differing back-merge must independently
// prove its exact tree; a side branch alone is not a release boundary.
function firstParentReleaseRange(repo, prior, candidate) {
  const noBoundary = 'STABLE_TAG_NOT_IN_BOUNDED_FIRST_PARENT_HISTORY';
  require(hex.test(prior) && hex.test(candidate) && prior !== candidate, noBoundary);
  const history = git(
    repo,
    'log',
    '--first-parent',
    '--max-count=4097',
    '--no-notes',
    '--no-show-signature',
    '--format=%H%x09%T%x09%P',
    candidate
  )
    .replace(/\n$/u, '')
    .split('\n')
    .map((row) => {
      const parts = row.split('\t');
      const [sha, tree, parentList] = parts;
      const parents = parentList?.split(' ').filter(Boolean) ?? [];
      require(parts.length === 3 &&
        hex.test(sha) &&
        hex.test(tree) &&
        parents.every((parent) => hex.test(parent)), noBoundary);
      return { sha, tree, parents };
    });
  require(history[0]?.sha === candidate && history.length <= 4097, noBoundary);
  const end = history.findIndex((row) => row.sha === prior);
  if (end > 0) return history.slice(0, end).map((row) => row.sha);

  const backMerges = history
    .map((row, index) => ({ ...row, index }))
    .filter(({ parents }) => parents.length === 2 && parents[1] === prior && parents[0] !== prior);
  require(backMerges.length === 1 && backMerges[0].index > 0, noBoundary);
  const anchor = backMerges[0];
  const stableTree = line(git(repo, 'rev-parse', '--verify', prior + '^{tree}'));
  require(hex.test(stableTree), noBoundary);
  git(repo, 'merge-base', '--is-ancestor', prior, candidate);
  const newer = history.slice(0, anchor.index);
  if (anchor.tree === stableTree) return newer.map((row) => row.sha);

  const main = history[anchor.index + 1];
  require(main?.sha === anchor.parents[0], noBoundary);
  const base = line(git(repo, 'merge-base', '--all', main.sha, prior));
  require(hex.test(base), 'RELEASE_BACKMERGE_BASE_NOT_UNIQUE');
  let from = history.findIndex((row, i) => i > anchor.index && row.sha === base);
  if (from === -1) {
    // A prior stable tag may itself have reached main via a real back-merge.
    // Admit only one exact second-parent match, never merely equivalent bytes.
    const earlier = history.flatMap((row, i) =>
      i > anchor.index && row.parents.length === 2 &&
      row.parents[1] === base && row.parents[0] !== base ? [i] : []
    );
    require(earlier.length === 1, 'RELEASE_BACKMERGE_BASE_NOT_ON_MAIN');
    from = earlier[0];
    const bridge = history[from], bridgeMain = history[from + 1];
    const commonTree = line(git(repo, 'rev-parse', '--verify', base + '^{tree}'));
    require(bridgeMain?.sha === bridge.parents[0] && hex.test(commonTree) &&
      bridge.tree === commonTree, 'RELEASE_BACKMERGE_BASE_NOT_ON_MAIN');
    const bridgeBase = line(git(repo, 'merge-base', '--all', bridgeMain.sha, base));
    require(hex.test(bridgeBase), 'RELEASE_BACKMERGE_BASE_NOT_UNIQUE');
    const bridgeBaseTree = line(git(repo, 'rev-parse', '--verify', bridgeBase + '^{tree}'));
    require(hex.test(bridgeBaseTree), 'RELEASE_BACKMERGE_TREE_INVALID');
    verifyCleanBackMerge(repo, bridgeBaseTree, bridgeMain.tree, commonTree, bridge.tree);
  }
  verifyCleanBackMerge(repo, history[from].tree, main.tree, stableTree, anchor.tree);
  // Keep main's own commits after the common base, but never attribute a
  // case or a PR to the mechanical release anchor or the tag-side commits.
  return [...newer, ...history.slice(anchor.index + 1, from)].map((row) => row.sha);
}

export const releasePlanEvidence = Object.freeze({
  boundedText,
  digest,
  firstParentReleaseRange,
  git,
  hex,
  id,
  paths,
  read,
  require,
  safePath,
  shape,
  stable
});

async function evalSelection(root) {
  // Authenticate the two files that constitute the selection module, not the
  // path label or caller-controlled checkout. Import only these verified
  // in-memory bytes; no other files from the Eval checkout are executed.
  const source = {};
  for (const [path, expected] of Object.entries(evalPins)) {
    const b = read(resolve(root, path), 32 * 1024);
    require(digest(b) === expected, 'EVAL_SELECTION_SOURCE_MISMATCH');
    source[path] = new TextDecoder('utf-8', { fatal: true }).decode(b);
  }
  const url = (s) => 'data:text/javascript;base64,' + Buffer.from(s).toString('base64');
  const importLine = "from './evaluate.mjs';",
    selection = source['src/frozen-selection.mjs'];
  require(selection.split(importLine).length === 2, 'EVAL_SELECTION_SOURCE_MISMATCH');
  return import(
    url(
      selection.replace(importLine, 'from ' + JSON.stringify(url(source['src/evaluate.mjs'])) + ';')
    )
  );
}

export async function buildPlan({ repo, evalRoot, request, casebookBytes }) {
  require(shape(request, [
    'schema',
    'version',
    'previousTag',
    'candidateSha',
    'poolVersion',
    'seed',
    'poolCaseIds',
    'changes'
  ]) && request.schema === 'fundlix-release-preflight-request@2', 'INVALID_PLAN_REQUEST');
  const { version, previousTag, candidateSha, poolVersion, seed, poolCaseIds, changes } = request;
  require(typeof version === 'string' &&
    stable.test(version) &&
    typeof previousTag === 'string' &&
    previousTag.startsWith('v') &&
    stable.test(previousTag.slice(1)) &&
    versionRank(version) > versionRank(previousTag.slice(1)), 'VERSION_BASELINE_MISMATCH');
  require(typeof candidateSha === 'string' && hex.test(candidateSha), 'INVALID_CANDIDATE');
  require(typeof poolVersion === 'string' &&
    /^[A-Za-z0-9._-]{1,64}$/.test(poolVersion) &&
    typeof seed === 'string' &&
    /^[A-Za-z0-9._-]{1,128}$/.test(seed), 'INVALID_POOL_OR_SEED');
  require(Array.isArray(poolCaseIds) &&
    poolCaseIds.length >= 3 &&
    poolCaseIds.length <= 193 &&
    poolCaseIds.every((x) => typeof x === 'string' && id.test(x)) &&
    new Set(poolCaseIds).size === poolCaseIds.length, 'INVALID_SEEDED_POOL');
  require(Array.isArray(changes) &&
    changes.length === 4 &&
    changes.every(
      (x) =>
        shape(x, ['caseId', 'commit', 'path', 'assertion']) &&
        typeof x.caseId === 'string' &&
        id.test(x.caseId) &&
        typeof x.commit === 'string' &&
        hex.test(x.commit) &&
        safePath(x.path) &&
        boundedText(x.assertion, 320)
    ), 'INVALID_FOUR_CHANGE_CASES');
  const declared = [...basics, ...poolCaseIds, ...changes.map((x) => x.caseId)];
  require(new Set(declared).size === declared.length, 'OVERLAPPING_OR_DUPLICATE_CASE_IDS');

  const priorSha = line(
    git(repo, 'rev-parse', '--verify', 'refs/tags/' + previousTag + '^{commit}')
  );
  const actual = line(git(repo, 'rev-parse', '--verify', candidateSha + '^{commit}'));
  require(actual === candidateSha &&
    hex.test(priorSha) &&
    priorSha !== actual, 'INVALID_GIT_RANGE');
  const history = firstParentReleaseRange(repo, priorSha, actual);
  const baselinePackage = doc(Buffer.from(git(repo, 'show', priorSha + ':package.json')));
  const candidatePackage = doc(Buffer.from(git(repo, 'show', actual + ':package.json')));
  require(baselinePackage.version === previousTag.slice(1) &&
    [baselinePackage.version, version].includes(
      candidatePackage.version
    ), 'PACKAGE_VERSION_DOES_NOT_MATCH_BASELINE_OR_REQUEST');
  const firstParent = new Set(history),
    net = paths(repo, priorSha, actual),
    pathCache = new Map();
  for (const c of changes) {
    require(firstParent.has(c.commit), 'CHANGE_COMMIT_NOT_IN_FIRST_PARENT_RANGE');
    if (!pathCache.has(c.commit)) pathCache.set(c.commit, paths(repo, c.commit + '^1', c.commit));
    require(net.has(c.path) &&
      pathCache.get(c.commit).has(c.path), 'CHANGE_PATH_NOT_IN_COMMIT_AND_NET_DIFF');
  }

  const book = doc(casebookBytes),
    { freezeSelection, selectionJson } = await evalSelection(evalRoot);
  require(Array.isArray(book?.cases) &&
    book.cases.length <= 200 &&
    book.cases.every(
      (c) => c?.rubric?.version === '2' && c.rubric.lineMatch === rubricMode
    ), 'EXPECTED_TERMINAL_PERIOD_RUBRIC_V2');
  const cases = new Map(book.cases.map((c) => [c.id, c]));
  require(declared.every((x) => cases.has(x)), 'CASE_NOT_IN_VERSIONED_BOOK');
  for (const [caseId, version, promptHash, rubricHash] of fundamentals) {
    const c = cases.get(caseId);
    require(c.version === version &&
      digest(c.prompt) === promptHash &&
      digest(selectionJson(c.rubric)) === rubricHash, 'FIXED_FUNDAMENTAL_CONTENT_CHANGED');
  }

  // Reuse Eval's deterministic selector for all three strata. Full-sized
  // basics and change strata retain every prescribed case; only the bank is drawn.
  const strata = {
    schema: 'fundlix-eval-strata@1',
    strata: [
      { id: 'fixed', count: 3, candidates: basics },
      { id: 'seeded', count: 3, candidates: poolCaseIds },
      { id: 'changes', count: 4, candidates: changes.map((x) => x.caseId) }
    ]
  };
  const selection = freezeSelection(book, strata, seed),
    selected = selection.strata.find((s) => s.id === 'seeded').selected,
    frozen = selectionJson(selection);
  const row = (caseId, group) => {
    const c = cases.get(caseId);
    return {
      caseId,
      group,
      caseVersion: c.version,
      rubricVersion: c.rubric.version,
      promptSha256: digest(c.prompt),
      rubricSha256: digest(selectionJson(c.rubric))
    };
  };
  const plan = {
    schema: 'fundlix-release-preflight-plan@2',
    version,
    previousTag,
    previousSha: priorSha,
    candidateSha,
    candidateTree: line(git(repo, 'rev-parse', actual + '^{tree}')),
    profile: {
      model: 'gpt-6.3-astra',
      maxRequestsPerCase: 1,
      maxRequestsPerVersion: 100,
      defaultRubric: rubricMode
    },
    eval: {
      sourceCommit: evalCommit,
      casebookSha256: digest(casebookBytes),
      poolVersion,
      selectionSha256: digest(frozen)
    },
    cases: [
      ...basics.map((x) => row(x, 'fixed')),
      ...selected.map((x) => row(x, 'seeded')),
      ...[...changes]
        .sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0))
        .map(({ caseId, ...change }) => ({ ...row(caseId, 'change'), change }))
    ],
    selection
  };
  require(plan.cases.length === 10 &&
    new Set(plan.cases.map((x) => x.caseId)).size === 10, 'INVALID_FINAL_TEN_CASES');
  return plan;
}

// Projection only: the verified plan owns membership and order, never the bank's
// order. Only its exact v2 source case objects are copied, with no rubric edit.
async function prepareNative(plan, casebookBytes, evalRoot, batch, runPrefix) {
  require(digest(casebookBytes) === plan.eval.casebookSha256, 'NATIVE_SOURCE_BANK_MISMATCH');
  require(/^[a-z0-9][a-z0-9-]{0,61}$/.test(runPrefix), 'NATIVE_RUN_PREFIX_INVALID');
  const source = doc(casebookBytes),
    { selectionJson } = await evalSelection(evalRoot);
  const lookup = new Map(source.cases.map((c) => [c.id, c]));
  const manifest = {
    schema: 'fundlix-cli-report-manifest@1',
    sourceType: 'operator-capture',
    cases: []
  };
  const book = { schema: source.schema, cases: [] },
    tasks = [];
  for (const row of plan.cases) {
    const item = lookup.get(row.caseId);
    require(item &&
      /^[1-9][0-9]{0,39}$/.test(item.version) &&
      item.version === row.caseVersion &&
      item.rubric.version === row.rubricVersion &&
      digest(item.prompt) === row.promptSha256 &&
      digest(selectionJson(item.rubric)) === row.rubricSha256, 'NATIVE_CASE_FINGERPRINT_MISMATCH');
    const task = {
      caseId: row.caseId,
      runId: runPrefix + '-' + row.caseId,
      promptSha256: row.promptSha256,
      questionFile: 'questions/' + row.caseId + '.txt',
      reportFile: 'reports/' + row.caseId + '.report.json',
      action: 'submit'
    };
    book.cases.push(item);
    tasks.push(task);
    manifest.cases.push({
      caseId: row.caseId,
      caseVersion: row.caseVersion,
      rubricVersion: row.rubricVersion,
      promptSha256: task.promptSha256,
      runId: task.runId,
      report: null
    });
  }
  const projected = json(book),
    casebookSha256 = digest(projected);
  require(resolve(batch) === batch &&
    realpathSync(dirname(batch)) === dirname(batch), 'NATIVE_BATCH_PATH_INVALID');
  const write = (file, data) => writeFileSync(join(batch, file), data, { flag: 'wx', mode: 0o600 });
  // A fresh owner-only directory prevents rebinding a previous batch. Publish
  // the manifest last so a partial write cannot be mistaken for a ready handoff.
  mkdirSync(batch, { mode: 0o700 });
  for (const path of ['questions', 'reports']) mkdirSync(join(batch, path), { mode: 0o700 });
  write('release-casebook.json', projected);
  for (const [i, task] of tasks.entries()) write(task.questionFile, book.cases[i].prompt);
  write('tasks.json', json({ casebookSha256, tasks }));
  write('manifest.json', json(manifest));
  return casebookSha256;
}

async function main([
  action,
  repo,
  evalRoot,
  requestPath,
  casebookPath,
  planPath,
  batch,
  prefix,
  ...extra
]) {
  require(['build', 'verify', 'prepare-native'].includes(action) &&
    [repo, evalRoot, requestPath, casebookPath].every((p) => p && isAbsolute(p)) &&
    !extra.length &&
    (action === 'build' ? planPath === undefined : planPath && isAbsolute(planPath)) &&
    (action === 'prepare-native'
      ? batch && isAbsolute(batch) && typeof prefix === 'string'
      : batch === undefined), 'USAGE');
  const casebookBytes = read(casebookPath, 2 * 1024 * 1024);
  const p = await buildPlan({
    repo,
    evalRoot,
    request: doc(read(requestPath, 64 * 1024)),
    casebookBytes
  });
  const bytes = json(p);
  if (action === 'build') {
    process.stdout.write(bytes);
    return;
  }
  require(read(planPath, 256 * 1024).equals(Buffer.from(bytes)), 'FROZEN_PLAN_MISMATCH');
  const verified = { valid: true, planSha256: digest(bytes), planned: 10 };
  if (action === 'prepare-native') {
    const casebookSha256 = await prepareNative(p, casebookBytes, evalRoot, batch, prefix);
    process.stdout.write(json({ ...verified, casebookSha256 }));
    return;
  }
  process.stdout.write(json(verified));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    const code =
      typeof e?.message === 'string' && /^[A-Z_]+$/.test(e.message)
        ? e.message
        : e?.code === 'EEXIST'
          ? 'NATIVE_BATCH_MUST_BE_NEW'
          : 'INVALID_OR_UNVERIFIED_PLAN';
    process.stderr.write('Fundlix release preflight: ' + code + '\n');
    process.exitCode = 1;
  });
}
