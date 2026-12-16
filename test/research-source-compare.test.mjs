import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sha256 } from '../src/artifacts/source.mts';
import { createResearchProject } from '../src/research-project/project.mts';
import { acquireProjectWebSources } from '../src/web/acquisition.mts';
import { mockWebNetwork } from './fixtures/web-network.mjs';

const issuer = 'synthetic-issuer',
  origin = 'https://publisher.example',
  otherOrigin = 'https://reprint.example',
  before = origin + '/original',
  after = origin + '/amendment',
  correction = origin + '/correction',
  correctionSchema = 'open-etf-source-correction@1';
const scope = {
  subject: 'TEST-FUND',
  field: 'net-assets',
  period: '2026-Q1',
  basis: 'end-of-period',
  market: 'XNAS',
  asOf: '2026-03-31T20:00:00.000Z',
  currency: 'USD',
  unit: 'million'
};
const firstValue = '9007199254740992.00000000000000000001',
  secondValue = '9007199254740992.00000000000000000002';
const line = (value, changes = {}) =>
  JSON.stringify({ schemaVersion: 'open-etf-source-claim@1', ...scope, value, ...changes });
const body = (value, changes) => 'Synthetic evidence\n' + line(value, changes) + '\n';
const withRobots = (routes) => ({
  [origin + '/robots.txt']: { body: 'User-agent: *\nAllow: /\n' },
  [otherOrigin + '/robots.txt']: { body: 'User-agent: *\nAllow: /\n' },
  ...routes
});
async function project(t) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/source-compare-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'local' },
      capabilities: ['report']
    }
  });
  return projectDir;
}
async function acquire(projectDir, acquisitionId, url, options = {}) {
  await acquireProjectWebSources({
    projectDir,
    acquisitionId,
    urls: [url],
    approvePublicFetch: true,
    ...options
  });
  return { acquisitionId, url, line: 2 };
}
async function read(projectDir, selection, authority) {
  const path = join(projectDir, 'compare-selection.json');
  await writeFile(path, JSON.stringify(selection));
  return cold(projectDir, path, authority);
}
function cold(projectDir, path, authority) {
  // Run the actual entry file behind npm run research. The clean process has no
  // settings inherited, network/child/PDF helpers or filesystem write privilege.
  const raw = execFileSync(
    process.execPath,
    [
      '--permission',
      '--allow-fs-read=*',
      'src/research-cli.mjs',
      'source',
      'compare',
      '--project',
      projectDir,
      '--selection',
      path
    ],
    {
      encoding: 'utf8',
      env: authority ? { OPEN_ETF_SOURCE_REVISION_AUTHORITY: authority } : {}
    }
  );
  return { raw, value: JSON.parse(raw) };
}
async function inventory(dir) {
  const files = await readdir(dir, { recursive: true, withFileTypes: true });
  const relative = files
    .filter((v) => v.isFile())
    .map((v) => join(v.parentPath, v.name).slice(dir.length + 1))
    .sort();
  return Promise.all(relative.map(async (name) => [name, sha256(await readFile(join(dir, name)))]));
}
function key() {
  const pair = generateKeyPairSync('ed25519');
  const der = pair.publicKey.export({ format: 'der', type: 'spki' });
  return {
    privateKey: pair.privateKey,
    authority: JSON.stringify({ issuer, origin, publicKeySpki: der.toString('base64url') }),
    fingerprint: sha256(der)
  };
}
function signedNotice({ privateKey, move = {} }) {
  const payload = JSON.stringify({
    schemaVersion: correctionSchema,
    issuer,
    scope,
    previous: { url: before, sha256: sha256(body(firstValue)), line: 2 },
    replacement: { url: after, sha256: sha256(body(secondValue)), line: 2 },
    ...move
  });
  const signature = sign(null, Buffer.from(correctionSchema + '\n' + payload), privateKey).toString(
    'base64url'
  );
  return payload + '\n' + signature + '\n';
}

