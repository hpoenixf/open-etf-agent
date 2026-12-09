import assert from 'node:assert/strict';
import test from 'node:test';
import { runSessionEffectsAsync, runSessionEffectsSync } from '../src/session-row-effects.mjs';

test('Session sync effects preserve statement order, bindings and SQLite scan iterators', () => {
  const first = { value: 'first' };
  const second = { value: 'second' };
  const iterator = [second].values();
  const db = {
    row(...args) {
      assert.deepEqual(args, ['read', 42]);
      return first;
    },
    scan(...args) {
      assert.deepEqual(args, ['scan', 'first']);
      return iterator;
    },
    change(...args) {
      assert.deepEqual(args, ['write', 'second', null]);
      return 0n;
    }
  };
  const results = runSessionEffectsSync(
    db,
    (function* () {
      const row = yield ['row', 'read', 42];
      assert.equal(row, first);
      const scan = yield ['scan', 'scan', row.value];
      assert.equal(scan, iterator);
      const n = yield ['change', 'write', scan.next().value.value, null];
      return n;
    })()
  );
  assert.equal(results, 0n);
});

test('Session async effects distinguish no row, no rows, nullable count and zero count', async () => {
  const first = { value: 7 };
  const meta = [
    ['row', [7], { rows: [], rowCount: 0 }],
    ['rows', [], { rows: [], rowCount: 0 }],
    ['scan', [], { rows: [first], rowCount: 1 }],
    ['nullable', [first.value], { rows: [], rowCount: null }],
    ['zero', [], { rows: [], rowCount: 0 }]
  ];
  const results = await runSessionEffectsAsync(
    {
      async query(sql, params) {
        const [expectedSql, expectedParams, reply] = meta.shift();
        assert.deepEqual([sql, params], [expectedSql, expectedParams]);
        return reply;
      }
    },
    (function* () {
      const row = yield ['row', 'row', 7];
      const rows = yield ['rows', 'rows'];
      const scan = yield ['scan', 'scan'];
      assert.equal(scan[0], first);
      const unknown = yield ['change', 'nullable', scan[0].value];
      const zero = yield ['change', 'zero'];
      return [row, rows, unknown, zero];
    })()
  );
  assert.deepEqual(results, [undefined, [], null, 0]);
  assert.deepEqual(meta, []);
});

test('Session async effect failure propagates without rerunning or advancing the generator', async () => {
  const failure = new Error('synthetic database error');
  let calls = 0;
  const effects = (function* () {
    yield ['row', 'first'];
    assert.fail('failed directive resumed the generator');
  })();
  await assert.rejects(
    runSessionEffectsAsync(
      {
        async query() {
          calls++;
          throw failure;
        }
      },
      effects
    ),
    (error) => error === failure
  );
  assert.equal(calls, 1);
});
