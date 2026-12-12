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
  ['早报', '[2026-12-02T20:30:00+08:00, 2026-12-04T08:30:00+08:00]'],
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
    read('gui-server.mjs'),
    /dailyBriefLabel\(question\)\?\[\]:daily\.baselineCandidates\(occurrence\)/
  );
  strictAssert.match(
    read('conversation.mjs'),
    /dailyResearch\?\.baseline&&!dailyBriefLabel\(text\)/
  );
});

test('early brief includes overnight news, freezes late starts, and does not reach past as-of', () => {
  const context = { date: '2026-12-10', baseline: daily.baseline };
  const late = buildDailyQuestion('【早报】本期', context, previous, {
    ...brief,
    asOf: '2026-12-10T02:10:00Z'
  });
  strictAssert.match(late, /\[2026-12-08T20:30:00\+08:00, 2026-12-10T08:30:00\+08:00\]/);
  strictAssert.match(late, /Prefer news after 2026-12-09T20:00:00\+08:00/);
  strictAssert.doesNotMatch(late, /LAST_ISSUE|Prior report|Prior baseline/);
  const early = buildDailyQuestion('【早报】本期', context, previous, {
    ...brief,
    asOf: '2026-12-10T00:10:00Z'
  });
  strictAssert.match(early, /\[2026-12-08T20:30:00\+08:00, 2026-12-10T08:10:00\+08:00\]/);
});

for (const label of ['早报', '晚报']) {
  test(label + ' tells the reporter to omit missing prior coverage and raw citation tokens', () => {
    const text = buildDailyQuestion('【' + label + '】本期', { ...daily, baseline: null }, '', brief);
    strictAssert.match(text, /omit comparisons and do not tell the reader it was missing/);
    strictAssert.match(
      text,
      /Keep public source links beside claims; do not expose raw internal tool or citation tokens/
    );
    strictAssert.doesNotMatch(text, /Prior baseline: none|new baseline/);
  });
}