test('source compare retains both originals and reads exact decimals through the typed owner', async (t) => {
  const equalUrl = origin + '/equal',
    unsupportedUrl = origin + '/invalid';
  const net = mockWebNetwork(t, {
    routes: withRobots({
      [before]: { body: body(firstValue) },
      [after]: { body: body(secondValue) },
      [equalUrl]: { body: body(firstValue + '00') },
      [unsupportedUrl]: { body: body('9007199254740992e0') }
    })
  });
  const dir = await project(t),
    left = await acquire(dir, 'original', before),
    right = await acquire(dir, 'changed', after),
    same = await acquire(dir, 'trailing-zeroes', equalUrl),
    unsupported = await acquire(dir, 'unsupported', unsupportedUrl);
  const count = net.calls.length;
  assert.equal(Number(firstValue), Number(secondValue), 'fixture must catch binary rounding');
  const view = (await read(dir, { left, right })).value;
  assert.equal(view.status, 'unresolved');
  assert.equal(view.reason, 'conflicting-values');
  assert.equal(view.correction.status, 'not-selected');
  assert.equal(view.left.claim.value, firstValue);
  assert.equal(view.right.claim.value, secondValue);
  assert.equal(view.left.reference.originalSha256, sha256(body(firstValue)));
  assert.equal(view.right.reference.originalSha256, sha256(body(secondValue)));
  assert.equal(view.left.reference.lineSha256, sha256(line(firstValue)));
  assert.equal(view.left.reference.pageSha256, sha256(body(firstValue)));
  assert.equal(view.left.reference.line, 2);
  assert.equal(view.left.reference.page, 1);
  assert.match(view.left.reference.sourceId, /^web:[\da-f]{64}@web-source-v1:p1$/);
  assert.equal((await read(dir, { left, right: same })).value.status, 'equal');
  assert.equal((await read(dir, { left, right: left })).value.reason, 'same-source-line');
  const bad = (await read(dir, { left, right: unsupported })).value;
  assert.equal(bad.right.reason, 'unsupported-claim-format');
  assert.equal(bad.status, 'unresolved');
  assert.equal(net.calls.length, count);
});

test('source compare marks mismatched period, currency, unit, basis, market and observation time incomparable', async (t) => {
  const noAsOf = origin + '/unstamped';
  const net = mockWebNetwork(t, {
    routes: withRobots({
      [before]: { body: body(firstValue) },
      [after]: {
        body: body(firstValue, {
          period: '2026-Q2',
          currency: 'HKD',
          unit: 'thousand',
          basis: 'daily-average',
          market: 'XHKG',
          asOf: '2026-06-30T08:00:00.000Z'
        })
      },
      [noAsOf]: { body: body(firstValue, { asOf: undefined }) }
    })
  });
  const dir = await project(t),
    left = await acquire(dir, 'one-market', before),
    right = await acquire(dir, 'another-market', after),
    unstamped = await acquire(dir, 'unstamped-observation', noAsOf);
  const count = net.calls.length;
  const result = (await read(dir, { left, right })).value;
  assert.equal(result.status, 'incomparable');
  assert.deepEqual(result.differences, ['period', 'basis', 'market', 'asOf', 'currency', 'unit']);
  assert.equal(
    result.left.claim.value,
    result.right.claim.value,
    'even equal numerals differ in scope'
  );
  assert.equal(
    (await read(dir, { left, right: unstamped })).value.right.reason,
    'unsupported-claim-format'
  );
  assert.equal(net.calls.length, count);
});

test('official publisher signature selects the corrected version and keeps originals unchanged on cold read', async (t) => {
  const pin = key(),
    noticeBody = signedNotice(pin);
  const net = mockWebNetwork(t, {
    routes: withRobots({
      [before]: { body: body(firstValue) },
      [after]: { body: body(secondValue) },
      [correction]: { body: noticeBody }
    })
  });
  const dir = await project(t),
    left = await acquire(dir, 'original', before),
    right = await acquire(dir, 'changed', after),
    notice = { ...(await acquire(dir, 'signed-notice', correction)), line: 1 };
  const count = net.calls.length,
    path = join(dir, 'compare-selection.json');
  await writeFile(path, JSON.stringify({ left, right, notice }));
  const stored = await inventory(dir);
  const unpinned = cold(dir, path).value;
  assert.equal(unpinned.status, 'unresolved');
  assert.equal(unpinned.correction.reason, 'publisher-authority-not-configured');
  const first = cold(dir, path, pin.authority);
  assert.equal(first.value.status, 'officially-corrected');
  assert.equal(first.value.correction.preferred, 'right');
  assert.equal(first.value.correction.issuer, issuer);
  assert.equal(first.value.correction.publicKeySha256, pin.fingerprint);
  assert.equal(first.value.correction.reference.originalSha256, sha256(noticeBody));
  assert.equal(first.value.correction.reference.url, correction);
  assert.deepEqual(first.value.left, unpinned.left);
  assert.deepEqual(first.value.right, unpinned.right);
  assert.equal(cold(dir, path, pin.authority).raw, first.raw);
  assert.deepEqual(await inventory(dir), stored, 'a cold comparison is not a new Run or write');
  assert.equal(
    (await read(dir, { left: right, right: left, notice }, pin.authority)).value.correction
      .preferred,
    'left'
  );
  assert.equal(net.calls.length, count);
});

