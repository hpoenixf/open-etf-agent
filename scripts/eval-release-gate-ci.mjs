// Read-only GitHub Actions adapter for the exact release push. Never executes release-tree code.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, constants } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyEvalRelease } from './eval-release-gate.mjs';

const accepted = ['hpoenixf/fundlix', 'hpoenixf/open-etf-agent'];
const repoId = 1434437757;
const configSchema = 'fundlix/release-gate-protected-config@1';
const trustSchema = 'fundlix/eval-release-trust@1';
const trustPath = '.github/eval-release-trust.json';
const owned = 'hpoenixf';
const oldControls = [
  '.github/workflows/release.yml',
  'scripts/eval-release-gate.mjs',
  'scripts/eval-release-gate-ci.mjs',
  'scripts/release-qualification.mjs'
];
const version = /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/;
const gitHash = (text) =>
  typeof text === 'string' && /^[a-f0-9]{40}$/.test(text) && text !== '0'.repeat(40);
const exact = (value, keys) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
class Refusal extends Error {}
function need(condition, reason) {
  if (!condition) throw new Refusal(reason);
}

function data(bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Refusal('JSON_INVALID');
  }
}

function contents(entry, limit, requiredSha) {
  need(
    entry?.encoding === 'base64' &&
      typeof entry.content === 'string' &&
      typeof entry.size === 'number' &&
      Number.isSafeInteger(entry.size) &&
      entry.size > 0 &&
      entry.size <= limit &&
      gitHash(entry.sha) &&
      (requiredSha === undefined || entry.sha === requiredSha),
    'GIT_BLOB_IDENTITY_INVALID'
  );
  // GitHub emits an ASCII LF-wrapped RFC 4648 base64 representation.
  const content = entry.content.replace(/\n/g, '');
  need(
    content.length <= 4 * Math.ceil(limit / 3) && /^[A-Za-z0-9+/]+={0,2}$/.test(content),
    'GIT_BLOB_ENCODING_INVALID'
  );
  const bytes = Buffer.from(content, 'base64');
  need(
    bytes.length === entry.size && bytes.toString('base64') === content,
    'GIT_BLOB_ENCODING_INVALID'
  );
  const digest = createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex');
  need(digest === entry.sha, 'GIT_BLOB_BYTES_MISMATCH');
  return data(bytes);
}

async function readResponse(response, max, failure) {
  need(response?.status === 200 && response.body?.getReader, failure);
  const reader = response.body.getReader();
  let len = 0;
  const chunks = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      len += value.byteLength;
      need(len <= max, 'GITHUB_RESPONSE_TOO_LARGE');
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return data(Buffer.concat(chunks));
}

