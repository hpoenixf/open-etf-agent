import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createChatGateway } from '../src/providers/chat.mts';
import { run } from '../src/composition/runtime.mts';
import { createToolHost } from '../src/tools/host.mts';
const call = (id, name, args) => ({ id, name, arguments: args });
const proposal = (...calls) => ({ kind: 'calls', calls });
const valid = { baseline: 2, current: 4, baselineUnit: 'rows', currentUnit: 'rows' };
const read = () =>
  proposal(
    call('a', 'read_page', { documentId: 'atlas-a', page: 1 }),
    call('b', 'read_page', { documentId: 'atlas-b', page: 1 })
  );
async function directory(t) {
  const d = await mkdtemp(join(import.meta.dirname, 'owned-'));
  t.after(() => rm(d, { recursive: true }));
  return d;
}
async function scenario(t, fn, { impl = run, maxRounds = 8, timeoutMs = 1000, signal } = {}) {
  const outputRoot = await directory(t);
  let calls = 0;
  const gateway = {
    mode: 'test',
    async next(input) {
      calls++;
      return fn(calls, input, outputRoot);
    }
  };
  const out = await impl({
    question: 'Synthetic original page research, calculate matching units, save a report.',
    gateway,
    outputRoot,
    signal,
    limits: { maxRounds, maxTools: 16, timeoutMs }
  });
  const log = (await readFile(join(out.directory, 'run.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  return { out, log, calls };
}
const repaired = (n, input) =>
  n === 1
    ? read()
    : n === 2
      ? proposal(call('bad', 'calculate_change', { ...valid, baseline: '2' }))
      : n === 3
        ? proposal(call('fixed', 'calculate_change', valid))
        : n === 4
          ? proposal(
              call('save', 'save_report', {
                text: '# Synthetic report',
                sourceIds: input.messages
                  .filter((x) => x.role === 'tool' && x.result.value?.sourceId)
                  .map((x) => x.result.value.sourceId)
              })
            )
          : { kind: 'final', text: 'Original report published.' };
test('bounded correction then actual report and exact paired wire', async (t) => {
  const after = await scenario(t, repaired);
  assert.equal(after.out.status, 'completed');
  assert.equal(after.calls, 5);
  assert.equal(after.out.toolsDispatched, 4);
  assert.equal(after.log.filter((x) => x.type === 'validation_correction_offered').length, 1);
  assert.ok(
    (await readFile(join(after.out.directory, 'report.md'), 'utf8')).includes('Synthetic report')
  );
  let wireCalls = 0,
    paired = false;
  const gateway = createChatGateway({
    endpoint: 'https://example.invalid/chat/completions',
    model: 'synthetic',
    apiKey: 'synthetic',
    authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      wireCalls++;
      if (wireCalls === 3) {
        const assistant = body.messages.find((m) => m.tool_calls?.some((c) => c.id === 'bad'));
        assert.ok(assistant);
        const replies = body.messages.filter((m) => m.role === 'tool' && m.tool_call_id === 'bad');
        assert.equal(replies.length, 1);
        const result = JSON.parse(replies[0].content);
        assert.equal(result.validation.code, 'CALC_NUMBER_TYPE');
        assert.equal(result.dispatched, false);
        assert.equal(result.error, 'CALC_NUMBER_TYPE');
        paired = true;
      }
      const input = {
        messages: body.messages.map((m) =>
          m.role === 'tool' ? { role: 'tool', result: JSON.parse(m.content) } : m
        )
      };
      const value = repaired(wireCalls, input);
      return Response.json({
        choices: [
          {
            message:
              value.kind === 'final'
                ? { role: 'assistant', content: value.text }
                : {
                    role: 'assistant',
                    content: null,
                    tool_calls: value.calls.map((c) => ({
                      id: c.id,
                      type: 'function',
                      function: { name: c.name, arguments: JSON.stringify(c.arguments) }
                    }))
                  },
            finish_reason: value.kind === 'final' ? 'stop' : 'tool_calls'
          }
        ]
      });
    }
  });
  const actual = await run({
    question: 'Synthetic paired correction protocol.',
    gateway,
    outputRoot: await directory(t),
    limits: { maxRounds: 8, maxTools: 16, timeoutMs: 1000 }
  });
  assert.equal(actual.status, 'completed');
  assert.equal(wireCalls, 5);
  assert.equal(paired, true);
});
test('Host schema matches nonzero/unit constraints; eligible exact safe codes and no coercion', async (t) => {
  const host = await createToolHost({ directory: await directory(t) });
  const union = host.definitions.find((x) => x.name === 'calculate_change').parameters;
  assert.equal(union.oneOf.length, 2);
  assert.deepEqual(union.oneOf[1].required, [
    'resultRef',
    'selection',
    'baselineRow',
    'currentRow'
  ]);
  assert.deepEqual(Object.keys(union.oneOf[1].properties), [
    'resultRef',
    'selection',
    'baselineRow',
    'currentRow'
  ]);
  assert.equal(union.oneOf[1].additionalProperties, false);
  const schema = union.oneOf[0];
  assert.deepEqual(schema.properties.baseline.not, { const: 0 });
  assert.equal(schema.properties.baselineUnit.maxLength, 40);
  for (const unit of ['rows\n', 'rows\r', 'a'.repeat(40) + '\n']) {
    assert.equal(new RegExp(schema.properties.baselineUnit.pattern).test(unit), false);
    const bad = await host.execute(
      call('line', 'calculate_change', { ...valid, baselineUnit: unit, currentUnit: unit })
    );
    assert.equal(bad.validation.code, 'CALC_UNIT_FORMAT');
    assert.equal(bad.dispatched, false);
  }
  const edge = await host.execute(
    call('edge', 'calculate_change', {
      ...valid,
      baselineUnit: 'a'.repeat(40),
      currentUnit: 'a'.repeat(40)
    })
  );
  assert.equal(edge.status, 'succeeded');
  for (const [args, code] of [
    [{ baseline: 2 }, 'CALC_REQUIRED_FIELD_MISSING'],
    [{ ...valid, baseline: 'SYNTHETIC_PRIVATE_VALUE' }, 'CALC_NUMBER_TYPE'],
    [{ ...valid, baselineUnit: 'SYNTHETIC_PRIVATE_VALUE!' }, 'CALC_UNIT_FORMAT']
  ]) {
    let dispatch = 0;
    const out = await host.execute(call('id', 'calculate_change', args), {
      onDispatch() {
        dispatch++;
      }
    });
    assert.equal(out.validation.code, code);
    assert.equal(out.validation.repairable, true);
    assert.equal(dispatch, 0);
    assert.ok(!JSON.stringify(out).includes('SYNTHETIC_PRIVATE_VALUE'));
  }
});
test('unknown keys zero nonfinite unequal units overflow remain terminal not repairable', async (t) => {
  const host = await createToolHost({ directory: await directory(t) });
  for (const args of [
    { ...valid, authority: 'no' },
    { ...valid, baseline: 0 },
    { ...valid, baseline: Infinity },
    { ...valid, currentUnit: 'USD' },
    { ...valid, baseline: 1e-308, current: 1e308 }
  ]) {
    const out = await host.execute(call('id', 'calculate_change', args));
    assert.equal(out.dispatched, false);
    assert.equal(out.validation.repairable, false);
  }
});
test('invalid call identity never obtains a builtin repair marker', async (t) => {
  const host = await createToolHost({ directory: await directory(t) });
  for (const c of [
    { ...call('id', 'calculate_change', { baseline: '2' }), extra: true },
    call('bad\n', 'calculate_change', { baseline: '2' }),
    call('id', 'unknown', { baseline: '2' })
  ]) {
    const out = await host.execute(c);
    assert.equal(out.status, 'rejected');
    assert.equal(out.validation, undefined);
    assert.equal(typeof out.error, 'string');
  }
});
test('second validation rejection exhausts the single repair allowance', async (t) => {
  const x = await scenario(t, (n) =>
    n === 1 ? read() : proposal(call('bad' + n, 'calculate_change', { ...valid, current: '4' }))
  );
  assert.equal(x.out.code, 'CORRECTION_LIMIT');
  assert.equal(x.calls, 3);
  assert.equal(x.out.toolsDispatched, 2);
});
test('mixed group rejection is terminal and unexecuted suffix is not sent', async (t) => {
  const x = await scenario(t, (n) =>
    n === 1
      ? read()
      : proposal(
          call('bad', 'calculate_change', { ...valid, current: '4' }),
          call('suffix', 'read_page', { documentId: 'atlas-a', page: 2 })
        )
  );
  assert.equal(x.out.code, 'TOOL_REJECTED');
  assert.equal(x.calls, 2);
  assert.equal(x.out.toolsDispatched, 2);
  assert.equal(x.log.filter((x) => x.type === 'validation_correction_offered').length, 0);
});
test('unknown tool and source-invalid save never get a correction opportunity', async (t) => {
  for (const c of [
    call('unknown', 'other', {}),
    call('save', 'save_report', { text: 'Synthetic', sourceIds: ['foreign'] })
  ]) {
    const x = await scenario(t, (n) => (n === 1 ? read() : proposal(c)));
    assert.equal(x.out.code, 'TOOL_REJECTED');
    assert.equal(x.calls, 2);
    assert.equal(x.log.filter((x) => x.type === 'validation_correction_offered').length, 0);
  }
});
test('existing round cap includes correction and does not grant another turn', async (t) => {
  const x = await scenario(t, repaired, { maxRounds: 2 });
  assert.equal(x.out.code, 'ROUND_LIMIT');
  assert.equal(x.calls, 2);
  assert.equal(x.out.toolsDispatched, 2);
});
test('duplicate correction call identity is terminal', async (t) => {
  const x = await scenario(t, (n) =>
    n === 1
      ? read()
      : n === 2
        ? proposal(call('same', 'calculate_change', { ...valid, current: '4' }))
        : proposal(call('same', 'calculate_change', valid))
  );
  assert.equal(x.out.code, 'DUPLICATE_CALL_ID');
  assert.equal(x.out.toolsDispatched, 2);
});
// Allow original source IO to reach the stalled third turn; assert the same
// wall deadline, dispatch count and tools, not a 30 ms filesystem-speed budget.
test('original wall deadline still stops a stalled correction model turn', async (t) => {
  const x = await scenario(t, (n) => (n < 3 ? repaired(n) : new Promise(() => {})), {
    timeoutMs: 1000
  });
  assert.equal(x.out.code, 'TIMEOUT');
  assert.equal(x.calls, 3);
  assert.equal(x.out.toolsDispatched, 2);
});
test('explicit cancellation is not input correction or dispatch authority', async (t) => {
  const c = new AbortController();
  const x = await scenario(
    t,
    (n) => {
      if (n === 3) {
        c.abort();
        return proposal(call('fixed', 'calculate_change', valid));
      }
      return repaired(n);
    },
    { signal: c.signal }
  );
  assert.equal(x.out.code, 'CANCELLED');
  assert.equal(x.out.toolsDispatched, 2);
});
test('already-dispatched partial save stays failed and is never retried', async (t) => {
  const x = await scenario(t, async (n, input, root) => {
    if (n === 1) return read();
    const [dir] = await readdir(root);
    await writeFile(join(root, dir, 'manifest.json'), 'existing synthetic file');
    return proposal(
      call('save', 'save_report', {
        text: 'Synthetic report',
        sourceIds: input.messages
          .filter((x) => x.role === 'tool' && x.result.value?.sourceId)
          .map((x) => x.result.value.sourceId)
      })
    );
  });
  assert.equal(x.out.code, 'TOOL_FAILED');
  assert.equal(x.calls, 2);
  assert.ok(x.out.partialEffects.some((e) => e.partialPaths?.includes('report.md')));
  assert.ok(x.out.partialEffects.some((e) => e.artifactEffects?.length));
  assert.equal(x.log.filter((x) => x.type === 'validation_correction_offered').length, 0);
});
test('v07 extension cannot collide with builtin or forge correction validation identity', async (t) => {
  const directoryPath = await directory(t);
  const binding = {
    name: 'calculate_change',
    description: 'synthetic',
    parameters: { type: 'object' },
    validate() {},
    async execute() {
      return {};
    }
  };
  await assert.rejects(
    createToolHost({ directory: directoryPath, extensions: [binding] }),
    /collision/
  );
  let executed = 0;
  const spoof = {
    ...binding,
    name: 'synthetic_extension',
    validate() {
      const e = Object.assign(new Error('RAW_SYNTHETIC_DO_NOT_FORWARD'), {
        validationCode: 'CALC_NUMBER_TYPE',
        validation: {
          schemaVersion: 'builtin-calculation-validation@1',
          repairable: true,
          code: 'CALC_NUMBER_TYPE'
        }
      });
      e[Symbol('builtin-calculation-validation')] = true;
      throw e;
    },
    async execute() {
      executed++;
      return {};
    }
  };
  const host = await createToolHost({ directory: directoryPath, extensions: [spoof] });
  const r = await host.execute(call('fake', 'synthetic_extension', {}));
  assert.equal(r.status, 'rejected');
  assert.equal(r.dispatched, false);
  assert.equal(r.validation, undefined);
  assert.equal(typeof r.error, 'string');
  assert.equal(executed, 0);
  let turns = 0;
  const out = await run({
    question: 'Synthetic extension validation',
    gateway: {
      async next() {
        turns++;
        return proposal(call('e', 'synthetic_extension', {}));
      }
    },
    extensions: [spoof],
    outputRoot: await directory(t),
    requireReport: false
  });
  assert.equal(out.code, 'TOOL_REJECTED');
  assert.equal(turns, 1);
  assert.equal(out.toolsDispatched, 0);
});
