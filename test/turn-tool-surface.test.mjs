import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { run } from '../src/composition/runtime.mts';
import { createChatGateway } from '../src/providers/chat.mts';
import { createOpenAIResponsesGateway } from '../src/providers/openai-responses.mts';

const tool = {
  name: 'read_sample',
  description: 'Read a synthetic observation.',
  parameters: { type: 'object', properties: { page: { type: 'integer' } } }
};
const messages = [{ role: 'user', content: 'Read a synthetic observation.' }];
const options = {
  endpoint: 'https://synthetic.invalid/v1/chat/completions',
  model: 'synthetic',
  authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
  apiKey: 'synthetic-surface-placeholder',
  maxOutputTokens: 1024
};

for (const create of [createChatGateway, createOpenAIResponsesGateway]) {
  test(create.name + ' refuses ambiguous or lossy tool mappings before transport', async () => {
    let calls = 0;
    const g = create({
      ...options,
      async fetchImpl() {
        calls++;
        throw new Error('unexpected transport');
      }
    });
    for (const tools of [
      [tool, { ...tool, parameters: { type: 'object' } }],
      [{ ...tool, name: 'bad name' }],
      [{ ...tool, parameters: { ...tool.parameters, maximum: NaN } }],
      [{ ...tool, parameters: { type: 'object', required: undefined } }],
      [{ ...tool, parameters: null }]
    ]) {
      const error = { code: 'PROVIDER_TOOL_MAPPING_INVALID' };
      assert.throws(() => g.inputBudget.measure({ messages, tools }), error);
      await assert.rejects(g.next({ messages, tools }), error);
    }
    await assert.rejects(g.next({ messages, tools: [tool], signal: AbortSignal.abort() }), {
      name: 'AbortError'
    });
    assert.equal(calls, 0);
  });
}

test('a first-turn-only tool is not restored by a proposal on a later turn', async (t) => {
  await mkdir('test-output', { recursive: true });
  const outputRoot = await mkdtemp(resolve('test-output/surface-'));
  t.after(() => rm(outputRoot, { recursive: true, force: true }));
  const executed = [],
    menus = [];
  const extensions = ['propose_owner_memory', 'read_sample', 'not_selected'].map((name) => ({
    ...tool,
    name,
    validate() {},
    async execute() {
      executed.push(name);
      return { page: 1 };
    }
  }));
  const result = await run({
    question: 'Read the synthetic observation.',
    outputRoot,
    requireReport: false,
    allowedTools: ['read_sample', 'propose_owner_memory'],
    extensions,
    gateway: createChatGateway({
      ...options,
      async fetchImpl(_url, { body }) {
        const request = JSON.parse(body);
        menus.push(request.tools.map((item) => item.function.name));
        assert.ok(menus.length <= 3);
        const name = menus.length <= 2 ? 'read_sample' : 'propose_owner_memory';
        return Response.json({
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    type: 'function',
                    id: 'call_' + menus.length,
                    function: { name, arguments: '{}' }
                  }
                ]
              }
            }
          ]
        });
      }
    })
  });
  assert.deepEqual(menus, [
    ['propose_owner_memory', 'read_sample'],
    ['read_sample'],
    ['read_sample']
  ]);
  assert.deepEqual(executed, ['read_sample', 'read_sample']);
  assert.equal(result.code, 'TOOL_NOT_IN_TURN_MENU');
  assert.equal(result.toolsDispatched, 2);
});

test('Host can withdraw a previously offered tool before dispatch', async (t) => {
  await mkdir('test-output', { recursive: true });
  const outputRoot = await mkdtemp(resolve('test-output/revoked-'));
  t.after(() => rm(outputRoot, { recursive: true, force: true }));
  let granted = true,
    executions = 0,
    validations = 0,
    requests = 0;
  const result = await run({
    question: messages[0].content,
    outputRoot,
    requireReport: false,
    allowedTools: [tool.name],
    extensions: [
      {
        ...tool,
        validate() {
          validations++;
          if (!granted) throw new Error('WITHDRAWN');
        },
        async execute() {
          executions++;
          return { page: 1 };
        }
      }
    ],
    gateway: createChatGateway({
      ...options,
      async fetchImpl(_url, { body }) {
        requests++;
        if (requests === 1) {
          assert.deepEqual(JSON.parse(body).tools, [{ type: 'function', function: tool }]);
          granted = false;
          return Response.json({
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      type: 'function',
                      id: 'withdrawn',
                      function: { name: tool.name, arguments: '{}' }
                    }
                  ]
                }
              }
            ]
          });
        }
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'The source cannot be read.' }
            }
          ]
        });
      }
    })
  });
  assert.equal(validations, 1);
  assert.equal(executions, 0);
  assert.equal(result.toolsDispatched, 0);
});
