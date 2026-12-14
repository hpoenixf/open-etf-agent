import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  normalizeChatCompletion,
  createChatGateway,
  projectProviderProtocolDiagnostic
} from '../src/providers/chat.mts';
import { readChatStream, projectStreamProtocolDiagnostic } from '../src/providers/stream.mts';
import { createToolHost } from '../src/tools/host.mts';
import { run, validateRuntimeCheckpoint } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';
import { prepareResultConsumption } from '../src/result-consumption-demo.mjs';
const cases = [
  ['length', 'incomplete', 'PROVIDER_OUTPUT_INCOMPLETE'],
  ['content_filter', 'filtered', 'PROVIDER_OUTPUT_FILTERED'],
  ['insufficient_system_resource', 'resource-interrupted', 'PROVIDER_RESOURCE_INTERRUPTED'],
  ['aborted', 'aborted', 'PROVIDER_GENERATION_ABORTED']
];
const usage = {
  prompt_tokens: 1,
  completion_tokens: 1,
  total_tokens: 2,
  cost: 0,
  opencode: { billing_source: 'go', list_cost: 0, allowance: 0 }
};
const json = (finish) => ({
  choices: [
    {
      index: 0,
      finish_reason: finish,
      message: { role: 'assistant', content: 'Synthetic incomplete body' }
    }
  ],
  usage
});
const sse = (finish) =>
  'data: ' +
  JSON.stringify({
    choices: [
      {
        index: 0,
        delta: { role: 'assistant', content: 'Synthetic incomplete body' },
        finish_reason: null
      }
    ]
  }) +
  '\n\ndata: ' +
  JSON.stringify({
    choices: [{ index: 0, delta: { role: null, content: '' }, finish_reason: finish }],
    usage
  }) +
  '\n\ndata: [DONE]\n\n';
