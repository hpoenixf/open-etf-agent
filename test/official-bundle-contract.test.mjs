import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const stage = new URL('../scripts/deploy/stage-cli-download.sh', import.meta.url);
const archiveName = 'open-etf-agent.tar.gz';
const releaseName = 'fundlix-linux-x64.tar.gz';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const receipt = [
  'version=1.5.1',
  'commit=' + '1'.repeat(40),
  'tree=' + '2'.repeat(40),
  'node=26.15.1',
  'npm=11.21.3',
  'platform=linux/x64',
  'lock_sha256=' + '3'.repeat(64),
  ''
].join('\n');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fundlix-official-bundle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const build = join(dir, 'build');
  const output = join(dir, 'out');
  mkdirSync(build);
  writeFileSync(join(build, 'release.receipt'), receipt);
  execFileSync('tar', ['czf', archiveName, 'release.receipt'], { cwd: build });
  const bytes = readFileSync(join(build, archiveName));
  writeFileSync(join(build, 'SHA256SUMS'), `${digest(bytes)}  ${archiveName}\n`);
  return { build, output, bytes };
}

function prepare(build, output) {
  return spawnSync('bash', [stage.pathname, build, output], { encoding: 'utf8' });
}

test('staging copies only the reviewed tarball with a checksum for its public filename', (t) => {
  const { build, output, bytes } = fixture(t);
  const result = prepare(build, output);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(join(output, releaseName)), bytes);
  assert.equal(
    readFileSync(join(output, 'SHA256SUMS'), 'utf8'),
    `${digest(bytes)}  ${releaseName}\n`
  );
  assert.notEqual(prepare(build, output).status, 0);
  assert.deepEqual(readFileSync(join(output, releaseName)), bytes);
});

test('a changed archive checksum does not produce an installable download', (t) => {
  const { build, output, bytes } = fixture(t);
  writeFileSync(join(build, archiveName), Buffer.concat([bytes, Buffer.from('drift')]));
  const result = prepare(build, output);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /checksum mismatch/);
  assert.equal(existsSync(output), false);
});

test('a replaced sidecar receipt cannot certify another candidate', (t) => {
  const { build, output } = fixture(t);
  writeFileSync(join(build, 'release.receipt'), receipt.replace('version=1.5.1', 'version=1.5.2'));
  const result = prepare(build, output);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Embedded release receipt mismatch/);
  assert.equal(existsSync(output), false);
});

test('the existing CI uploads only from the isolated release candidate lane', () => {
  const file = new URL('../.github/workflows/quickstart.yml', import.meta.url);
  const yaml = readFileSync(file, 'utf8');
  const staging = yaml.split('- name: Prepare the immutable candidate download\n')[1];
  assert.match(staging, /matrix.release == true &&/);
  assert.match(staging, /github.event_name == 'workflow_dispatch'/);
  assert.match(
    staging,
    /github.event_name == 'push' && !github.event.forced && !github.event.deleted/
  );
  assert.match(staging, /publication intent already matches this version/);
  assert.match(staging, /outputs.asset_dir != ''/);
  assert.match(staging, /startsWith\(github.ref, 'refs\/heads\/release\/'\)/);
  assert.match(staging, /commit=\$GITHUB_SHA/);
  assert.match(staging, /cli-install-smoke.sh "\$BUILD_DIR"/);
  assert.match(staging, /if: steps\.candidate-download\.outcome == 'success'/);
  assert.match(staging, /uses: actions\/upload-artifact@[a-f0-9]{40}/);
  assert.match(staging, /overwrite: false/);
  assert.match(yaml, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(staging, /build-open-release|contents: write/);
});
