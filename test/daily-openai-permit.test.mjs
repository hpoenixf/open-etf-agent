import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  DAILY_OPENAI_TRIAL_FILE,
  readDailyOpenAIApproval,
  permitsDailyOpenAIOccurrence,
  requireCurrentDailyOpenAIApproval
} from '../src/gui-host/daily-openai-permit.mts';

const due = Date.UTC(new Date().getUTCFullYear() + 1, 0, 1, 1);
const question = '【早报】Summarize publicly known synthetic facts; invent nothing.';
const scope = {
  projectId: 'isolated-owner',
  configSha256: 'a'.repeat(64),
  watchId: 'watch-one',
  revision: 2,
  scheduledAtMs: due
};
const create = () => ({
  profile: 'isolated-daily-openai-primary@1',
  scope: { ...scope, questionSha256: createHash('sha256').update(question).digest('hex') },
  route: {
    endpoint: 'https://api.openai.com/v1/responses',
    model: 'gpt-6.1-terra',
    serviceTier: 'default',
    maxModelCalls: 1,
    maxInputBytes: 16_384,
    maxOutputTokens: 1024
  },
  approved: { provider: true, cost: true, data: true, syntheticOnly: true },
  confirmedAtMs: due - 1000,
  expiresAtMs: due + 60_000
});
async function setup(t) {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/daily-openai-permit-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, DAILY_OPENAI_TRIAL_FILE);
  const save = async (record, mode = 0o600) => {
    const staged = file + '.next';
    await writeFile(staged, JSON.stringify(record), { flag: 'wx', mode });
    await rename(staged, file);
  };
  return { dir, file, save };
}
test('one approved watch revision and precise future occurrence cannot authorize a different owner, question or time', async (t) => {
  const { dir, save } = await setup(t);
  await save(create());
  const permit = await readDailyOpenAIApproval(dir);
  assert.equal(permitsDailyOpenAIOccurrence(permit, { ...scope, question }, due), true);
  for (const change of [
    { projectId: 'different-owner' },
    { configSha256: 'b'.repeat(64) },
    { watchId: 'watch-two' },
    { revision: 3 },
    { question: question + ' unapproved' },
    { scheduledAtMs: due + 60_000 }
  ])
    assert.equal(
      permitsDailyOpenAIOccurrence(permit, { ...scope, question, ...change }, due),
      false
    );
  for (const now of [due - 1, due + 60_000])
    assert.equal(permitsDailyOpenAIOccurrence(permit, { ...scope, question }, now), false);
  await requireCurrentDailyOpenAIApproval(dir, permit, () => due, 1);
  await assert.rejects(
    requireCurrentDailyOpenAIApproval(dir, permit, () => due, 2),
    {
      code: 'DAILY_OPENAI_APPROVAL_NOT_CURRENT'
    }
  );
});

test('revocation or replacing bytes rejects an existing approval in a new process', async (t) => {
  const { dir, file, save } = await setup(t);
  await save(create());
  const permit = await readDailyOpenAIApproval(dir);
  const moduleUrl = new URL('../src/gui-host/daily-openai-permit.mts', import.meta.url).href;
  const cold = () =>
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { requireCurrentDailyOpenAIApproval } from ${JSON.stringify(moduleUrl)};
      try {
        await requireCurrentDailyOpenAIApproval(process.argv[1], JSON.parse(process.argv[2]), () => Number(process.argv[3]), 1);
        console.log('current');
      } catch (error) { console.log(error.code); }`,
        dir,
        JSON.stringify(permit),
        String(due)
      ],
      { encoding: 'utf8' }
    ).trim();
  assert.equal(cold(), 'current');
  await save({ ...create(), expiresAtMs: due + 60_001 });
  assert.equal(cold(), 'DAILY_OPENAI_APPROVAL_NOT_CURRENT');
  await rm(file);
  assert.equal(cold(), 'DAILY_OPENAI_APPROVAL_NOT_CURRENT');
});

test('outside route, late or absent consent, excessive budget and unsafe paths fail closed', async (t) => {
  const { dir, file, save } = await setup(t);
  const bad = [
    { ...create(), confirmedAtMs: due },
    { ...create(), expiresAtMs: due + 31 * 60_000 },
    { ...create(), approved: { ...create().approved, cost: false } },
    { ...create(), approved: { ...create().approved, syntheticOnly: false } },
    { ...create(), route: { ...create().route, endpoint: 'https://example.invalid/v1/responses' } },
    { ...create(), route: { ...create().route, maxModelCalls: 2 } },
    { ...create(), route: { ...create().route, serviceTier: 'priority' } },
    {
      ...create(),
      scope: { ...create().scope, scheduledAtMs: Date.now() - 5000 },
      confirmedAtMs: Date.now() - 60_000,
      expiresAtMs: Date.now() + 60_000
    },
    { ...create(), apiKey: 'never put a credential in this file' }
  ];
  for (const record of bad) {
    await save(record);
    await assert.rejects(readDailyOpenAIApproval(dir), { code: 'DAILY_OPENAI_APPROVAL_INVALID' });
  }
  await save(create(), 0o644);
  await assert.rejects(readDailyOpenAIApproval(dir), { code: 'DAILY_OPENAI_APPROVAL_INVALID' });
  const alt = file + '.other';
  await rename(file, alt);
  await symlink(alt, file);
  await assert.rejects(readDailyOpenAIApproval(dir), { code: 'DAILY_OPENAI_APPROVAL_INVALID' });
});