test('forged, mis-scoped, wrong originals, mirrored and redirected retained notices cannot supersede', async (t) => {
  const pin = key(),
    forged = key(),
    spoofedUrl = origin + '/spoofed',
    fieldUrl = origin + '/incorrect-field',
    claimUrl = origin + '/incorrect-original',
    mirrorUrl = otherOrigin + '/correction',
    redirectUrl = origin + '/redirected',
    selfRedirectUrl = origin + '/redirected-in-place',
    wrongLineUrl = origin + '/wrong-line';
  const genuineBody = signedNotice(pin);
  let visits = 0;
  const fixtures = [
    ['forged', spoofedUrl, signedNotice(forged), 'publisher-signature-unverified'],
    [
      'wrong-field',
      fieldUrl,
      signedNotice({ ...pin, move: { scope: { ...scope, field: 'price' } } }),
      'notice-scope-mismatch'
    ],
    [
      'wrong-original',
      claimUrl,
      signedNotice({
        ...pin,
        move: { previous: { url: before, sha256: '0'.repeat(64), line: 2 } }
      }),
      'notice-originals-mismatch'
    ],
    ['mirror', mirrorUrl, genuineBody, 'publisher-origin-mismatch'],
    [
      'wrong-line',
      wrongLineUrl,
      signedNotice({
        ...pin,
        move: { replacement: { url: after, sha256: sha256(body(secondValue)), line: 1 } }
      }),
      'notice-originals-mismatch'
    ]
  ];
  const net = mockWebNetwork(t, {
    routes: withRobots({
      [before]: { body: body(firstValue) },
      [after]: { body: body(secondValue) },
      [redirectUrl]: { status: 302, headers: { location: correction } },
      [selfRedirectUrl]: () =>
        visits++ === 0
          ? { status: 302, headers: { location: selfRedirectUrl } }
          : { body: genuineBody },
      [correction]: { body: genuineBody },
      ...Object.fromEntries(fixtures.map(([, url, bytes]) => [url, { body: bytes }]))
    })
  });
  const dir = await project(t),
    left = await acquire(dir, 'old', before),
    right = await acquire(dir, 'new', after);
  for (const [id, url, , expected] of [
    ...fixtures,
    ['redirect', redirectUrl, null, 'publisher-transport-not-direct'],
    ['self-redirect', selfRedirectUrl, null, 'publisher-transport-not-direct']
  ]) {
    const notice = {
      ...(await acquire(
        dir,
        id,
        url,
        id === 'redirect' ? { allowedRedirectUrls: [correction] } : {}
      )),
      line: 1
    };
    const count = net.calls.length;
    const result = (await read(dir, { left, right, notice }, pin.authority)).value;
    assert.equal(result.status, 'unresolved', id);
    assert.equal(result.correction.reason, expected, id);
    assert.ok(result.correction.reference.originalSha256);
    assert.equal(net.calls.length, count);
  }
  await assert.rejects(read(dir, { left, right, supersedes: right }, pin.authority), {
    status: 1,
    stderr: /SOURCE_COMPARE_SELECTION_INVALID/
  });
});

test('known failure, unknown dispatch, cross-project references and corrupt originals stay unresolved', async (t) => {
  const failedUrl = origin + '/forbidden',
    pendingUrl = origin + '/pending',
    pin = key(),
    controller = new AbortController();
  const net = mockWebNetwork(t, {
    routes: withRobots({
      [before]: { body: body(firstValue) },
      [after]: { body: body(secondValue) },
      [failedUrl]: { status: 403, body: '' },
      [pendingUrl]: () => {
        setImmediate(() => controller.abort());
        return { hang: true };
      }
    })
  });
  const dir = await project(t),
    other = await project(t),
    left = await acquire(dir, 'observed', before),
    otherOnly = await acquire(other, 'other-only', after);
  await assert.rejects(acquire(dir, 'failed', failedUrl));
  await assert.rejects(acquire(dir, 'unknown-dispatch', pendingUrl, { signal: controller.signal }));
  const noPlan = join(dir, 'web-acquisitions', 'claimed-without-plan');
  await mkdir(noPlan);
  const right = await acquire(dir, 'corrupt', after);
  await writeFile(
    join(dir, 'sources', 'objects', sha256(body(secondValue)) + '.bin'),
    'damaged retained bytes'
  );
  const count = net.calls.length;
  const safeLeft = (await read(dir, { left, right: left })).value.left;
  for (const [selected, reason] of [
    [{ acquisitionId: 'failed', url: failedUrl, line: 2 }, 'acquisition-failed'],
    [{ acquisitionId: 'unknown-dispatch', url: pendingUrl, line: 2 }, 'acquisition-unknown'],
    [{ acquisitionId: 'claimed-without-plan', url: pendingUrl, line: 2 }, 'acquisition-unknown'],
    [otherOnly, 'acquisition-missing'],
    [{ ...left, url: after }, 'source-not-in-acquisition'],
    [right, 'acquisition-not-verified']
  ]) {
    const result = (await read(dir, { left, right: selected }, pin.authority)).value;
    assert.equal(result.status, 'unresolved', selected.acquisitionId);
    assert.equal(result.right.reason, reason, selected.acquisitionId);
    assert.deepEqual(
      result.left,
      safeLeft,
      'a failed counterpart must not erase a verified original'
    );
  }
  assert.equal(net.calls.length, count);
});
