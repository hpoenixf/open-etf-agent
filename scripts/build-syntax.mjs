// Build-only syntax check: construct one independent V8 ESM record per file.
// Never link, import or evaluate the modules. The VM flag is local to this
// parser thread; no application entry point or runtime flag changes.
import vm from 'node:vm';
import { once } from 'node:events';
import { stripTypeScriptTypes } from 'node:module';
import { Worker, parentPort, workerData } from 'node:worker_threads';

if (workerData === 'build-syntax' && parentPort) {
  parentPort.on('message', ({ source, input }) => {
    try {
      new vm.SourceTextModule(input, { identifier: source });
      parentPort.postMessage(true);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      parentPort.postMessage(false);
    }
  });
}

export function openSyntaxChecker() {
  let parser;
  let pending = false;
  return {
    // copyTree awaits each reply before copying the file or moving to the next.
    async check(source, text) {
      if (pending) throw new Error('Concurrent syntax check: ' + source);
      pending = true;
      try {
        const input = source.endsWith('.mts') ? stripTypeScriptTypes(text) : text;
        parser ??= new Worker(new URL(import.meta.url), {
          execArgv: ['--experimental-vm-modules'],
          workerData: 'build-syntax'
        });
        const reply = once(parser, 'message', { signal: AbortSignal.timeout(5000) });
        parser.postMessage({ source, input });
        const [valid] = await reply;
        if (valid) return;
      } catch (cause) {
        throw new Error(`Syntax check failed: ${source}`, { cause });
      } finally {
        pending = false;
      }
      throw new Error(`Syntax check failed: ${source}`);
    },
    close: () => parser?.terminate()
  };
}
