// #556: provider-free rehearsal of the exact release projection. No auth or dispatch.
import { spawnSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildPlan,
  prepareNative,
  releasePlanEvidence,
  verifyFrozenPlanBytes
} from './release-preflight-plan.mjs';

const { digest, git, read, require, shape, stable } = releasePlanEvidence;
const observerCommit = '5784d8239bef35aae05135d39d3674c36889354c';
const observerPins = Object.freeze({
  'integrations/observe.mjs': '6bd53f8e17f050fc294fa95ee94cfddf423349a40af7430c7f8409faf2c61519',
  'src/native-report-adapter.mjs': '5c88cf0916cbb9da35aafed4e43334cfd04cafcd8691610bf7c8b7445b43ef82',
  'src/evaluate.mjs': '8b5ea348b81ecabe06ead5a8ae09aa2b9dba2ac7472637ec05cfa2b991ff3ae9'
});
export const singleLineDirectives = Object.freeze([
  'Output contract: exactly one physical line, without Markdown or extra text.',
  '输出契约：整个答案只能是一条物理行，不换行、不加 Markdown 或解释。'
]);
const physicalBreak = /[\r\n\v\f\u0085\u2028\u2029]/u;
// Catch explicit conflicting directions; this does not attempt to interpret free prose.
const multiLineInstruction =
  /(?:(?:只|仅|请|严格)?(?:输出|回答|写成|分成|作答)\s*(?:(?:恰好|至少|至多|共)\s*)?(?:[2-9][0-9]*|1[0-9]+|[二两三四五六七八九十多])\s*(?:个物理行|行)|\b(?:output|return|answer with|write)(?:\s+(?:only|exactly|at least|separate|physical))*\s+(?:[2-9][0-9]*|1[0-9]+|two|three|four|five|multiple)(?:\s+(?:separate|physical))?\s+lines\b)/iu;
const parse = (bytes) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
const json = (value) => JSON.stringify(value, null, 2) + '\n';
const write = (file, data) => writeFileSync(file, data, { flag: 'wx', mode: 0o600 });

