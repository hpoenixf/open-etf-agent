import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { writePaidRunDiagnostic } from '../scripts/acceptance/paid-run-diagnostics.mjs';

const fact = (stage, code, usageReceiptComplete = false) => ({
  stage,
  durationMs: 3,
  code,
  usageReceiptComplete
});
const grants = [fact('authorization', 'authorized'), fact('reservation', 'held')];
const issued = [...grants, fact('physical-dispatch', 'attempted')];

test('paid acceptance publishes only the five allowed fields and never rewrites a sample', async (t) => {
  const directory = await mkdtemp(resolve('.paid-diagnostics-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const observations = [
    ...issued,
    fact('provider-receipt', 'response-received', true),
    fact('cold-read', 'verified')
  ];
  const args = { directory, workflow: 'pdf', sample: 1, observations };
  const original = await writePaidRunDiagnostic(args);
  const bytes = await readFile(original);
  assert.deepEqual(
    JSON.parse(bytes),
    observations.map((row) => ({ sampleId: 'pdf-001', ...row }))
  );
  assert.equal((await stat(original)).mode & 0o777, 0o600);
  await assert.rejects(writePaidRunDiagnostic(args), { code: 'EEXIST' });
  assert.deepEqual(await readFile(original), bytes);
  assert.deepEqual(await readdir(directory), ['pdf-001.safe.json']);
});

test('paid acceptance cannot encode arbitrary strings, private metadata or a fictitious receipt', async (t) => {
  const directory = await mkdtemp(resolve('.paid-diagnostics-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const params of [
    { sample: 'test-account@example.invalid' },
    { workflow: 'provider-CUSTOMER' },
    { observations: [fact('authorization', 'PROMPT_MUST_NOT_APPEAR')] },
    { observations: [{ ...grants[0], prompt: 'private data' }] },
    { observations: [{ ...grants[0], durationMs: Infinity }] },
    { observations: [{ ...grants[0], durationMs: 1.5 }] },
    { observations: [grants[0], fact('physical-dispatch', 'attempted')] },
    {
      observations: [
        ...grants,
        fact('physical-dispatch', 'refused-before-dispatch'),
        fact('provider-receipt', 'outcome-unknown')
      ]
    },
    { observations: [...issued, fact('provider-receipt', 'outcome-unknown', true)] },
    { observations: [grants[0], grants[0]] }
  ])
    await assert.rejects(
      writePaidRunDiagnostic({
        directory,
        workflow: 'daily-watch',
        sample: 1,
        observations: issued,
        ...params
      }),
      /^Error: PAID_ACCEPTANCE_DIAGNOSTIC_INVALID$/
    );
  assert.deepEqual(await readdir(directory), []);
});
