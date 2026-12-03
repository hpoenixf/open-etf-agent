import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile), root = await mkdtemp(join(tmpdir(), 'v140-acceptance-'));
const cli = new URL('../../src/announcement-revisions-cli.mjs', import.meta.url).pathname;
const project = join(root, 'project');
async function run(...args) { return JSON.parse((await exec(process.execPath, [cli, ...args, '--project', project], { maxBuffer: 8 * 1024 * 1024 })).stdout); }
try {
  const init = await run('demo', 'init'), stopped = await run('demo', 'work', '--stop-after-part');
  const resumed = await run('demo', 'resume'), repeated = await run('demo', 'resume');
  assert.equal(init.pendingReviews, 0); assert.equal(init.reviewCount, 1); assert.equal(init.revisionCount, 2);
  assert.equal(stopped.workerStatus, 'interrupted'); assert.equal(resumed.status, 'completed');
  assert.deepEqual(stopped.output.delivery.parts, resumed.output.delivery.parts);
  assert.deepEqual(repeated.output.delivery.parts, resumed.output.delivery.parts);
  assert.equal(resumed.notifications, 0); assert.equal(repeated.notifications, 0); assert.equal(repeated.modelCalls, 0);
  assert.equal((await readdir(join(project, 'tasks'))).length, 1);
  assert.match(resumed.output.report.text, /0\.47%.*0\.54%/);
  process.stdout.write(JSON.stringify({ candidate: '1.0.40', status: 'passed', node: process.version, network: 'none', paidCalls: 0,
    originalAndCorrectedRevisions: 2, noticeOnlyReviews: init.pendingReviews, reviewsAcrossShareClasses: init.reviewCount,
    retainedParts: resumed.output.delivery.parts.length, resumedNotifications: resumed.notifications, terminalReplayCalls: repeated.modelCalls,
    nativeTasks: 1, sourceScope: 'extracted minimum facts; synthetic arrival events and model; no complete PDF' }) + '\n');
} finally { await rm(root, { recursive: true, force: true }); }