// Only the GitHub execution context, a separately managed protected configuration, and
// data from the official same-repository REST API participate. Missing control-plane values
// fail before any request; a plain assessment, release note or existing tag is not a bypass.
export async function verifyEvalReleasePush(options = {}) {
  try {
    const {
      event,
      eventName,
      currentRef,
      repository,
      repositoryId,
      repositoryOwner,
      pushSha,
      trustedCheckoutSha,
      token,
      config,
      fetchImpl = globalThis.fetch
    } = options;
    need(
      eventName === 'push' &&
        currentRef === 'refs/heads/main' &&
        event?.ref === currentRef &&
        accepted.includes(repository) &&
        repositoryId === String(repoId) &&
        repositoryOwner === owned &&
        event.repository?.id === repoId &&
        event.repository?.full_name === repository &&
        event.repository?.owner?.login === owned &&
        event.forced === false &&
        event.created === false &&
        event.deleted === false &&
        gitHash(pushSha) &&
        event.after === pushSha &&
        gitHash(event.before) &&
        event.before !== pushSha,
      'PUSH_CONTEXT_REFUSED'
    );
    need(trustedCheckoutSha === event.before, 'REVIEWED_BASE_REQUIRED');
    need(
      exact(config, ['schema', 'expected', 'evidenceBlobSha', 'trustApprovalCommit']) &&
        config.schema === configSchema &&
        gitHash(config.evidenceBlobSha) &&
        gitHash(config.trustApprovalCommit) &&
        config.trustApprovalCommit !== pushSha &&
        config.expected?.commit === pushSha,
      'PROTECTED_CONFIG_REQUIRED'
    );
    need(
      typeof token === 'string' &&
        !!token &&
        !/[\r\n]/.test(token) &&
        typeof fetchImpl === 'function',
      'GITHUB_READ_BINDING_REQUIRED'
    );

    const base = 'https://api.github.com/repos/' + repository;
    async function get(path, max = 262144) {
      let response;
      try {
        response = await fetchImpl(path ? base + '/' + path : base, {
          method: 'GET',
          redirect: 'error',
          headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token },
          signal: AbortSignal.timeout(10000)
        });
      } catch {
        throw new Refusal('GITHUB_READ_UNAVAILABLE');
      }
      return readResponse(response, max, 'GITHUB_READ_UNAVAILABLE');
    }
    const sameRepo = (value) =>
      value?.id === repoId && value.full_name === repository && value.owner?.login === owned;
    need(sameRepo(await get('')), 'GITHUB_REPOSITORY_IDENTITY_MISMATCH');
    const commit = await get('commits/' + pushSha, 1048576);
    need(
      commit.sha === pushSha &&
        commit.parents?.[0]?.sha === event.before &&
        gitHash(commit.commit?.tree?.sha) &&
        commit.commit.tree.sha === config.expected.tree,
      'RELEASE_CANDIDATE_TREE_MISMATCH'
    );
    const requestFile = await get('contents/.github/release.json?ref=' + pushSha);
    need(requestFile.type === 'file', 'RELEASE_INTENT_MISSING');
    const intent = contents(requestFile, 65536);
    need(
      exact(intent, ['publish', 'notes', 'version']) &&
        intent.publish === true &&
        typeof intent.notes === 'string' &&
        !!intent.notes.trim() &&
        intent.notes.length <= 50000 &&
        typeof intent.version === 'string' &&
        version.test(intent.version) &&
        intent.version === config.expected.version,
      'RELEASE_INTENT_MISMATCH'
    );
    await Promise.all(
      oldControls.map(async (path) => {
        const [before, after] = await Promise.all([
          get('contents/' + path + '?ref=' + event.before, 1048576),
          get('contents/' + path + '?ref=' + pushSha, 1048576)
        ]);
        need(
          before.type === 'file' &&
            after.type === 'file' &&
            gitHash(before.sha) &&
            before.sha === after.sha,
          'RELEASE_CONTROL_CHANGED_WITH_INTENT'
        );
      })
    );

    // Repository variables provide pointers, never trusted keys. The active anchor must be
    // the exact data on previously reviewed main, installed/rotated in its own owner merge.
    const controlRev = config.trustApprovalCommit;
    const install = await get('commits/' + controlRev + '?per_page=2', 524288);
    need(
      install.sha === controlRev &&
        Array.isArray(install.files) &&
        install.files.length === 1 &&
        install.files[0]?.filename === trustPath &&
        ['added', 'modified'].includes(install.files[0]?.status),
      'TRUST_INSTALL_MUST_BE_SEPARATE'
    );
    if (controlRev !== event.before) {
      const lineage = await get(
        'compare/' + controlRev + '...' + event.before + '?per_page=1',
        2097152
      );
      need(
        lineage.status === 'ahead' &&
          lineage.base_commit?.sha === controlRev &&
          lineage.merge_base_commit?.sha === controlRev,
        'TRUST_INSTALL_NOT_ON_REVIEWED_MAIN'
      );
    }
    const merges = await get('commits/' + controlRev + '/pulls');
    need(Array.isArray(merges), 'TRUST_INSTALL_OWNER_APPROVAL_REQUIRED');
    const matches = merges.filter((pr) => pr.merge_commit_sha === controlRev);
    need(
      matches.length === 1 && Number.isSafeInteger(matches[0].number) && matches[0].number > 0,
      'TRUST_INSTALL_OWNER_APPROVAL_REQUIRED'
    );
    const approval = await get('pulls/' + matches[0].number);
    need(
      approval.merged === true &&
        approval.merge_commit_sha === controlRev &&
        approval.merged_by?.login === owned &&
        approval.base?.ref === 'main' &&
        sameRepo(approval.base?.repo) &&
        sameRepo(approval.head?.repo) &&
        gitHash(approval.head?.sha),
      'TRUST_INSTALL_OWNER_APPROVAL_REQUIRED'
    );

    const installed = await get('contents/' + trustPath + '?ref=' + controlRev);
    need(installed.type === 'file' && gitHash(installed.sha), 'ACTIVE_TRUST_ANCHORS_REQUIRED');
    const acceptedTrust = contents(installed, 8192);
    need(
      exact(acceptedTrust, ['schema', 'nativePublicKey', 'evalPublicKey']) &&
        acceptedTrust.schema === trustSchema,
      'ACTIVE_TRUST_ANCHORS_REQUIRED'
    );
    const references = new Set([approval.head.sha, event.before, pushSha]);
    references.delete(controlRev);
    await Promise.all(
      [...references].map(async (ref) => {
        const currentTrust = await get('contents/' + trustPath + '?ref=' + ref);
        need(
          currentTrust.type === 'file' && currentTrust.sha === installed.sha,
          'ACTIVE_TRUST_ANCHOR_DRIFT'
        );
      })
    );
    const { nativePublicKey, evalPublicKey } = acceptedTrust;
    const trust = { nativePublicKey, evalPublicKey };
    const blob = await get('git/blobs/' + config.evidenceBlobSha, 393216);
    const pack = contents(blob, 196608, config.evidenceBlobSha);
    need(exact(pack, ['nativeEnvelope', 'evalEnvelope']), 'EVIDENCE_PACKAGE_INVALID');
    const result = verifyEvalRelease({ expected: config.expected, trust, ...pack });
    need(result.eligible, result.reason);
    return result;
  } catch (error) {
    return {
      eligible: false,
      reason: error instanceof Refusal ? error.message : 'EVAL_GATE_UNAVAILABLE'
    };
  }
}

