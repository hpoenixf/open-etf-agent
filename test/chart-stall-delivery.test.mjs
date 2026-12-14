import test from 'node:test';
import assert from 'node:assert/strict';
import { repeatedInvalidChartInput } from '../src/research-project/control-policy.mts';

const rejected = 'CHART_DATA_INVALID';
function chartGroup(entries) {
  const calls = entries.map(([id, arguments_]) => ({
    id,
    name: 'render_financial_chart',
    arguments: arguments_
  }));
  return [
    { role: 'assistant', calls },
    ...entries.map(([id, _arguments, outcome = rejected]) => ({
      role: 'tool',
      callId: id,
      result: {
        callId: id,
        dispatched: true,
        status: 'succeeded',
        value: {
          schemaVersion: 'agent-financial-chart@1',
          status: outcome === 'saved' ? 'saved' : 'unavailable',
          ...(outcome === 'saved' ? {} : { reason: outcome })
        }
      }
    }))
  ];
}
test('three separate turns repeating the same rejected chart stop, but distinct data or new saved output does not', () => {
  const bad = { unit: 'invalid', keys: ['a'] },
    same = { keys: ['a'], unit: 'invalid' };
  assert.equal(
    repeatedInvalidChartInput(
      chartGroup([
        ['a', bad],
        ['b', bad],
        ['c', bad]
      ])
    ),
    false
  );
  const failed = [
    ...chartGroup([['d', bad]]),
    ...chartGroup([['e', same]]),
    ...chartGroup([['f', bad]])
  ];
  assert.equal(repeatedInvalidChartInput(failed), true);
  assert.equal(
    repeatedInvalidChartInput([...failed, ...chartGroup([['g', { unit: 'USD' }, 'saved']])]),
    false
  );
  const distinct = ['1', '2', '3'].flatMap((n) =>
    chartGroup([[n, { unit: 'invalid', keys: [n] }]])
  );
  assert.equal(repeatedInvalidChartInput(distinct), false);
});
