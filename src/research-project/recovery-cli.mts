import { resolve } from 'node:path';
import type { SubmitTask } from './contracts.mts';

type CliOptions = NonNullable<Parameters<typeof runResearchCli>[1]> & { env?: NodeJS.ProcessEnv };
import {
  inspectResearchTask,
  submitResearchTask,
  cancelResearchTask,
  readProjectJson
} from '../research-project.mjs';
import { runResearchCli, researchError } from '../research-cli.mjs';
import {
  inspectResearchRecovery,
  resumeResearchDelivery,
  readResearchRecoveryOutput
} from '../research-recovery.mjs';
import {
  createResearchRecoveryDemo,
  workResearchRecoveryDemo
} from '../research-recovery-demo.mjs';

export const RECOVERY_HELP = `Ordered research delivery using the original Project, Session, Admission and Worker.

Usage: node src/research-recovery-cli.mjs <command> [options]
  submit --project DIR --run ID --request JSON_FILE
  status|output|resume|cancel --project DIR --run ID
  demo init --project NEW_DIR
  demo work|resume --project DIR [--stop-after-part 1|2]

Project initialization and source import use the existing CLI unchanged:
  project init --project DIR --config JSON_FILE
  source import --project DIR --files JSON_FILE

Set researchDelivery to "ordered-research-delivery@1" in the Project config.
submit accepts the original task request fields (question, sourceManifestSha256,
authorization and optional researchDepth/chartSkill/source protocol choices).
It never dispatches a model. Live work uses only the original configured key
environment variable and its frozen approvals. status/output need no key.
resume continues only a safe original checkpoint or a committed delivery receipt.
Unknown external outcomes remain read-only; no replay, refund or budget reset.
All displayed parts come from committed Session records. Model stream fragments
are not delivered parts. Corrections append a new part and never replace old bytes.
Ctrl-C/SIGTERM stops the worker; cancel explicitly cancels the original task.
The demo is synthetic and offline. It invokes the real PDF parser and original
runtime; it is not live provider or financial-quality validation.
`;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const commands = new Map([
  ['submit', ['project', 'run', 'request']],
  ['status', ['project', 'run']],
  ['output', ['project', 'run']],
  ['resume', ['project', 'run']],
  ['cancel', ['project', 'run']],
  ['demo init', ['project']],
  ['demo work', ['project', 'stop-after-part?']],
  ['demo resume', ['project', 'stop-after-part?']]
]);
function parse(args: readonly string[]) {
  const input = [...args],
    command = input[0] === 'demo' ? input.splice(0, 2).join(' ') : input.shift()!;
  const spec = commands.get(command);
  if (!spec) fail('RECOVERY_CLI_COMMAND');
  const options: Record<string, string> = {};
  while (input.length) {
    const key = input.shift();
    if (
      !key?.startsWith('--') ||
      !spec.some((name) => name.replace('?', '') === key.slice(2)) ||
      Object.hasOwn(options, key.slice(2))
    )
      fail('RECOVERY_CLI_OPTIONS');
    const value = input.shift();
    if (!value || value.startsWith('--')) fail('RECOVERY_CLI_OPTIONS');
    options[key.slice(2)] = value;
  }
  if (spec.some((key) => !key.endsWith('?') && !options[key])) fail('RECOVERY_CLI_OPTIONS');
  return { command, options };
}

export async function runResearchRecoveryCli(
  args: readonly string[],
  {
    stdout = process.stdout,
    stderr = process.stderr,
    signals = process,
    env = process.env
  }: CliOptions = {}
) {
  if (!args.length || (args.length === 1 && ['help', '--help', '-h'].includes(args[0]))) {
    stdout.write(RECOVERY_HELP);
    return 0;
  }
  if (['project', 'source'].includes(args[0]))
    return runResearchCli(args, { stdout, stderr, signals });
  const emit = (value: unknown) => stdout.write(JSON.stringify(value) + '\n');
  const stop = new AbortController(),
    abort = () => stop.abort();
  signals.on('SIGINT', abort);
  signals.on('SIGTERM', abort);
  try {
    const { command, options: o } = parse(args),
      projectDir = resolve(o.project),
      runId = o.run;
    if (command === 'demo init') {
      emit(await createResearchRecoveryDemo({ projectDir }));
      return 0;
    }
    if (command.startsWith('demo ')) {
      const stopAfterPart =
        o['stop-after-part'] === undefined ? undefined : Number(o['stop-after-part']);
      emit(
        await workResearchRecoveryDemo({
          projectDir,
          resume: command === 'demo resume',
          stopAfterPart,
          hostSignal: stop.signal
        })
      );
      return 0;
    }
    if (command === 'submit') {
      const request = await readProjectJson<Omit<SubmitTask, 'projectDir' | 'runId'>>(
        resolve(o.request),
        131072
      );
      const allowed = [
        'question',
        'sourceManifestSha256',
        'authorization',
        'expectedConfigSha256',
        'memoryMode',
        'memoryEntryIds',
        'memoryIntents',
        'taskTime',
        'specialistSelection',
        'reportDelivery',
        'knowledgeVectorEvidence',
        'chartSkill',
        'researchDepth',
        'reasoningEffort',
        'ownerLinkedPdfRevision',
        'skillId',
        'geminiPublicSha256',
        'enableOwnerClarification'
      ];
      if (
        !request ||
        typeof request !== 'object' ||
        Array.isArray(request) ||
        Object.keys(request).some((key) => !allowed.includes(key))
      )
        fail('RECOVERY_CLI_REQUEST');
      emit(await submitResearchTask({ ...request, projectDir, runId }));
      return 0;
    }
    if (command === 'status') {
      emit(await inspectResearchRecovery({ projectDir, runId }));
      return 0;
    }
    if (command === 'output') {
      emit(await readResearchRecoveryOutput({ projectDir, runId }));
      return 0;
    }
    if (command === 'cancel') {
      const cancellation = { projectDir, runId, preferAsyncSession: true };
      await cancelResearchTask(cancellation);
      emit(await inspectResearchRecovery({ projectDir, runId }));
      return 0;
    }
    const before = await inspectResearchRecovery({ projectDir, runId });
    if (!before.recovery.canResume) {
      emit({ resumed: false, ...before });
      return 0;
    }
    const { definition } = await inspectResearchTask({ projectDir, runId });
    if (definition.config.gateway.mode !== 'live') fail('RECOVERY_FIXTURE_USE_DEMO');
    const apiKey = env[definition.config.gateway.apiKeyEnv];
    if (!apiKey) fail('CLI_API_KEY_ENV_REQUIRED');
    const result = await resumeResearchDelivery({
      projectDir,
      runId,
      apiKey,
      hostSignal: stop.signal
    });
    // Do not print request bodies, headers or provider errors. Delivered content
    // keeps its exact bytes; the existing Project rejects credential echoes.
    emit(result);
    return 0;
  } catch (error) {
    stderr.write(JSON.stringify(researchError(error)) + '\n');
    return 1;
  } finally {
    signals.off('SIGINT', abort);
    signals.off('SIGTERM', abort);
  }
}
