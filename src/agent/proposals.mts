// An outer driver supplies proposals; it cannot execute tools. The Runtime owns
// validation, receipts, budgets and termination, exactly as on the workspace path.
import { once } from 'node:events';
import { runLocal as run, completed, type Turn } from './run.mts';

import type { Readable, Writable } from 'node:stream';

type Task = Readonly<{
  question: string;
  outputRoot?: string;
  withMcp: boolean;
  dataConfig?: string;
  dataSkills?: string[];
  input: Readable;
  output: Writable;
  signal: AbortSignal;
}>;

type Frame =
  | { type: 'model-input'; messages: Turn['messages']; tools: Turn['tools'] }
  | { type: 'result'; result: Awaited<ReturnType<typeof run>> };

const maxLineBytes = 128 * 1024;
async function* proposals(input: Readable): AsyncGenerator<unknown, void, void> {
  let tail: Buffer = Buffer.alloc(0);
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
export async function runStdioTask({
  question,
  outputRoot,
  withMcp,
  dataConfig,
  dataSkills,
  input,
  output,
  signal
}: Task): Promise<boolean> {
  const frames = proposals(input);
  const send = async (frame: Frame) => {
    if (!output.write(JSON.stringify(frame) + '\n')) await once(output, 'drain');
  };
  let extension;
  let data: Awaited<ReturnType<typeof import('../data/session.mjs').openDataSession>> | undefined;
  const abortRead = () => input.destroy();
  try {
    if (dataConfig)
      data = await (await import('../data/session.mjs')).openDataSession(dataConfig, dataSkills);
    if (withMcp) {
      const { prepareSkillMcp } = await import('../mcp/extensions.mts');
      extension = await prepareSkillMcp({ signal });
    }
    const result = await run({
      question,
      outputRoot,
      signal,
      extensions: data?.extensions ?? extension?.extensions ?? [],
      allowedTools: data
        ? data.extensions.map((t) => t.name)
        : ['read_page', 'calculate_change', 'save_report', ...(withMcp ? ['mcp_read_page'] : [])],
      gateway: {
        mode: 'local-stdio',
        async next({ messages, tools, signal: turn }: Turn) {
          turn.throwIfAborted();
          turn.addEventListener('abort', abortRead, { once: true });
          try {
            data?.observe(messages);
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
    const saved = data && completed(result) ? await data.save(result) : {};
    await send({ type: 'result', result: { ...result, ...saved } });
    return completed(result);
  } finally {
    input.destroy();
    await frames.return();
    await data?.close();
    await extension?.close();
  }
}
