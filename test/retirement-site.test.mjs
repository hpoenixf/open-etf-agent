import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { checkedRetirement } from '../docs-site/retirement.mjs';

test('retirement trial pins the selected inputs, both targets and the complete contribution schedule', () => {
  const ref = JSON.parse(readFileSync('fixtures/wealth-life/reference-cases.v1.json', 'utf8'));
  const sample = ref.households.find((h) => h.id === 'pension-bridge');
  const input = [ref.assumptions, sample];
  const example = (...args) =>
    execFileSync(
      process.execPath,
      ['src/finance/planning/retirement-gap-cli.mts', '--example', ...args],
      { encoding: 'utf8', env: {} }
    );
  const normal = example(),
    paused = example('--pause-first-year');
  const { a, b, difference } = checkedRetirement(input, normal, paused);
  assert.equal(difference, 3600000);
  assert.equal(a.requiredPrincipalCents, b.requiredPrincipalCents);
  assert.throws(() => checkedRetirement(input, normal.replace('78000000', '78000001'), paused));
  const changed = JSON.parse(paused);
  changed.pausedMonths[0] = 13;
  assert.throws(() => checkedRetirement(input, normal, JSON.stringify(changed, null, 2) + '\n'));
  sample.retirement.stopAge++;
  assert.throws(() => checkedRetirement(input, normal, paused));
});
test('both public pages link to the peer month detail and display twelve monthly contributions', () => {
  for (const prefix of ['', 'zh-CN/']) {
    const html = readFileSync('docs-site/public/' + prefix + 'try/index.html', 'utf8');
    const details = html.split('id="saving-months"')[1].split('</table>')[0];
    assert.equal(details.match(/scope="row"/g)?.length, 12);
    assert.ok(details.includes('36,000'));
    assert.ok(details.includes(prefix ? '生活费另有来源' : 'Living costs are funded separately'));
    assert.ok(
      html.includes('href="' + (prefix ? '../../try/' : '../zh-CN/try/') + '#saving-months"')
    );
    assert.ok(html.includes('href="#saving-steady"'));
  }
});
