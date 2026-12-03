import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createResearchProject, inspectResearchTask } from '../src/research-project.mjs';
import { announcementIdentity, validateAnnouncementEvent, readAnnouncementInput, pollAnnouncementInput, listAnnouncementReviews, submitAnnouncementReview, readAnnouncementReview } from '../src/announcement-revisions.mjs';
import { ANNOUNCEMENT_DEMO_INPUT } from '../src/announcement-revisions-demo.mjs';
import { RESEARCH_DELIVERY } from '../src/research-delivery-parts.mjs';
import { openSession } from '../src/session.mjs';

const input = await readAnnouncementInput(ANNOUNCEMENT_DEMO_INPUT), clone = value => structuredClone(value);
const execute = promisify(execFile), cli = new URL('../src/announcement-revisions-cli.mjs', import.meta.url).pathname;
async function setup(t) {
  const projectDir = await mkdtemp(join(tmpdir(), 'announcement-test-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await createResearchProject({ directory: projectDir, config: { schemaVersion: 'research-project@1', gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'announcement-replay' }, capabilities: ['report'], researchDelivery: RESEARCH_DELIVERY } });
  return projectDir;
}
async function onlyReview(projectDir) {
  const list = await listAnnouncementReviews({ projectDir });
  assert.equal(list.reports.length, 1); assert.equal(list.reports[0].reviews.length, 1);
  return list.reports[0].reviews[0];
}
test('subject, period and content revision identities ignore class listing IDs and unchanged cover dates', () => {
  const [original, correctedA, correctedC] = input.events.slice(2);
  assert.equal(original.document.coverDate, correctedA.document.coverDate);
  assert.equal(original.document.sentDate, correctedA.document.sentDate);
  assert.notEqual(announcementIdentity(original).revisionId, announcementIdentity(correctedA).revisionId);
  assert.equal(announcementIdentity(correctedA).revisionId, announcementIdentity(correctedC).revisionId);
  const changedPeriod = clone(correctedA); changedPeriod.period = { kind: 'quarterly', start: '2026-04-01', end: '2026-06-30' };
  assert.notEqual(announcementIdentity(changedPeriod).reportId, announcementIdentity(correctedA).reportId);
});
test('notice only remains pending verification and discovery never submits a research task', async t => {
  const projectDir = await setup(t);
  const poll = await pollAnnouncementInput({ projectDir, events: input.events.slice(0, 2) });
  const list = await listAnnouncementReviews({ projectDir });
  assert.equal(poll.dispatched, false); assert.equal(poll.reviews, 0);
  assert.equal(list.reports[0].status, 'pending-verification'); assert.equal(list.reports[0].noticeCount, 1);
  assert.deepEqual(await readdir(join(projectDir, 'tasks')), []);
  await assert.rejects(submitAnnouncementReview({ projectDir, revisionId: announcementIdentity(input.events[3]).revisionId }), { code: 'ANNOUNCEMENT_REVIEW_NOT_VERIFIED' });
});
test('A/C discovery is deduplicated to one review and exact repeated events add nothing', async t => {
  const projectDir = await setup(t);
  const first = await pollAnnouncementInput({ projectDir, events: input.events });
  const repeated = await pollAnnouncementInput({ projectDir, events: input.events });
  assert.equal(first.reviews, 1); assert.equal(first.inserted, 5); assert.equal(repeated.inserted, 0); assert.equal(repeated.duplicates, 5);
  await onlyReview(projectDir);
  assert.deepEqual(await readdir(join(projectDir, 'tasks')), []);
});
test('out-of-order corrected document waits for its bound original, then creates a single review', async t => {
  const projectDir = await setup(t);
  await pollAnnouncementInput({ projectDir, events: input.events.slice(3) });
  const before = await listAnnouncementReviews({ projectDir });
  assert.equal(before.reports[0].status, 'pending-verification'); assert.equal(before.reports[0].reviews.length, 0);
  await pollAnnouncementInput({ projectDir, events: [input.events[2]] }); await onlyReview(projectDir);
});
test('conflicting event reuse is rejected and entire discovery batch rolls back', async t => {
  const projectDir = await setup(t);
  await pollAnnouncementInput({ projectDir, events: [input.events[0]] });
  const changed = clone(input.events[0]); changed.notice.section = '9.9';
  await assert.rejects(pollAnnouncementInput({ projectDir, events: [input.events[2], changed] }), { code: 'ANNOUNCEMENT_EVENT_CONFLICT' });
  assert.equal((await listAnnouncementReviews({ projectDir })).reports[0].revisionCount, 0);
});
test('same digest with different extracted facts fails instead of silently replacing evidence', async t => {
  const projectDir = await setup(t); await pollAnnouncementInput({ projectDir, events: input.events });
  const changed = clone(input.events[3]); changed.eventId = 'new-conflicting-fact'; changed.document.facts[0].value = '999';
  await assert.rejects(pollAnnouncementInput({ projectDir, events: [changed] }), { code: 'ANNOUNCEMENT_REVISION_CONFLICT' });
});
test('unmapped share class, impossible dates, extra data and credential-bearing URLs are rejected', () => {
  const a = clone(input.events[3]); a.listing.shareClassCode = 'unknown'; assert.throws(() => validateAnnouncementEvent(a), { code: 'ANNOUNCEMENT_LISTING_UNBOUND' });
  const b = clone(input.events[3]); b.period.end = '2026-02-30'; assert.throws(() => validateAnnouncementEvent(b), { code: 'ANNOUNCEMENT_PERIOD_INVALID' });
  const c = clone(input.events[3]); c.prompt = 'not part of the contract'; assert.throws(() => validateAnnouncementEvent(c), { code: 'ANNOUNCEMENT_EVENT_INVALID' });
  const d = clone(input.events[3]); d.document.url = 'https://username:password@example.invalid/data.pdf'; assert.throws(() => validateAnnouncementEvent(d), { code: 'ANNOUNCEMENT_DOCUMENT_INVALID' });
});
test('a changed subject/share mapping cannot rebind an existing fund identity', async t => {
  const projectDir = await setup(t); await pollAnnouncementInput({ projectDir, events: [input.events[0]] });
  const changed = clone(input.events[2]); changed.subject.name = 'Different fund';
  await assert.rejects(pollAnnouncementInput({ projectDir, events: [changed] }), { code: 'ANNOUNCEMENT_SUBJECT_CONFLICT' });
  const alias = clone(input.events[3]); alias.subject.id = 'mistaken-share-class-as-fund';
  await assert.rejects(pollAnnouncementInput({ projectDir, events: [alias] }), { code: 'ANNOUNCEMENT_SHARE_CLASS_SUBJECT_CONFLICT' });
});
test('revision cycles cannot manufacture a verified baseline', async t => {
  const projectDir = await setup(t), a = clone(input.events[3]), b = clone(input.events[4]);
  a.document.previousContentSha256 = 'a'.repeat(64); b.document.contentSha256 = 'a'.repeat(64);
  b.document.previousContentSha256 = a.document.contentSha256;
  await pollAnnouncementInput({ projectDir, events: [a, b] });
  const list = await listAnnouncementReviews({ projectDir });
  assert.equal(list.reports[0].reviews.length, 0); assert.equal(list.reports[0].status, 'pending-verification');
});
test('crash after binding before task admission resumes the same Run; repeated submit is zero-dispatch', async t => {
  const projectDir = await setup(t); await pollAnnouncementInput({ projectDir, events: input.events });
  const { revisionId, runId } = await onlyReview(projectDir);
  await assert.rejects(submitAnnouncementReview({ projectDir, revisionId, onBound() { throw new Error('synthetic interruption'); } }), /synthetic interruption/);
  assert.equal((await readAnnouncementReview({ projectDir, revisionId })).status, 'admission-pending');
  const submitted = await submitAnnouncementReview({ projectDir, revisionId });
  const retry = await submitAnnouncementReview({ projectDir, revisionId });
  assert.equal(submitted.runId, runId); assert.equal(retry.runId, runId); assert.equal(retry.reused, true); assert.equal(retry.dispatched, false);
  assert.equal((await readdir(join(projectDir, 'tasks'))).length, 1);
  const task = await inspectResearchTask({ projectDir, runId });
  assert.deepEqual(task.run.rootUsage, { model: 0, tool: 0 });
});
test('late A/C mirror provenance cannot change prepared source bytes after interruption before binding', async t => {
  const projectDir = await setup(t); await pollAnnouncementInput({ projectDir, events: input.events });
  const { revisionId } = await onlyReview(projectDir); let manifest;
  await assert.rejects(submitAnnouncementReview({ projectDir, revisionId, onFactsPrepared(value) { manifest = value.sourceManifestSha256; throw new Error('synthetic-before-binding'); } }), /synthetic-before-binding/);
  const mirror = clone(input.events[4]); mirror.eventId = 'synthetic-late-mirror';
  mirror.document.url = 'https://a.example.invalid/synthetic-corrected.pdf';
  await pollAnnouncementInput({ projectDir, events: [mirror] });
  const submitted = await submitAnnouncementReview({ projectDir, revisionId });
  assert.equal(submitted.sourceManifestSha256, manifest); await onlyReview(projectDir);
});
test('submitting two independent callers preserves one native task and frozen evidence binding', async t => {
  const projectDir = await setup(t); await pollAnnouncementInput({ projectDir, events: input.events });
  const { revisionId } = await onlyReview(projectDir);
  const results = await Promise.allSettled([submitAnnouncementReview({ projectDir, revisionId }), submitAnnouncementReview({ projectDir, revisionId })]);
  assert.ok(results.some(result => result.status === 'fulfilled'));
  // If the original Session owner is busy a caller may retry; no duplicate task.
  const result = await submitAnnouncementReview({ projectDir, revisionId });
  assert.equal(result.reused, true); assert.equal((await readdir(join(projectDir, 'tasks'))).length, 1);
});
test('immutable task written before Session admission remains pending and resumes its original identity', async t => {
  const projectDir = await setup(t); await pollAnnouncementInput({ projectDir, events: input.events });
  const { revisionId, runId } = await onlyReview(projectDir);
  await submitAnnouncementReview({ projectDir, revisionId });
  // Synthetic reconstruction of the native admission window: the immutable
  // task exists, but the initialized Session has not yet created its Run row.
  const directory = join(projectDir, 'sessions', runId);
  await rm(directory, { recursive: true });
  const empty = await openSession({ directory }); empty.close();
  assert.equal((await readAnnouncementReview({ projectDir, revisionId })).status, 'admission-pending');
  assert.equal((await submitAnnouncementReview({ projectDir, revisionId })).runId, runId);
  const task = await inspectResearchTask({ projectDir, runId });
  assert.deepEqual(task.run.rootUsage, { model: 0, tool: 0 });
  assert.equal((await readdir(join(projectDir, 'tasks'))).length, 1);
});
test('CLI cold restart preserves first committed part and never repeats completed review delivery', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'announcement-cli-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const projectDir = join(directory, 'project');
  const command = async (...args) => JSON.parse((await execute(process.execPath, [cli, ...args, '--project', projectDir], { maxBuffer: 4 * 1024 * 1024 })).stdout);
  const initialized = await command('demo', 'init');
  assert.equal(initialized.pendingStatus, 'pending-verification'); assert.equal(initialized.reviewCount, 1);
  const first = await command('demo', 'work', '--stop-after-part');
  assert.equal(first.workerStatus, 'interrupted'); assert.equal(first.output.delivery.parts.length, 1);
  const part = first.output.delivery.parts[0];
  const resumed = await command('demo', 'resume');
  assert.equal(resumed.status, 'completed'); assert.deepEqual(resumed.output.delivery.parts, [part]);
  assert.equal(resumed.notifications, 0); assert.match(resumed.output.report.text, /0\.47%.*0\.54%/);
  const repeated = await command('demo', 'resume');
  assert.equal(repeated.modelCalls, 0); assert.equal(repeated.notifications, 0); assert.equal(repeated.resumed, false);
  assert.deepEqual(repeated.output.delivery.parts, [part]);
});
