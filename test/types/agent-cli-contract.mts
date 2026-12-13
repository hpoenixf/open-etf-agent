import { runLocal } from '../../src/agent/run.mts';
import { runAgentCli } from '../../src/agent/cli.mjs';
import { runStdioTask } from '../../src/agent/stdio.mjs';
import type { Readable, Writable } from 'node:stream';

async function contracts(input: Readable, output: Writable, signal: AbortSignal) {
  const task = { question: 'local', input, output, signal, withMcp: false };
  const complete: boolean = await runStdioTask(task);
  // @ts-expect-error callers may not install a dispatch callback on the JSONL driver
  await runStdioTask({ ...task, dispatch: () => true });
  // @ts-expect-error require an abort signal to control a blocked read
  await runStdioTask({ ...task, signal: undefined });
  await runAgentCli(['--case', 'one'], new Map([['one', async () => ({ status: 'completed' })]]));
  // @ts-expect-error Case adapters must return a status
  await runAgentCli([], new Map([['bad', async () => ({ done: true })]]));
  const gateway = {
    mode: 'local-stdio',
    async next(): Promise<unknown> {
      return 42;
    }
  };
  // @ts-expect-error the CLI has no authority to register durable work
  await runLocal({ gateway, question: 'local', signal, durable: {} });
  void complete;
}
void contracts;