export function verifyReleaseBinding(repo, plan, refReadback) {
  require(typeof plan.version === 'string' && stable.test(plan.version), 'INVALID_RELEASE_VERSION');
  const ref = 'refs/heads/release/' + plan.version;
  // A new ls-remote result is supplied by the trusted operator, not fetched by rehearsal.
  const line = Buffer.from(plan.candidateSha + '\t' + ref + '\n');
  require(Buffer.isBuffer(refReadback) && refReadback.equals(line), 'RELEASE_REF_MISMATCH');
  require(git(repo, 'rev-parse', '--verify', 'HEAD^{commit}').trim() === plan.candidateSha &&
    git(repo, 'rev-parse', '--verify', 'HEAD^{tree}').trim() === plan.candidateTree &&
    git(repo, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal') === '',
    'RELEASE_CHECKOUT_MISMATCH');
  const pkg = parse(Buffer.from(git(repo, 'show', plan.candidateSha + ':package.json')));
  require(pkg.version === plan.version, 'RELEASE_PACKAGE_VERSION_MISMATCH');
  return ref;
}

function validText(text) {
  return typeof text === 'string' && text.isWellFormed() && text.trim() === text &&
    text.length > 0 && Buffer.byteLength(text, 'utf8') <= 4096 &&
    !physicalBreak.test(text) && !text.includes('\0');
}

function checkFixtures(plan, projectedBook, doc) {
  require(shape(doc, ['schema', 'cases']) && doc.schema === 'fundlix-release-rehearsal-fixtures@1' &&
    Array.isArray(doc.cases) && doc.cases.length === plan.cases.length, 'FIXTURE_SET_MISMATCH');
  const available = new Map();
  for (const row of doc.cases) {
    require(shape(row, ['caseId', 'caseVersion', 'rubricVersion', 'promptSha256', 'rubricSha256',
      'positive', 'negative']) && typeof row.caseId === 'string' &&
      !available.has(row.caseId), 'FIXTURE_SET_MISMATCH');
    available.set(row.caseId, row);
  }
  return plan.cases.map((p, i) => {
    const item = projectedBook.cases[i];
    const f = available.get(p.caseId);
    require(item?.id === p.caseId && f && f.caseVersion === p.caseVersion &&
      f.rubricVersion === p.rubricVersion && f.promptSha256 === p.promptSha256 &&
      f.rubricSha256 === p.rubricSha256, 'FIXTURE_CASE_FINGERPRINT_MISMATCH');
    require(!multiLineInstruction.test(item.prompt), 'PROMPT_CONFLICTS_WITH_SINGLE_LINE');
    if (p.group === 'change') {
      const tail = item.prompt.trimEnd().split(/\r\n?|\n/u).at(-1);
      const hits = singleLineDirectives.reduce((sum, d) => sum + item.prompt.split(d).length - 1, 0);
      require(singleLineDirectives.includes(tail) && hits === 1, 'PROMPT_SINGLE_LINE_DIRECTIVE_REQUIRED');
    }
    require(validText(f.positive) && validText(f.negative) && f.positive !== f.negative &&
      !f.positive.endsWith('。'), 'INVALID_FIXTURE_ANSWER');
    return f;
  });
}

function stagePinnedObserver(observerRoot, checkout) {
  for (const [file, expected] of Object.entries(observerPins)) {
    const b = read(join(observerRoot, file), 32 * 1024);
    require(digest(b) === expected, 'EVAL_OBSERVER_SOURCE_MISMATCH');
    const dst = join(checkout, file);
    mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
    write(dst, b);
  }
  return join(checkout, 'integrations', 'observe.mjs');
}

function fakeOriginal(task, text) {
  const runId = task.runId;
  const answerSha256 = digest(text);
  return {
    kind: 'published-answer',
    status: 'completed',
    runId,
    publicationStatus: 'published',
    publication: {
      receipt: {
        schemaVersion: 'publication-receipt@1',
        runId,
        rootId: runId,
        blockId: 'answer',
        revision: 1,
        deliveryOrdinal: 1,
        payloadHash: digest('synthetic-payload:' + runId + ':' + answerSha256),
        bindingHash: digest('synthetic-binding:' + runId)
      },
      content: { text }
    },
    answer: {
      text,
      bytes: Buffer.byteLength(text, 'utf8'),
      sha256: answerSha256,
      verification: 'at-publication'
    }
  };
}

const trials = Object.freeze([
  { name: 'positive', verdict: 'pass', answer: (f) => f.positive },
  { name: 'wrong-or-missing', verdict: 'fail', answer: (f) => f.negative },
  { name: 'terminal-zh-period', verdict: 'pass', answer: (f) => f.positive + '。' },
  { name: 'internal-newline', verdict: 'fail', answer: (f) => f.positive + '\n' + f.positive },
  { name: 'conflicting-extra-value', verdict: 'fail', answer: (f) => f.positive + '；' + f.negative }
]);

function runObserver(entry, batch, temp) {
  const r = spawnSync(
    process.execPath,
    [entry, 'once', batch, '--casebook', 'release-casebook.json'],
    { cwd: temp, env: { LANG: 'C', TZ: 'UTC' }, maxBuffer: 256 * 1024, timeout: 15000 }
  );
  require(r.status === 0 && !r.error, 'PINNED_OBSERVER_REHEARSAL_FAILED');
  const document = parse(r.stdout);
  require(document.schema === 'fundlix-observed-status@1' &&
    Array.isArray(document.rows), 'PINNED_OBSERVER_REHEARSAL_FAILED');
  return document.rows;
}

export async function rehearse({
  repo, selectorRoot, observerRoot, request, casebookBytes, planBytes,
  fixtureBytes, refReadback, scratchParent
}) {
  const plan = await buildPlan({ repo, evalRoot: selectorRoot, request, casebookBytes });
  const planSha256 = verifyFrozenPlanBytes(plan, planBytes);
  const ref = verifyReleaseBinding(repo, plan, refReadback);
  require(isAbsolute(scratchParent) && realpathSync(scratchParent) === scratchParent &&
    lstatSync(scratchParent).isDirectory(), 'REHEARSAL_SCRATCH_PATH_INVALID');
  for (const source of [repo, selectorRoot, observerRoot]) {
    const fromSource = relative(realpathSync(source), scratchParent);
    require(fromSource === '..' || fromSource.startsWith('..' + sep) || isAbsolute(fromSource),
      'REHEARSAL_SCRATCH_MUST_BE_OUTSIDE_SOURCE');
  }
  const scratch = mkdtempSync(join(scratchParent, 'fundlix-release-rehearsal-'));
  try {
    const observer = stagePinnedObserver(observerRoot, join(scratch, 'pinned-eval'));
    const { evaluate } = await import(pathToFileURL(join(scratch, 'pinned-eval/src/evaluate.mjs')));
    let selectedCasebookSha256, fixtures;
    for (const trial of trials) {
      const batch = join(scratch, trial.name);
      const candidateCasebookSha256 = await prepareNative(
        plan, casebookBytes, selectorRoot, batch, 'rehearsal-' + trial.name, { sourceType: 'synthetic-fixture' }
      );
      const book = parse(read(join(batch, 'release-casebook.json'), 2 * 1024 * 1024));
      const tasks = parse(read(join(batch, 'tasks.json'), 64 * 1024)).tasks;
      if (!fixtures) {
        selectedCasebookSha256 = candidateCasebookSha256;
        fixtures = checkFixtures(plan, book, parse(fixtureBytes));
      }
      require(candidateCasebookSha256 === selectedCasebookSha256, 'REHEARSAL_PROJECTION_CHANGED');
      const answers = plan.cases.map((row, i) => ({
        caseId: row.caseId,
        caseVersion: row.caseVersion,
        rubricVersion: row.rubricVersion,
        status: 'completed',
        answer: trial.answer(fixtures[i])
      }));
      const evaluated = evaluate(book, { schema: 'fundlix-eval-answers@1', answers }).results;
      require(evaluated.length === 10 && evaluated.every((r, i) =>
        r.caseId === plan.cases[i].caseId && r.verdict === trial.verdict),
        'PINNED_EVALUATOR_FIXTURE_VERDICT_MISMATCH');
      for (const [i, task] of tasks.entries()) {
        write(join(batch, task.reportFile), json(fakeOriginal(task, answers[i].answer)));
      }
      const observed = runObserver(observer, batch, scratch);
      require(observed.length === tasks.length && observed.every((r, i) =>
        r.caseId === tasks[i].caseId && r.runId === tasks[i].runId &&
        r.state === trial.verdict && r.points === evaluated[i].points),
        'PINNED_OBSERVER_FIXTURE_VERDICT_MISMATCH');
    }
    // Ref readback bytes are historical input. Re-read locally to detect a changed checkout.
    verifyReleaseBinding(repo, plan, refReadback);
    return {
      schema: 'fundlix-release-rehearsal-proof@1',
      sourceType: 'synthetic-fixture',
      ref,
      version: plan.version,
      candidateSha: plan.candidateSha,
      candidateTree: plan.candidateTree,
      planSha256,
      refReadbackSha256: digest(refReadback),
      projectedCasebookSha256: selectedCasebookSha256,
      fixturesSha256: digest(fixtureBytes),
      evalSelectorCommit: plan.eval.sourceCommit,
      evalObserverCommit: observerCommit,
      evalObserverPins: observerPins,
      cases: 10,
      scenarios: trials.map(({ name, verdict }) => ({ name, verdict, verified: 10 })),
      modelCalls: 0
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main(args) {
  const expectProof = args.length === 11 && args[9] === '--expect-proof' && isAbsolute(args[10]);
  require((args.length === 9 || expectProof) && args.slice(0, 9).every(isAbsolute), 'USAGE');
  const [repo, selectorRoot, observerRoot, requestPath, casebookPath, planPath,
    fixturePath, refReadbackPath, scratchParent] = args;
  const previousProof = expectProof ? read(args[10], 64 * 1024) : null;
  const proof = await rehearse({
    repo, selectorRoot, observerRoot, scratchParent,
    request: parse(read(requestPath, 64 * 1024)),
    casebookBytes: read(casebookPath, 2 * 1024 * 1024),
    planBytes: read(planPath, 256 * 1024),
    fixtureBytes: read(fixturePath, 256 * 1024),
    refReadback: read(refReadbackPath, 256)
  });
  require(previousProof === null || previousProof.equals(Buffer.from(json(proof))),
    'FROZEN_REHEARSAL_PROOF_MISMATCH');
  return proof;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((proof) => process.stdout.write(json(proof))).catch((error) => {
    const code = typeof error?.message === 'string' && /^[A-Z_]+$/.test(error.message)
      ? error.message : 'INVALID_OR_UNVERIFIED_REHEARSAL';
    process.stderr.write('Fundlix release rehearsal: ' + code + '\n');
    process.exitCode = 1;
  });
}
