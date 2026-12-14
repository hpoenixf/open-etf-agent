// Child process preload for the standalone CLI test. Never uses the network.
import assert from 'node:assert/strict';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = process.env.ONCE_PG_TRANSPORT_DIR;
if (!root) throw new Error('Isolated CLI transport directory required');
const { documentId } = JSON.parse(await readFile(join(root, 'binding.json'), 'utf8'));
const tool = (id, name, args) =>
  Response.json({
    choices: [
      {
        message: {
          role: 'assistant',
          tool_calls: [
            { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
          ]
        },
        finish_reason: 'tool_calls'
      }
    ]
  });
globalThis.fetch = async (url, request) => {
  assert.equal(String(url), 'https://v127-schedule.invalid/v1/chat/completions');
  assert.equal(request.method, 'POST');
  const { messages, model } = JSON.parse(request.body);
  assert.equal(model, 'synthetic-pg');
  await appendFile(join(root, 'once-transport.log'), 'synthetic-call\n');
  const results = messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content).value);
  const evidence = results.find((result) => result.sourceId);
  if (!evidence) return tool('read-once', 'read_page', { documentId, page: 1 });
  if (!results.some((result) => result.path === 'report.md'))
    return tool('save-once', 'save_report', {
      text: '# Original scheduled CLI report\n\n12 synthetic units. 原始报告。\n',
      sourceIds: [evidence.sourceId]
    });
  return Response.json({
    choices: [
      {
        message: { role: 'assistant', content: 'The original report is saved.' },
        finish_reason: 'stop'
      }
    ]
  });
};
