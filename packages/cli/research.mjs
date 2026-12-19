import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runResearchCli, parseResearchArguments } from '../../src/research-project/cli.mts';
import { listResearchRunIds } from '../../src/research-project/project.mts';

const template = fileURLToPath(
  new URL('../../fixtures/research-cli-live-public-model.json', import.meta.url)
);

export async function research(command, args) {
  if (command === 'runs') {
    const { options } = parseResearchArguments(['project', 'inspect', ...args]);
    const runIds = await listResearchRunIds({ projectDir: options.project });
    console.log(JSON.stringify({ runIds }));
    return 0;
  }
  if (command === 'init') {
    const config = args.includes('--config') ? [] : ['--config', template];
    return runResearchCli(['project', 'init', ...args, ...config]);
  }
  return runResearchCli(['run', command, ...args]);
}

// Read through the same publication boundary and redaction as "run report".
// Reject modified text instead of scoring a redacted answer as the original.
export async function original(project, runId) {
  let json = '';
  const code = await runResearchCli(['run', 'report', '--project', project, '--run', runId], {
    stdout: {
      write(chunk) {
        json += chunk;
      }
    },
    stderr: { write() {} }
  });
  if (code) throw Error('Unable to read research Run. Check fundlix report.');
  const output = JSON.parse(json);
  const text = output.answer?.text;
  if (
    output.kind !== 'published-answer' ||
    output.status !== 'completed' ||
    output.publicationStatus !== 'published' ||
    output.runId !== runId ||
    typeof text !== 'string' ||
    !text.trim() ||
    createHash('sha256').update(text).digest('hex') !== output.answer.sha256
  )
    throw Error('No verified original answer for this Run.');
  return text;
}
