// Offline #499 reviewer. No requests to GitHub or a model, and no publisher hook.
import { pathToFileURL } from 'node:url';
import { releasePlanEvidence } from './release-preflight-plan.mjs';

const { boundedText, digest, git, hex, id, paths, read, require, safePath, shape, stable } =
  releasePlanEvidence;
const project = 'https://github.com/hpoenixf/fundlix';
const issueNumber = (v) => Number.isSafeInteger(v) && v > 0;
const hash256 = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const runId = (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(v);
const categories = ['Features', 'Fixes', 'Compatibility', 'Deprecations', 'Verification'];
const outcomeTypes = ['sent', 'not-sent', 'unknown'];
const verdicts = ['pass', 'fail', 'unscored'];
const issueLink = (n) => `[#${n}](${project}/issues/${n})`;
const prLink = (n) => `[#${n}](${project}/pull/${n})`;
const escape = (v) => v.replace(/[\\`*_{}[\]()<>]/gu, (c) => '\\' + c);
const boundedList = (xs, max = 4096) => Array.isArray(xs) && xs.length <= max;
const sorted = (xs) => [...xs].sort((a, b) => a - b);
const sameNumbers = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const strings = (xs) => boundedList(xs, 40) && xs.every((x) => boundedText(x, 320));

function digestPlan(bytes) {
  const plan = parse(bytes);
  require(plan?.schema === 'fundlix-release-preflight-plan@2' &&
    typeof plan.version === 'string' &&
    stable.test(plan.version) &&
    typeof plan.previousTag === 'string' &&
    plan.previousTag.startsWith('v') &&
    stable.test(plan.previousTag.slice(1)) &&
    [plan.previousSha, plan.candidateSha, plan.candidateTree].every(
      (x) => typeof x === 'string' && hex.test(x)
    ) &&
    plan.profile?.model === 'gpt-6.3-astra' &&
    plan.profile.maxRequestsPerCase === 1 &&
    plan.profile.maxRequestsPerVersion === 100 &&
    Array.isArray(plan.cases) &&
    plan.cases.length === 10 &&
    new Set(plan.cases.map((x) => x?.caseId)).size === 10 &&
    plan.cases.every(
      (x, i) =>
        typeof x.caseId === 'string' &&
        id.test(x.caseId) &&
        x.group === (i < 3 ? 'fixed' : i < 6 ? 'seeded' : 'change') &&
        x.rubricVersion === '2' &&
        hash256(x.promptSha256) &&
        hash256(x.rubricSha256)
    ), 'UNVERIFIED_PLAN_SHAPE');
  return { plan, planSha256: digest(bytes) };
}
function matchExpected(value, fields, schema, ref) {
  require(shape(value, fields) &&
    value.schema === schema &&
    value.version === ref.plan.version &&
    value.candidateSha === ref.plan.candidateSha &&
    value.planSha256 === ref.planSha256, 'VERSION_OR_PLAN_MISMATCH');
}

// All source facts are frozen by the authorized reviewer from GitHub first.
// The script checks coverage and consistency, not the provenance of that export.
export function releaseNotes({ repo, planBytes, evidence }) {
  const ref = digestPlan(planBytes),
    { plan } = ref;
  matchExpected(
    evidence,
    [
      'schema',
      'version',
      'candidateSha',
      'planSha256',
      'roadmap',
      'pulls',
      'issues',
      'entries',
      'unverified'
    ],
    'fundlix-release-notes-request@1',
    ref
  );
  require(boundedList(evidence.roadmap, 20) &&
    evidence.roadmap.length > 0 &&
    evidence.roadmap.every(issueNumber) &&
    new Set(evidence.roadmap).size === evidence.roadmap.length &&
    strings(evidence.unverified) &&
    boundedList(evidence.issues) &&
    boundedList(evidence.pulls) &&
    boundedList(evidence.entries), 'SCOPE_EVIDENCE_SHAPE');
  const commit = (v) => git(repo, 'rev-parse', '--verify', v + '^{commit}').trim();
  const candidate = commit(plan.candidateSha),
    prior = commit('refs/tags/' + plan.previousTag);
  const pkg = (sha) => parse(git(repo, 'show', sha + ':package.json')).version;
  require(candidate === plan.candidateSha &&
    prior === plan.previousSha &&
    git(repo, 'rev-parse', candidate + '^{tree}').trim() === plan.candidateTree &&
    pkg(prior) === plan.previousTag.slice(1) &&
    pkg(candidate) === plan.version, 'FINAL_CANDIDATE_OR_VERSION_MISMATCH');
  const history = git(repo, 'rev-list', '--first-parent', '--max-count=4097', candidate)
    .trim()
    .split('\n');
  const end = history.indexOf(prior);
  require(end > 0 && evidence.entries.length === end, 'SCOPE_FIRST_PARENT_COVERAGE');
  const first = new Set(history.slice(0, end)),
    net = paths(repo, prior, candidate);
  const issueIndex = new Set();
  for (const x of evidence.issues) {
    require(shape(x, ['number', 'url']) &&
      issueNumber(x.number) &&
      x.url === `${project}/issues/${x.number}` &&
      !issueIndex.has(x.number), 'ISSUE_REFERENCE_INVALID_OR_DUPLICATE');
    issueIndex.add(x.number);
  }
  const pullIndex = new Map();
  const requiredIssues = new Set(evidence.roadmap);
  for (const pr of evidence.pulls) {
    require(shape(pr, ['number', 'url', 'merged', 'mergeCommit', 'links']) &&
      issueNumber(pr.number) &&
      pr.url === `${project}/pull/${pr.number}` &&
      pr.merged === true &&
      first.has(pr.mergeCommit) &&
      !pullIndex.has(pr.number) &&
      boundedList(pr.links, 100), 'PR_STALE_OR_INVALID');
    const linked = new Set();
    for (const link of pr.links) {
      require(shape(link, ['issue', 'relation']) &&
        issueNumber(link.issue) &&
        issueIndex.has(link.issue) &&
        ['closes', 'refs'].includes(link.relation) &&
        !linked.has(link.issue), 'PR_ISSUE_MISSING_OR_DUPLICATE');
      linked.add(link.issue);
      requiredIssues.add(link.issue);
    }
    pullIndex.set(pr.number, pr);
  }
  require(sameNumbers(issueIndex, requiredIssues), 'UNRELATED_OR_MISSING_ISSUE_RECORD');
  const entries = new Map(),
    usedPr = new Set();
  for (const row of evidence.entries) {
    require(shape(row, ['commit', 'pr', 'category', 'title', 'paths']) &&
      first.has(row.commit) &&
      !entries.has(row.commit) &&
      (row.pr === null || issueNumber(row.pr)) &&
      [...categories, 'Not shipped'].includes(row.category) &&
      boundedText(row.title, 320) &&
      boundedList(row.paths, 100) &&
      new Set(row.paths).size === row.paths.length &&
      row.paths.every(safePath), 'SCOPE_ENTRY_INVALID');
    const subject = git(repo, 'show', '-s', '--format=%s', row.commit).trim();
    const markedPr =
      /^Merge pull request #(\d+)\b/u.exec(subject)?.[1] ?? /\(#(\d+)\)$/u.exec(subject)?.[1];
    require(markedPr === undefined || Number(markedPr) === row.pr, 'MISSING_OR_WRONG_MERGED_PR');
    if (row.pr !== null) {
      require(pullIndex.get(row.pr)?.mergeCommit === row.commit &&
        !usedPr.has(row.pr), 'MISSING_OR_WRONG_MERGED_PR');
      usedPr.add(row.pr);
    }
    const changed = paths(repo, row.commit + '^1', row.commit);
    require(row.paths.every((path) => changed.has(path)), 'SCOPE_PATH_NOT_IN_COMMIT');
    if (row.category !== 'Not shipped')
      require(row.paths.length &&
        row.paths.every((path) => net.has(path)), 'REVERTED_OR_UNPROVED_SHIPPED_PATH');
    entries.set(row.commit, row);
  }
  require(usedPr.size === pullIndex.size, 'STALE_OR_UNUSED_PR');
  const verifiedChanges = plan.cases.slice(6).map((x) => x.change);
  require(verifiedChanges.every(
    (x) =>
      x &&
      entries.get(x.commit)?.category !== 'Not shipped' &&
      entries.get(x.commit)?.paths.includes(x.path)
  ), 'CHANGE_CASE_OUTSIDE_REVIEWED_SCOPE');
  const lines = [
    `# Fundlix v${plan.version}`,
    '',
    `Compared ${plan.previousTag} to \`${candidate}\`.`,
    `Candidate tree: \`${plan.candidateTree}\`; ten-case plan: \`${ref.planSha256}\`.`,
    '',
    'Roadmap checked against: ' + evidence.roadmap.map(issueLink).join(', ') + '.',
    ''
  ];
  for (const group of [...categories, 'Not shipped']) {
    lines.push(`## ${group}`, '');
    let count = 0;
    for (const c of history.slice(0, end).reverse()) {
      const row = entries.get(c);
      if (row.category !== group) continue;
      count++;
      const pr = pullIndex.get(row.pr);
      const identity = pr
        ? 'PR ' + prLink(pr.number)
        : `Direct commit [${c.slice(0, 8)}](${project}/commit/${c})`;
      const issueText = pr?.links.length
        ? pr.links
            .map(
              (link) => `${link.relation === 'closes' ? 'Closes' : 'Refs'} ${issueLink(link.issue)}`
            )
            .join(', ')
        : 'No linked Issue';
      lines.push(`- ${escape(row.title)} (${identity}; ${issueText}).`);
    }
    if (!count) lines.push('None recorded.');
    lines.push('');
  }
  lines.push(
    '## Not verified',
    '',
    ...(evidence.unverified.length
      ? evidence.unverified.map((s) => '- ' + escape(s))
      : ['None recorded.']),
    ''
  );
  return lines.join('\n');
}

// One sanitized row per frozen case. No tokens, price, historical budget, or raw
// answer enters this report. The original answer stamp and Eval verdict must match.
export function releaseCounts({ planBytes, report }) {
  const ref = digestPlan(planBytes),
    { plan } = ref;
  matchExpected(
    report,
    ['schema', 'version', 'candidateSha', 'planSha256', 'rows'],
    'fundlix-release-case-results@1',
    ref
  );
  require(Array.isArray(report.rows) &&
    report.rows.length === plan.cases.length, 'REPORT_FROZEN_DENOMINATOR');
  const cases = new Map(plan.cases.map((x) => [x.caseId, x]));
  const seen = new Set(),
    runs = new Set();
  let sent = 0,
    originalAnswers = 0,
    evalPasses = 0,
    unknownSend = 0;
  for (const row of report.rows) {
    require(shape(row, ['caseId', 'runId', 'dispatch', 'original', 'eval']) &&
      cases.has(row.caseId) &&
      !seen.has(row.caseId) &&
      outcomeTypes.includes(row.dispatch) &&
      (row.runId === null
        ? row.dispatch === 'not-sent'
        : runId(row.runId) && !runs.has(row.runId)), 'REPORT_CASE_OR_RUN');
    seen.add(row.caseId);
    if (row.runId !== null) runs.add(row.runId);
    if (row.dispatch === 'sent') sent++;
    if (row.dispatch === 'unknown') unknownSend++;
    if (row.original !== null) {
      require(row.dispatch === 'sent' &&
        shape(row.original, ['runId', 'answerSha256']) &&
        row.original.runId === row.runId &&
        hash256(row.original.answerSha256), 'ORIGINAL_RUN_MISMATCH');
      originalAnswers++;
    }
    require(shape(row.eval, ['verdict', 'answerSha256', 'rubricSha256']) &&
      verdicts.includes(row.eval.verdict), 'EVAL_VERDICT_INVALID');
    if (row.eval.verdict === 'unscored') {
      require(row.eval.answerSha256 === null &&
        row.eval.rubricSha256 === null, 'UNSCORED_MUST_NOT_CLAIM_EVIDENCE');
    } else {
      require(row.original !== null &&
        row.eval.answerSha256 === row.original.answerSha256 &&
        row.eval.rubricSha256 ===
          cases.get(row.caseId).rubricSha256, 'EVAL_ORIGINAL_OR_RUBRIC_MISMATCH');
      if (row.eval.verdict === 'pass') evalPasses++;
    }
  }
  return {
    version: plan.version,
    candidateSha: plan.candidateSha,
    planSha256: ref.planSha256,
    planned: plan.cases.length,
    sent,
    originalAnswers,
    evalPasses,
    unknownSend
  };
}
function parse(value) {
  const n = Buffer.byteLength(value);
  require(n <= 2 * 1024 * 1024, 'RELEASE_DOCUMENT_TOO_LARGE');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value)));
}
function main(args) {
  if (args[0] === 'notes' && args.length === 4) {
    const [, repo, plan, evidence] = args;
    return releaseNotes({
      repo,
      planBytes: read(plan, 256 * 1024),
      evidence: parse(read(evidence, 2 * 1024 * 1024))
    });
  }
  if (args[0] === 'report' && args.length === 3) {
    const [, plan, report] = args;
    return (
      JSON.stringify(
        releaseCounts({
          planBytes: read(plan, 256 * 1024),
          report: parse(read(report, 256 * 1024))
        }),
        null,
        2
      ) + '\n'
    );
  }
  throw Error('USAGE');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(main(process.argv.slice(2)));
  } catch (e) {
    const code =
      typeof e?.message === 'string' && /^[A-Z_]+$/.test(e.message)
        ? e.message
        : 'RELEASE_REVIEW_INPUT_UNAVAILABLE';
    process.stderr.write('Fundlix release scope: ' + code + '\n');
    process.exitCode = 1;
  }
}
