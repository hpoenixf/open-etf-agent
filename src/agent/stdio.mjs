// An outer driver supplies proposals; it cannot execute tools. The Runtime owns
// validation, receipts, budgets and termination, exactly as on the workspace path.
import { once } from 'node:events';
import { run } from '../runtime.mjs';

const maxLineBytes = 128 * 1024;
async function* proposals(input) {
  let tail = Buffer.alloc(0);
  for await (const chunk of input) {
    const data = Buffer.concat([tail, Buffer.from(chunk)]);
    let start = 0;
    for (;;) {
      const end = data.indexOf(10, start);
      if ((end === -1 ? data.length : end) - start > maxLineBytes)
        throw new Error('AGENT_PROPOSAL_TOO_LARGE');
      if (end === -1) break;
      yield JSON.parse(data.toString('utf8', start, end));
      start = end + 1;
    }
    tail = data.subarray(start);
  }
  if (tail.length) yield JSON.parse(tail.toString('utf8'));
}
export async function runStdioTask({ question, outputRoot, withMcp, input, output, signal }) {
  const frames = proposals(input);
  const send = async (frame) => {
    if (!output.write(JSON.stringify(frame) + '\n')) await once(output, 'drain');
  };
  let extension;
  const abortRead = () => input.destroy();
  try {
    if (withMcp) {
      const { prepareSkillMcp } = await import('../extensions.mjs');
      extension = await prepareSkillMcp({ signal });
    }
    const result = await run({
      question,
      outputRoot,
      signal,
      extensions: extension?.extensions ?? [],
      allowedTools: [
        'read_page',
        'calculate_change',
        'save_report',
        ...(withMcp ? ['mcp_read_page'] : [])
      ],
      gateway: {
        mode: 'local-stdio',
        async next({ messages, tools, signal: turn }) {
          turn.throwIfAborted();
          turn.addEventListener('abort', abortRead, { once: true });
          try {
            await send({ type: 'model-input', messages, tools });
            const frame = await frames.next();
            if (frame.done) throw new Error('AGENT_DRIVER_CLOSED');
            return frame.value;
          } finally {
            turn.removeEventListener('abort', abortRead);
          }
        }
      }
    });
    await send({ type: 'result', result });
    return result.status === 'completed';
  } finally {
    input.destroy();
    await frames.return();
    await extension?.close();
  }
}