async function directory(t) {
  const base = resolve('test-output');
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, 'provider-finish-'));
}
const call = (id, name, args) => ({ id, name, arguments: args });
test('known non-success finishes are typed closed failures in JSON and SSE', async () => {
  for (const [f, kind, code] of cases) {
    assert.throws(
      () => normalizeChatCompletion(json(f)),
      (e) => {
        assert.equal(e.code, code);
        assert.deepEqual(projectProviderProtocolDiagnostic(e), {
          schemaVersion: 'provider-protocol-diagnostic@1',
          phase: 'normalization',
          reason: 'NON_SUCCESS_FINISH',
          finishKind: kind
        });
        return true;
      }
    );
    await assert.rejects(readChatStream(new Response(sse(f)).body), (e) => {
      const d = projectStreamProtocolDiagnostic(e);
      assert.equal(e.code, code);
      assert.equal(d.finishKind, kind);
      assert.equal(d.hashScope, 'consumed-prefix');
      assert.equal(d.doneObserved, false);
      assert.ok(!JSON.stringify(d).includes('Synthetic'));
      return true;
    });
  }
  assert.equal(
    projectProviderProtocolDiagnostic(
      Object.assign(new Error('forged'), { finishKind: 'incomplete' })
    ),
    null
  );
});
test('unknown and malformed finishes/payloads remain protocol failures, successful final and tool calls unchanged', async () => {
  for (const f of ['other', {}, [], 42, null]) {
    assert.throws(
      () => normalizeChatCompletion(json(f)),
      (e) => e.code === 'PROVIDER_PROTOCOL_INVALID'
    );
    await assert.rejects(
      readChatStream(new Response(sse(f)).body),
      (e) => e.code === 'PROVIDER_PROTOCOL_INVALID'
    );
  }
  for (const f of cases.map((x) => x[0])) {
    const bad = json(f);
    bad.choices[0].message.role = 'user';
    assert.throws(
      () => normalizeChatCompletion(bad),
      (e) => e.code === 'PROVIDER_PROTOCOL_INVALID'
    );
    const wire = sse(f).replace('"role":"assistant"', '"role":"user"');
    await assert.rejects(
      readChatStream(new Response(wire).body),
      (e) => e.code === 'PROVIDER_PROTOCOL_INVALID'
    );
  }
  assert.equal(normalizeChatCompletion(json('stop')).kind, 'final');
  assert.equal((await readChatStream(new Response(sse('stop')).body)).kind, 'final');
  const valid = {
    choices: [
      {
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'one',
              type: 'function',
              function: { name: 'read_page', arguments: '{"documentId":"atlas-a","page":1}' }
            }
          ]
        }
      }
    ]
  };
  assert.equal(normalizeChatCompletion(valid).kind, 'calls');
  const toolWire =
    'data: ' +
    JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [{ index: 0, ...valid.choices[0].message.tool_calls[0] }]
          },
          finish_reason: 'tool_calls'
        }
      ]
    }) +
    '\n\ndata: [DONE]\n\n';
  assert.deepEqual(
    await readChatStream(new Response(toolWire).body),
    normalizeChatCompletion(valid)
  );
});
test('actual Gateway Runtime and durable terminal recovery preserve typed failure and no dispatch publication or replay', async (t) => {
  for (const stream of [false, true])
    for (const [f, , code] of cases) {
      const d = await directory(t),
        store = await openSession({ directory: join(d, 'session') });
      let fetches = 0;
      const gateway = createChatGateway({
        endpoint: 'https://synthetic.invalid/chat/completions',
        model: 'synthetic',
        apiKey: 'fake-only',
        authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
        stream,
        fetchImpl: async () => {
          fetches++;
          return new Response(stream ? sse(f) : JSON.stringify(json(f)), {
            headers: { 'content-type': stream ? 'text/event-stream' : 'application/json' }
          });
        }
      });
      const opts = {
        question: 'Synthetic bounded finish',
        gateway,
        publication: true,
        requireReport: true,
        allowedTools: ['read_page', 'save_report'],
        allowedDocuments: ['atlas-a'],
        outputRoot: join(d, 'runs'),
        limits: { maxRounds: 2, maxTools: 2, timeoutMs: 2000 },
        durable: {
          store,
          grantId: 'synthetic-finish',
          bindings: {
            gateway: {
              mode: 'live',
              provider: 'synthetic',
              protocol: 'synthetic@1',
              model: 'synthetic',
              version: '1'
            },
            plugins: [],
            adapters: [{ id: 'publication', version: 'publication@1' }]
          },
          rootLimits: { model: 2, tool: 2 }
        }
      };
      try {
        const out = await run(opts);
        assert.equal(out.code, code);
        assert.equal(out.status, 'failed');
        assert.equal(out.toolsDispatched, 0);
        assert.equal(out.receipt, null);
        assert.equal(fetches, 1);
        const before = store.inspect(out.runId);
        assert.equal(before.snapshot.phase, 'terminal');
        assert.equal(out.gatewayOutcome, stream ? 'unknown' : 'settled');
        assert.equal(before.snapshot.gatewayOutcome, out.gatewayOutcome);
        const legacy = structuredClone(before.snapshot);
        delete legacy.gatewayOutcome;
        delete legacy.outcome.gatewayOutcome;
        validateRuntimeCheckpoint(legacy, before.definition);
        const invalid = structuredClone(before.snapshot);
        invalid.gatewayOutcome = 'invented';
        assert.throws(
          () => validateRuntimeCheckpoint(invalid, before.definition),
          /INVALID_GATEWAY_OUTCOME/
        );
        const mismatch = structuredClone(before.snapshot);
        mismatch.outcome.gatewayOutcome = stream ? 'settled' : 'unknown';
        assert.throws(
          () => validateRuntimeCheckpoint(mismatch, before.definition),
          /INVALID_TERMINAL_OUTCOME/
        );
        assert.equal(before.rootUsage.model, 1);
        assert.equal(before.rootUsage.tool, 0);
        assert.equal(before.snapshot.publication, undefined);
        assert.deepEqual(before.snapshot.unknownEffects, []);
        let resumedNext = 0;
        const again = await run({
          ...opts,
          gateway: {
            ...gateway,
            next() {
              resumedNext++;
              throw Error('NO_REPLAY');
            }
          },
          durable: { ...opts.durable, runId: out.runId }
        });
        assert.equal(again.code, code);
        assert.equal(resumedNext, 0);
        assert.equal(fetches, 1);
        assert.deepEqual(store.inspect(out.runId), before);
      } finally {
        store.close();
      }
    }
});
test('root types repeat closed disjoint branches and Host malformed types stay rejected or unavailable', async (t) => {
  const after = await createToolHost({ directory: await directory(t) });
  for (const name of ['calculate_change', 'create_csv']) {
    const b = after.definitions.find((x) => x.name === name).parameters;
    assert.equal(b.oneOf.length, 2);
    assert.equal(b.type, 'object');
    assert.ok(b.oneOf.every((x) => x.type === 'object' && x.additionalProperties === false));
    const names = b.oneOf.flatMap((x) => Object.keys(x.properties));
    assert.equal(new Set(names).size, names.length);
    assert.deepEqual(b.properties, Object.assign({}, ...b.oneOf.map((x) => x.properties)));
    assert.deepEqual(
      b.oneOf.map((x) => x.required),
      name === 'calculate_change'
        ? [
            ['baseline', 'current', 'baselineUnit', 'currentUnit'],
            ['resultRef', 'selection', 'baselineRow', 'currentRow']
          ]
        : [['rows'], ['calculationRef']]
    );
  }
  let wireCount = 0;
  const gateway = createChatGateway({
    endpoint: 'https://synthetic.invalid/chat/completions',
    model: 'synthetic',
    apiKey: 'fake-only',
    authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
    fetchImpl: async (_url, options) => {
      wireCount++;
      const body = JSON.parse(options.body);
      assert.deepEqual(
        body.tools,
        after.definitions.map((definition) => ({ type: 'function', function: definition }))
      );
      for (const name of ['calculate_change', 'create_csv']) {
        const schema = body.tools.find((x) => x.function.name === name).function.parameters;
        assert.deepEqual(schema, after.definitions.find((x) => x.name === name).parameters);
        assert.equal(schema.oneOf.length, 2);
        assert.ok(schema.properties);
      }
      return new Response(JSON.stringify(json('stop')), {
        headers: { 'content-type': 'application/json' }
      });
    }
  });
  assert.equal(
    (
      await gateway.next({
        messages: [{ role: 'user', content: 'Synthetic schema wire' }],
        tools: after.definitions
      })
    ).kind,
    'final'
  );
  assert.equal(wireCount, 1);
  const historicalDefinitions = structuredClone(after.definitions);
  for (const definition of historicalDefinitions)
    if (['calculate_change', 'create_csv'].includes(definition.name))
      delete definition.parameters.properties;
  const oldHash = createHash('sha256').update(JSON.stringify(historicalDefinitions)).digest('hex');
  assert.notEqual(oldHash, after.snapshot().definitionsHash);
  await assert.rejects(
    createToolHost({
      directory: await directory(t),
      restore: { ...after.snapshot(), definitionsHash: oldHash }
    }),
    /Unsupported or mismatched Host snapshot/
  );
  const samples = [
    ['calculate_change', { baseline: 2, current: 3, baselineUnit: 'rows', currentUnit: 'rows' }],
    ['calculate_change', { baseline: '2', current: 3, baselineUnit: 'rows', currentUnit: 'rows' }],
    ['calculate_change', { baseline: 0, current: 3, baselineUnit: 'rows', currentUnit: 'rows' }],
    [
      'calculate_change',
      { resultRef: 'bad', selection: { offset: 0, limit: 3 }, baselineRow: 0, currentRow: 2 }
    ],
    ['calculate_change', { resultRef: 'bad', selection: '{}', baselineRow: '0', currentRow: '2' }],
    ['calculate_change', { resultRef: 'bad', baseline: 2 }],
    ['create_csv', { rows: '[["x"]]' }],
    ['create_csv', { rows: [['x']], calculationRef: 'bad' }],
    ['create_csv', { calculationRef: 'bad' }],
    ['create_csv', {}]
  ];
  const expected = [
    ['succeeded', true],
    ['rejected', false],
    ['rejected', false],
    ['succeeded', true, false],
    ['succeeded', true, false],
    ['rejected', false],
    ['rejected', false],
    ['rejected', false],
    ['succeeded', true, false],
    ['rejected', false]
  ];
  for (let i = 0; i < samples.length; i++) {
    const [name, args] = samples[i],
      r = await after.execute(call('sample-' + i, name, args));
    assert.equal(r.status, expected[i][0]);
    assert.equal(r.dispatched, expected[i][1]);
    if (expected[i].length > 2) assert.equal(r.value.available, expected[i][2]);
    if (i === 1) assert.equal(r.validation.code, 'CALC_NUMBER_TYPE');
    if (i === 2) assert.equal(r.validation.repairable, false);
  }
});
test('bound calculation CSV same-ref bytes and cold successful request verification remain valid', async (t) => {
  const d = await directory(t),
    extensions = prepareResultConsumption().extensions,
    host = await createToolHost({ directory: d, extensions });
  const source = await host.execute(call('source', 'read_comparison', {}));
  const calc = call('calc', 'calculate_change', {
      resultRef: source.value.resultRef,
      selection: { offset: 0, limit: 3 },
      baselineRow: 0,
      currentRow: 2
    }),
    r = await host.execute(calc);
  assert.equal(r.status, 'succeeded');
  assert.ok(r.value.binding);
  const csv = call('csv', 'create_csv', { calculationRef: r.value.resultRef }),
    a = await host.execute(csv);
  assert.equal(a.status, 'succeeded');
  const cold = await createToolHost({
    directory: d,
    extensions,
    restore: JSON.parse(JSON.stringify(host.snapshot()))
  });
  await cold.verifyResult(calc, structuredClone(r));
  await cold.verifyResult(csv, structuredClone(a));
  assert.equal(cold.correctionEligible(calc, r), false);
});
