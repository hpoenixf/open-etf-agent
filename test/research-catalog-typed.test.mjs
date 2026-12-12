import assert from 'node:assert/strict';
import test from 'node:test';
import * as publicMenu from '../src/research-tool-menu.mjs';
import * as typedMenu from '../src/tools/research-tool-menu.mts';
import * as publicIntent from '../src/research-intent.mjs';
import * as typedIntent from '../src/tools/research-intent.mts';
import { sha256 } from '../src/source.mjs';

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