async function readEvent(path) {
  need(typeof path === 'string' && !!path, 'PUSH_EVENT_MISSING');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    need(info.isFile() && info.size > 0 && info.size <= 1048576, 'PUSH_EVENT_FILE_INVALID');
    const bytes = await file.readFile();
    need(bytes.length === info.size, 'PUSH_EVENT_FILE_INVALID');
    return data(bytes);
  } finally {
    await file.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    need(process.argv.length === 2, 'NO_USER_SUPPLIED_INPUT_PATHS');
    const env = process.env;
    need(
      typeof env.FUNDLIX_EVAL_RELEASE_CONFIG === 'string' &&
        env.FUNDLIX_EVAL_RELEASE_CONFIG.length > 0 &&
        env.FUNDLIX_EVAL_RELEASE_CONFIG.length <= 8192,
      'PROTECTED_CONFIG_REQUIRED'
    );
    const result = await verifyEvalReleasePush({
      event: await readEvent(env.GITHUB_EVENT_PATH),
      eventName: env.GITHUB_EVENT_NAME,
      currentRef: env.GITHUB_REF,
      repository: env.GITHUB_REPOSITORY,
      repositoryId: env.GITHUB_REPOSITORY_ID,
      repositoryOwner: env.GITHUB_REPOSITORY_OWNER,
      pushSha: env.GITHUB_SHA,
      trustedCheckoutSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      token: env.GITHUB_TOKEN,
      config: data(Buffer.from(env.FUNDLIX_EVAL_RELEASE_CONFIG))
    });
    if (!result.eligible) {
      // Only fixed refusal codes. No environment, candidate inputs, or response bodies.
      console.error('Eval release qualification refused: ' + result.reason);
      process.exitCode = 1;
    } else {
      console.log(
        'Verified independent Eval and native evidence for ' +
          result.commit +
          ' / ' +
          result.tree +
          ': ' +
          result.successes +
          '/10.'
      );
    }
  } catch (error) {
    console.error(
      'Eval release qualification refused: ' +
        (error instanceof Refusal ? error.message : 'EVAL_GATE_UNAVAILABLE')
    );
    process.exitCode = 1;
  }
}
