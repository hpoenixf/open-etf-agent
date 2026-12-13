import { strict as strictAssert } from 'node:assert';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { buildDailyQuestion } from '../src/conversation-daily-context.mjs';

const previous = 'LAST_ISSUE_SHOULD_NOT_APPEAR 中国测试';
const daily = { date: '2026-12-04', baseline: { date: '2026-12-03', sha256: 'a'.repeat(64) } };
const brief = {
  skill: { id: 'brief', version: '1', text: 'Current instruction' },
  asOf: '2026-12-04T12:00:00Z'
};
for (const [label, window] of [
  ['早报', '2026-12-03T00:00:00+08:00'],
  ['晚报', '2026-12-04T00:00:00+08:00']
]) {
  test(label + ' ignores previously injected report and keeps its evidence window', () => {
    const text = buildDailyQuestion('【' + label + '】本期', daily, previous, brief);
    strictAssert.match(text, /Produce this report independently/);
    strictAssert.match(text, /Current instruction/);
    strictAssert.ok(text.includes(window));
    strictAssert.doesNotMatch(text, /LAST_ISSUE|Prior report|Prior baseline/);
  });
  test(label + ' stays isolated even if optional skill is off', () => {
    const text = buildDailyQuestion(label + '：本期', daily, previous);
    strictAssert.doesNotMatch(text, /LAST_ISSUE|Prior report|Prior baseline/);
  });
}
test('other daily tracking still retains the requested baseline', () => {
  const text = buildDailyQuestion('跟踪基金公告变化', daily, previous);
  strictAssert.match(text, /Prior report:/);
  strictAssert.ok(text.includes(previous));
});
test('briefs skip prior report lookup at both host and admission boundaries', () => {
  const read = (p) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');
  strictAssert.match(
    read('gui-host/server.mts'),
    /dailyBriefLabel\(question\)\s*\?\s*\[\]\s*:\s*await\s+daily\.baselineCandidates\(occurrence\)/
  );
  strictAssert.match(
    read('conversation/service.mts'),
    /if \(daily\?\.baseline && !dailyBriefLabel\(text\)\) \{\s*const b = daily\.baseline;\s*const previous = await readDailyConversationBaseline\(/
  );
});
