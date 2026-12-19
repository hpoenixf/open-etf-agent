import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

// Exercise the installed bin across separate processes. No ambient model key or
// database configuration is inherited. All fetch calls are intercepted.
export function checkResearch(cli) {
  const question = 'What is a unit NAV? 单位净值是什么？';
  const answer = 'A synthetic test answer.';
  const key = 'fixture-only-value-not-a-credential';
  writeFileSync(
    'transport.mjs',
    `
    import { appendFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    globalThis.fetch = async (url, req) => {
      appendFileSync('calls.txt','1');
      assert.equal(String(url),'https://api.openai.com/v1/responses');
      assert(req.body.includes(${JSON.stringify(question)}));
      assert(!req.body.includes(${JSON.stringify(key)}));
      return Response.json({object:'response',status:'completed',model:JSON.parse(req.body).model,
        output:[{type:'message',status:'completed',role:'assistant',
          content:[{type:'output_text',text:${JSON.stringify(answer)}}]}],
        usage:{input_tokens:9,output_tokens:5,total_tokens:14}});
    };
  `
  );
  function invoke(args, input = '', expected = 0, credential = key) {
    const r = spawnSync(process.execPath, ['--import', './transport.mjs', cli, ...args], {
      input,
      encoding: 'utf8',
      timeout: 20000,
      env: { PATH: process.env.PATH, ...(credential ? { ETF_OPENAI_API_KEY: credential } : {}) }
    });
    assert.equal(r.status, expected, r.stderr || r.stdout);
    assert(!(r.stderr + r.stdout).includes(key));
    if (expected) {
      assert.equal(r.stdout, '');
      return r.stderr;
    }
    return JSON.parse(r.stdout);
  }
  const project = ['--project', 'local-project'];
  const id = ['--run', 'first'];
  const approvals = ['--approve-provider', '--approve-data', '--approve-cost'];
  const ask = ['ask', ...project, ...id, '--question', '-', ...approvals];
  invoke(['init', ...project]);
  for (const flag of approvals)
    assert.match(
      invoke(
        ask.filter((x) => x !== flag),
        question,
        1
      ),
      /CLI_REQUIRED_OPTION/
    );
  assert.match(invoke(ask, question, 1, null), /CLI_API_KEY_ENV_REQUIRED/);
  assert.match(invoke([...ask, '--key-stdin'], key, 1, null), /CLI_QUESTION_FILE_REQUIRED/);
  assert.match(invoke(ask, key, 1), /CLI_API_KEY_IN_QUESTION/);
  assert.match(invoke(ask, ' '.repeat(16001), 1), /CLI_UNSAFE_TEXT_FILE/);
  assert.match(invoke(ask, Buffer.from([255]), 1), /CLI_INVALID_UTF8/);
  assert.match(invoke(ask, '  ', 1), /CLI_EMPTY_OR_BINARY_TEXT/);
  assert.deepEqual(invoke(['runs', ...project]), { runIds: [] });
  assert(!existsSync('calls.txt'));
  const result = invoke([...ask, '--json'], question);
  assert.equal(result.output.answer.text, answer);
  assert.match(invoke(ask, question, 1), /PROJECT_RUN_ID_IN_USE/);
  assert.deepEqual(invoke(['runs', ...project]), { runIds: ['first'] });
  const saved = invoke(['report', ...project, ...id], '', 0, null);
  assert.equal(saved.answer.sha256, result.output.answer.sha256);
  const exported = invoke(['export', 'first', 'nav-definition', '1', '1', ...project], '', 0, null);
  assert.equal(exported.answers[0].answer, saved.answer.text);
  invoke(['export', 'unknown', 'nav-definition', '1', '1', ...project], '', 1, null);
  assert.equal(readFileSync('calls.txt', 'utf8'), '1');
  writeFileSync('research-answers.json', JSON.stringify(exported));
}
