import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freezeReplaySamples } from './semantic-evaluation-samples.mjs';
import { evaluateSemanticSamples } from './semantic-evaluation.mjs';
import { ensureSafeDirectory, publishImmutable } from './storage-files.mjs';

const help = `Offline semantic evaluation (optional process; never reruns an Agent)
freeze --recording FILE --output FILE --approve-samples [--artifact-root DIR] [--allow-external-judge]
evaluate --samples FILE --sha256 DIGEST --judge fixture|openai-compatible [--python PATH]
  [--base-url URL --model NAME --key-env ETF_EVAL_API_KEY --approve-external-judge]
  [--threshold 0.5 --timeout-ms 60000 --output FILE]
The fixture judge exercises the installed DeepEval package with scripted verdicts;
it is adapter acceptance, not an answer-quality measurement.
`;
const invalid = () => { throw Object.assign(new Error('INVALID_SEMANTIC_ARGUMENT'), { code: 'INVALID_SEMANTIC_ARGUMENT' }); };
const parse = (args, flags, switches) => {
  const options = new Map();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (options.has(key) || !flags.includes(key) && !switches.includes(key)) invalid();
    if (switches.includes(key)) options.set(key, true);
    else { const value = args[++i]; if (!value || value.startsWith('--')) invalid(); options.set(key, value); }
  }
  return options;
};
export async function runSemanticCli(argv) {
try {
  const [command, ...args] = argv;
  if ((!command || ['help', '--help'].includes(command)) && !args.length) process.stdout.write(help);
  else if (command === 'freeze') {
    const o = parse(args, ['--recording','--artifact-root','--output'], ['--approve-samples','--allow-external-judge']);
    if (!o.has('--recording') || !o.has('--output')) invalid();
    const result = await freezeReplaySamples({ recording: o.get('--recording'), artifactRoot: o.get('--artifact-root'), output: o.get('--output'),
      approveSamples: o.get('--approve-samples'), externalJudgeAllowed: o.has('--allow-external-judge') });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else if (command === 'evaluate') {
    const o = parse(args, ['--samples','--sha256','--judge','--python','--base-url','--model','--key-env','--threshold','--timeout-ms','--output'], ['--approve-external-judge']);
    if (!o.has('--samples') || !o.has('--sha256') || !o.has('--judge')) invalid();
    const result = await evaluateSemanticSamples({ samplesPath: o.get('--samples'), expectedSha256: o.get('--sha256'), python: o.get('--python'),
      judge: { kind: o.get('--judge'), model: o.get('--model') ?? '', baseUrl: o.get('--base-url') ?? '', keyEnv: o.get('--key-env') ?? 'ETF_EVAL_API_KEY' },
      approveExternalJudge: o.has('--approve-external-judge'), threshold: o.has('--threshold') ? Number(o.get('--threshold')) : 0.5,
      timeoutMs: o.has('--timeout-ms') ? Number(o.get('--timeout-ms')) : 60000 });
    const bytes = JSON.stringify(result, null, 2) + '\n';
    if (o.has('--output')) {
      const path = resolve(o.get('--output'));
      await ensureSafeDirectory(dirname(path)); await publishImmutable(dirname(path), basename(path), bytes);
    }
    process.stdout.write(bytes);
    if (result.cases.some(row => row.status !== 'passed')) process.exitCode = 1;
  } else invalid();
} catch (error) {
  const code = /^[A-Z][A-Z_]{1,80}$/.test(error?.code ?? '') ? error.code : 'SEMANTIC_EVALUATION_FAILED';
  process.stderr.write(code + '\n'); process.exitCode = 2;
}
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runSemanticCli(process.argv.slice(2));
