import assert from 'node:assert/strict';
import test from 'node:test';
import * as publicMenu from '../src/tools/research-tool-menu.mts';
import * as typedMenu from '../src/tools/research-tool-menu.mts';
import * as publicIntent from '../src/tools/research-intent.mts';
import * as typedIntent from '../src/tools/research-intent.mts';
import { sha256 } from '../src/artifacts/source.mts';

test('stable menu and intent imports resolve to the strict production functions', () => {
  assert.deepEqual(Object.keys(publicMenu).sort(), Object.keys(typedMenu).sort());
  assert.deepEqual(Object.keys(publicIntent).sort(), Object.keys(typedIntent).sort());
  for (const key of Object.keys(publicMenu)) assert.equal(publicMenu[key], typedMenu[key]);
  for (const key of Object.keys(publicIntent)) assert.equal(publicIntent[key], typedIntent[key]);
});

test('persisted menu bytes, host definition identity and deterministic order survive projection', () => {
  const menu = publicMenu.planResearchToolMenu({
    question: '禁止联网，打开 PDF 并检查 CSV，画一张图。',
    localText: true,
    localPdf: true,
    method: true
  });
  const bytes =
    '{"schemaVersion":"on-demand@1","online":false,"initial":["local-text","local-pdf","chart","csv","method"]}';
  assert.equal(JSON.stringify(menu), bytes);
  assert.equal(publicMenu.isResearchToolMenu(JSON.parse(bytes)), true);
  const reversed = { ...menu, initial: [...menu.initial].reverse() };
  assert.equal(publicMenu.isResearchToolMenu(reversed), false);
  const publicSearch = Object.freeze({ name: 'public_web_search', scope: 'only registered' });
  const pdf = Object.freeze({ name: 'read_pdf_page', scope: 'old original' });
  const text = Object.freeze({ name: 'read_page', scope: 'old original' });
  const chart = Object.freeze({ name: 'build_financial_chart', scope: 'true capability' });
  assert.deepEqual(
    publicMenu.projectResearchToolMenu([chart, publicSearch, text, pdf], menu, [], {
      rounds: 0,
      controlled: false
    }),
    [chart, text, pdf]
  );
  const result = publicMenu.projectResearchToolMenu([pdf, text, chart, publicSearch], menu, [], {
    rounds: 0,
    controlled: false
  });
  assert.equal(result[0], pdf);
  assert.equal(result[1], text);
  assert.equal(result[2], chart);
  assert.equal(JSON.stringify(menu), bytes);
});

test('a first intent receipt rereads by the original paired call and cannot be replaced by prose or another call', async () => {
  const call = {
    id: 'intent-proof',
    name: publicIntent.RESEARCH_INTENT_TOOL,
    arguments: { intent: 'deep' }
  };
  const messages = [
    { role: 'user', content: 'Only use an authorized original.' },
    { role: 'assistant', calls: [call] }
  ];
  const tool = publicIntent.researchIntentTool(() => ({ messages }));
  const receipt = await tool.execute(call.arguments, { callId: call.id });
  const frozen = '{"kind":"auto-intent@1","intent":"deep"}';
  assert.equal(JSON.stringify(receipt), frozen);
  const before = JSON.stringify(messages);
  await tool.verifyResult(JSON.parse(frozen), { call });
  assert.equal(JSON.stringify(await tool.reconcile(call.arguments, { callId: call.id })), frozen);
  await assert.rejects(tool.verifyResult({ ...receipt, intent: 'research' }, { call }), {
    code: 'RESEARCH_INTENT_RECEIPT_CHANGED'
  });
  const text = 'Deterministic synthetic original.';
  const original = { id: 'original', name: 'read_page', arguments: {} };
  const outcome = {
    role: 'tool',
    callId: original.id,
    result: {
      callId: original.id,
      status: 'succeeded',
      dispatched: true,
      value: { sourceId: 'doc@r1:p1', documentId: 'doc', page: 1, sha256: sha256(text), text }
    }
  };
  const paired = {
    role: 'tool',
    callId: call.id,
    result: { callId: call.id, status: 'succeeded', dispatched: true, value: receipt }
  };
  const history = [...messages, paired, { role: 'assistant', calls: [original] }, outcome];
  assert.equal(publicIntent.readResearchIntent(history), 'deep');
  assert.equal(
    publicIntent.readResearchIntent([...messages, { ...paired, callId: 'mismatch' }]),
    'direct'
  );
  assert.deepEqual(
    publicIntent.readDeepResearchProgress(
      publicIntent.researchProfileFor('deep', publicIntent.DEEP_EVIDENCE_REVISION),
      { messages: history }
    ),
    {
      schemaVersion: 'evidence-milestones@1',
      phase: 'originals-read',
      originalsRead: 1,
      settledSourceChecks: 1,
      unavailableSourceChecks: 0
    }
  );
  assert.equal(JSON.stringify(messages), before);
});

test('native promises and old readers use identical intent bytes; lost mid-run proof never replays', async (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const text = 'A synthetic original source receipt.';
  const source = { id: 'source', name: 'read_page', arguments: {} };
  const choice = {
    id: 'promote',
    name: publicIntent.RESEARCH_INTENT_TOOL,
    arguments: { intent: 'deep' }
  };
  const frame = {
    role: 'tool',
    callId: source.id,
    result: {
      callId: source.id,
      status: 'succeeded',
      dispatched: true,
      value: {
        sourceId: 'document:p1',
        documentId: 'document',
        page: 1,
        sha256: sha256(text),
        text
      }
    }
  };
  const snapshot = {
    messages: [
      { role: 'user', content: 'Compare the accepted original.' },
      { role: 'assistant', calls: [source] },
      frame,
      { role: 'assistant', calls: [choice] }
    ]
  };
  const run = {
    snapshot,
    definition: { rootLimits: { model: 12 }, deadlineAt: now + 9000, limits: { timeoutMs: 10000 } },
    rootUsage: { model: 3 }
  };
  let readProof = 0;
  let stored = run;
  const asyncReader = publicIntent.researchIntentTool(async () => snapshot, {
    readRun: async () => {
      readProof++;
      return stored;
    }
  });
  const legacyReader = publicIntent.researchIntentTool(() => snapshot, { readRun: () => run });
  const context = { callId: choice.id };
  const receipt = await asyncReader.execute(choice.arguments, context);
  assert.equal(
    JSON.stringify(receipt),
    JSON.stringify(await legacyReader.execute(choice.arguments, context))
  );
  assert.deepEqual(receipt, {
    kind: 'auto-midrun-intent@1',
    intent: 'deep',
    observedAt: now,
    modelUsed: 3
  });
  await asyncReader.verifyResult(receipt, { call: choice });
  assert.equal(readProof, 2);
  stored = undefined;
  assert.equal(await asyncReader.reconcile(choice.arguments, context), null);
  assert.equal(readProof, 2, 'reconciliation does not dispatch or open a new stored Run');
  await assert.rejects(asyncReader.verifyResult(receipt, { call: choice }), {
    code: 'RESEARCH_INTENT_RECEIPT_CHANGED'
  });
  assert.equal(readProof, 3);
});
