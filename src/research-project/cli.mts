import type {
  ConfigInput,
  FrozenTask,
  MemoryIntent,
  ProjectConfig,
  SubmitTask
} from './contracts.mts';
import type { OpenAIResponsesUsageDiagnostic } from '../providers/openai-responses.mts';
import { readProviderKey, type KeyInput } from '../providers/byok-input.mts';

type Sink = { write(text: string): unknown };
type Signals = {
  on(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
  off(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
};
type ResearchIO = { stdout?: Sink; stderr?: Sink; signals?: Signals; stdin?: KeyInput };
import { openResearchMaterials as openResearchMaterialsImpl } from './materials.mts';
import {
  confirmScheduledTask,
  listScheduledTasks,
  inspectScheduledTask,
  cancelScheduledTask,
  runDueScheduledTasks
} from '../schedule/tasks.mts';
import { open, constants } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { safeDirectory } from '../storage/files.mts';
import { handoffOriginal } from './eval-handoff.mts';
import {
  openProjectSpecialists,
  maintainResearchUnknownCapacity,
  releaseResearchUnknownCapacity,
  createResearchProject,
  updateResearchProject,
  inspectResearchProject,
  isOpenAITextOnly,
  readProjectJson,
  submitResearchTask,
  workResearchTask,
  inspectResearchTask,
  inspectResearchMemory,
  cancelResearchTask,
  respondResearchTask,
  readResearchOutput,
  applyProjectMemoryIntent,
  approveProjectMemoryIntent,
  listResearchInteractions,
  inspectResearchInteraction,
  inspectResearchChildren,
  cancelResearchChild
} from './project.mts';
import { importProjectSources, loadProjectSources } from './sources.mts';
import { issuerReport } from './issuer-report.mts';
import { compareProjectSources } from './source-disagreement.mts';
import { inspectResearchKnowledge } from './project.mts';
import { queryImportedKnowledge } from '../knowledge/imported.mts';
import {
  queryCurrentKnowledge,
  rebuildCurrentKnowledge,
  readCurrentKnowledgePage
} from '../knowledge/current.mts';
import { inspectResearchCapacity } from './project.mts';
import { createActionConfirmations } from '../actions/confirmation.mts';
import { openMemoryLibrary as openMemoryLibraryImpl } from '../memory/library.mts';
import { startReader } from '../reader/server.mts';
import {
  acquireProjectWebSources as acquireProjectWebSourcesImpl,
  inspectWebAcquisition
} from '../web/acquisition.mts';
import { OWNER_LINKED_PDF_REVISION } from '../gui-host/owner-web.mts';
// These JS adapters infer optional destructured settings as absent or null-only.
const openResearchMaterials = openResearchMaterialsImpl as (input: {
  projectDir: string;
  projectId: string;
  create: boolean;
  recover: boolean;
}) => ReturnType<typeof openResearchMaterialsImpl>;
const openMemoryLibrary = openMemoryLibraryImpl as (input: {
  directory: string;
  writable: false;
}) => ReturnType<typeof openMemoryLibraryImpl>;
const acquireProjectWebSources = acquireProjectWebSourcesImpl as (input: {
  projectDir: string;
  acquisitionId: string;
  urls: string[];
  allowedRedirectUrls?: string[];
  baseManifestSha256: string | null;
  approvePublicFetch: boolean;
  networkProfile: string;
  signal: AbortSignal;
}) => ReturnType<typeof acquireProjectWebSourcesImpl>;

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export const RESEARCH_HELP = `Local single-user research application (JSON output; no .env loading).
Usage: node src/research-cli.mjs <group> <command> [options]
  project init --project DIR --config JSON_FILE
  project update --project DIR --config JSON_FILE --expected-config SHA256
  project inspect --project DIR
  specialist init|list --project DIR
  specialist create --project DIR --id ID --profile JSON_FILE
  specialist read|remove --project DIR --id ID [--revision NUMBER (remove)]
  specialist update --project DIR --id ID --revision NUMBER --profile JSON_FILE
  preset create --project DIR --id ID --preset JSON_FILE
  preset read|remove --project DIR --id ID [--revision NUMBER (remove)]
  preset update --project DIR --id ID --revision NUMBER --preset JSON_FILE
  material register --project DIR --id ID --file FILE
  material replace --project DIR --id ID --file FILE --revision NUMBER
  material list --project DIR
  material read --project DIR --id ID
  material select --project DIR --id ID --version NUMBER
  material remove --project DIR --id ID --revision NUMBER
  material recover --project DIR
  source import --project DIR --files JSON_FILE
  source list --project DIR --manifest SHA256
  source acquire --project DIR --acquisition ID --urls JSON_FILE --approve-public-fetch
      [--redirects JSON_FILE] [--base-manifest SHA256] [--network-profile platform-doh-pinned@1]
  source acquisition --project DIR --acquisition ID
  source compare --project DIR --selection JSON_FILE (retained plain-text evidence only)
  follow-up change --project DIR --project-id UUID --request JSON_FILE --confirm-owner
  follow-up list --project DIR --project-id UUID [--id ID | --after CURSOR]
  follow-up due --project DIR --project-id UUID --as-of ISO_INSTANT --approve-due-read
  run submit --project DIR --run ID --question TEXT_FILE (--manifest SHA256 | --approve-public-fetch) [--skill ID]
      [--send-image-page N] (one scanned PDF page only; requires direct Responses and all live approvals)
      [--approve-provider --approve-data --approve-cost]
      [--knowledge-vectors JSON_FILE] [--report-delivery artifact-required@1] [--specialists JSON_FILE] [--memory-mode temporary | --memory-mode selected --memory-entries JSON_FILE | --memory-intents JSON_FILE] [--task-time JSON_FILE] [--schedule JSON_FILE]
  schedule confirm --project DIR --run ID --question TEXT_FILE --manifest SHA256 --schedule JSON_FILE --confirm-once
      [--approve-provider --approve-data --approve-cost]
  schedule list --project DIR
  schedule inspect|cancel --project DIR --run ID
  schedule run-due --project DIR --project-id UUID [--limit NUMBER (1..32)]
  run ask --project DIR --run NEW_ID --question TEXT_FILE|- --approve-provider --approve-data --approve-cost [--key-stdin]
      Submit and execute one new source-free direct Responses Run. No fixture or fallback.
      A failed or ambiguous call is not retried; inspect/read back the original Run.
  run work --project DIR --run ID [--embedding-runtime JSON_FILE] [--usage-diagnostics] [--eval-batch DIR] [--key-stdin]
      Usage diagnostics are opt-in for direct Responses. Shows only new responses' usage
      field states and parsed token counts; null means unknown, not unbilled.
      Comparison mode also reports the validated model and request digests, never raw inputs.
  Optional --eval-batch DIR on run ask/work/report saves the verified original for a pre-bound local Eval batch.
  run inspect|cancel --project DIR --run ID
  child list --project DIR --run ID
  child cancel --project DIR --run ID --child ID
  knowledge inspect --project DIR --run ID
  knowledge import --project DIR --files JSON_FILE
  knowledge query --project DIR --manifest SHA256 --query TEXT_FILE
  knowledge query --project DIR --query TEXT_FILE [--embedding-runtime JSON_FILE]
  knowledge rebuild --project DIR [--embedding-runtime JSON_FILE]
  knowledge read-page --project DIR --id ID --revision NUMBER --page NUMBER [--sha256 SHA256]
  capacity inspect|maintain --project DIR --run ID
  capacity release-unknown --project DIR --run ID --release JSON_FILE
      --preserve-unknown --no-replay --no-refund
  interaction list --project DIR [--run ID] [--limit NUMBER] [--after CURSOR]
  interaction inspect --project DIR --run ID --question-id ID
  run respond --project DIR --run ID --question-id ID --response-id ID --text TEXT_FILE
  action draft --store DIR --conversation ID --id ID [--ttl-seconds SECONDS] -- reminder <write command and options; omit --store>
  action inspect --store DIR --conversation ID --id ID
  action confirm|cancel --store DIR --conversation ID --id ID --revision CARD_SHA256
  reminder add --store DIR --text TEXT --due ISO_INSTANT [--reference TEXT]
  reminder list|due --store DIR
  reminder mark-shown|acknowledge --store DIR --id ID --occurrence NUMBER
  reminder defer --store DIR --id ID --occurrence NUMBER --due ISO_INSTANT
  run report|serve --project DIR --run ID [--port NUMBER (serve only)]
  report compare-etf --project DIR --run ID --start YYYY-MM-DD --as-of YYYY-MM-DD
  report read-etf --project DIR --run ID --digest SHA256
  report inspect|serve --project DIR --run ID [--port NUMBER (serve only)]
  memory approve-intent --project DIR --operation save|revise|forget --intent ID
      --approve-intent [--text TEXT_FILE] [--entry ID --revision NUMBER]
  memory inspect --project DIR [--entry ID] [--status]
  memory save --project DIR --intent ID --text TEXT_FILE --approve-intent
  memory revise --project DIR --intent ID --entry ID --revision NUMBER --text TEXT_FILE --approve-intent
  memory forget --project DIR --intent ID --entry ID --revision NUMBER --approve-intent
  memory pause --project DIR --intent ID --entry ID --revision NUMBER --approve-intent
  memory restore --project DIR --intent ID --entry ID --revision NUMBER --approve-intent
  memory pin --project DIR --intent ID --entry ID --revision NUMBER --approve-intent
  memory unpin --project DIR --intent ID --entry ID --revision NUMBER --approve-intent
  run memory --project DIR --run ID

--files is a JSON array of explicitly selected local .txt/.md/.markdown/.pdf paths,
resolved from the current directory, never a directory scan. Limits: 64 documents,
16 text pages per document, 64000 UTF-8 bytes per page, 1 MiB text catalog,
one PDF; PDF parser limits also apply. Import returns an immutable manifest SHA256.
Web acquisition selects at most four public HTTPS pages, with an explicit exact
redirect allowlist. Static HTML/UTF-8 text only; no login, JavaScript or search.
An acquisition ID is never replayed, including after interruption. Inspection
reads saved local evidence and does not fetch. Only complete immutable manifests
can become task input. --base-manifest explicitly retains existing local sources.
Optional --knowledge-vectors imports bounded frozen query/page embeddings for a
hybrid knowledge config; no provider acquisition is performed. Exact query hashes
not in the snapshot fall back to BM25. Provider labels are not authenticated.
knowledge import explicitly stores local files without project/gateway setup.
knowledge query --manifest searches an immutable imported text snapshot with BM25.
Without --manifest, it uses the active material register, including text-layer PDF
pages. Use material register, replace and remove to update that collection.
knowledge rebuild checks current BM25 sources and optionally prepares local page
vectors. knowledge read-page uses a hit's documentId, revision, page and SHA256.
--query accepts up to 512 UTF-8 bytes. These commands write no Run or report.
Submit does not call a model. Live submit requires all three explicit approvals:
configured provider, selected source/question/Memory data, and configured cost limit.
Work normally uses the environment variable named by gateway.apiKeyEnv. Explicit
--key-stdin on run ask/work accepts one credential from a local pipe instead,
without reading the environment variable or falling back if stdin is invalid. Fixture projects
cannot be executed by this CLI. Repeat work to resume the SAME run; do not resubmit.
Ctrl-C/SIGTERM stops the Host cooperatively, not the task. Only cancel cancels a run.
Reader serves verified persisted artifacts on 127.0.0.1 and never runs a model.
--manifest none selects a separately configured source-free mode. The native
OpenAI text-only Project uses an explicit openAIResponsesProfile
("text-only@1", "text-only-pinned@1", "text-only-astra@1", or "text-only-comparison@1") and capabilities
["report"]; no PDF, public fetch, memory, tools, or report artifact is attached.
The OpenCode owner mode remains separate. Both require the usual live approvals.
approve-intent returns an unconsumed intent; put it in an explicit JSON array file
for submit --memory-intents. Memory mutations require an explicit one-time intent; revise/forget require revision.
All options are single-use. Unknown options and positional arguments are rejected.
`;
const specifications = {
  'action draft': ['store', 'conversation', 'id', 'ttl-seconds?'],
  'action inspect': ['store', 'conversation', 'id'],
  'action confirm': ['store', 'conversation', 'id', 'revision'],
  'action cancel': ['store', 'conversation', 'id', 'revision'],
  'reminder add': ['store', 'text', 'due', 'reference?'],
  'reminder list': ['store'],
  'reminder due': ['store'],
  'reminder mark-shown': ['store', 'id', 'occurrence'],
  'reminder acknowledge': ['store', 'id', 'occurrence'],
  'reminder defer': ['store', 'id', 'occurrence', 'due'],
  'specialist init': ['project'],
  'specialist list': ['project'],
  'specialist create': ['project', 'id', 'profile'],
  'specialist read': ['project', 'id'],
  'specialist update': ['project', 'id', 'revision', 'profile'],
  'specialist remove': ['project', 'id', 'revision'],
  'preset create': ['project', 'id', 'preset'],
  'preset read': ['project', 'id'],
  'preset update': ['project', 'id', 'revision', 'preset'],
  'preset remove': ['project', 'id', 'revision'],
  'schedule confirm': [
    'project',
    'run',
    'question',
    'manifest',
    'schedule',
    'confirm-once',
    'approve-provider?',
    'approve-data?',
    'approve-cost?'
  ],
  'schedule list': ['project'],
  'schedule inspect': ['project', 'run'],
  'schedule cancel': ['project', 'run'],
  'schedule run-due': ['project', 'project-id', 'limit?'],
  'capacity inspect': ['project', 'run'],
  'capacity maintain': ['project', 'run'],
  'capacity release-unknown': [
    'project',
    'run',
    'release',
    'preserve-unknown',
    'no-replay',
    'no-refund'
  ],
  'knowledge inspect': ['project', 'run'],
  'knowledge import': ['project', 'files'],
  'knowledge query': ['project', 'manifest?', 'query', 'embedding-runtime?'],
  'knowledge rebuild': ['project', 'embedding-runtime?'],
  'knowledge read-page': ['project', 'id', 'revision', 'page', 'sha256?'],
  'child list': ['project', 'run'],
  'child cancel': ['project', 'run', 'child'],
  'interaction list': ['project', 'run?', 'limit?', 'after?'],
  'interaction inspect': ['project', 'run', 'question-id'],
  'project update': ['project', 'config', 'expected-config'],
  'project init': ['project', 'config'],
  'project inspect': ['project'],
  'material register': ['project', 'id', 'file'],
  'material replace': ['project', 'id', 'file', 'revision'],
  'material list': ['project'],
  'material read': ['project', 'id'],
  'material select': ['project', 'id', 'version'],
  'material remove': ['project', 'id', 'revision'],
  'material recover': ['project'],
  'source import': ['project', 'files'],
  'source list': ['project', 'manifest'],
  'source acquire': [
    'project',
    'acquisition',
    'urls',
    'approve-public-fetch',
    'redirects?',
    'base-manifest?',
    'network-profile?'
  ],
  'source acquisition': ['project', 'acquisition'],
  'source compare': ['project', 'selection'],
  'follow-up change': ['project', 'project-id', 'request', 'confirm-owner'],
  'follow-up list': ['project', 'project-id', 'id?', 'after?'],
  'follow-up due': ['project', 'project-id', 'as-of', 'approve-due-read'],
  'run submit': [
    'project',
    'run',
    'question',
    'manifest?',
    'send-image-page?',
    'approve-public-fetch?',
    'approve-provider?',
    'approve-data?',
    'approve-cost?',
    'memory-mode?',
    'memory-entries?',
    'memory-intents?',
    'task-time?',
    'schedule?',
    'specialists?',
    'report-delivery?',
    'knowledge-vectors?',
    'skill?'
  ],
  'run ask': [
    'project',
    'run',
    'question',
    'approve-provider',
    'approve-data',
    'approve-cost',
    'eval-batch?',
    'key-stdin?'
  ],
  'run work': [
    'project',
    'run',
    'embedding-runtime?',
    'usage-diagnostics?',
    'eval-batch?',
    'key-stdin?'
  ],
  'run inspect': ['project', 'run'],
  'run memory': ['project', 'run'],
  'run cancel': ['project', 'run'],
  'run respond': ['project', 'run', 'question-id', 'response-id', 'text'],
  'run report': ['project', 'run', 'eval-batch?'],
  'run serve': ['project', 'run', 'port?'],
  'report compare-etf': ['project', 'run', 'start', 'as-of'],
  'report read-etf': ['project', 'run', 'digest'],
  'report inspect': ['project', 'run'],
  'report serve': ['project', 'run', 'port?'],
  'memory approve-intent': [
    'project',
    'operation',
    'intent',
    'approve-intent',
    'text?',
    'entry?',
    'revision?'
  ],
  'memory inspect': ['project', 'entry?', 'status?'],
  'memory save': ['project', 'intent', 'text', 'approve-intent'],
  'memory revise': ['project', 'intent', 'entry', 'revision', 'text', 'approve-intent'],
  'memory forget': ['project', 'intent', 'entry', 'revision', 'approve-intent'],
  'memory pause': ['project', 'intent', 'entry', 'revision', 'approve-intent'],
  'memory restore': ['project', 'intent', 'entry', 'revision', 'approve-intent'],
  'memory pin': ['project', 'intent', 'entry', 'revision', 'approve-intent'],
  'memory unpin': ['project', 'intent', 'entry', 'revision', 'approve-intent']
} as const;
const flagNames = [
  'status',
  'preserve-unknown',
  'no-replay',
  'no-refund',
  'approve-provider',
  'approve-data',
  'approve-cost',
  'approve-intent',
  'confirm-once',
  'approve-public-fetch',
  'confirm-owner',
  'approve-due-read',
  'usage-diagnostics',
  'key-stdin'
] as const;
const flags = new Set<string>(flagNames);
type Command = keyof typeof specifications;
type Option = (typeof specifications)[Command][number];
type TrimFlag<K> = K extends `${infer N}?` ? N : K;
type OptionName = TrimFlag<Option>;
type Flag = (typeof flagNames)[number];
type Options = {
  [K in OptionName]?: K extends Flag ? true : string;
};
type DraftIntent = { command: string; options: Options };
// A command is returned only after every non-optional option has been checked.
type RequiredNames<C extends Command> = Exclude<(typeof specifications)[C][number], `${string}?`>;
type Invocation = {
  [C in Command]: {
    help?: false;
    command: C;
    options: Options & { [Name in RequiredNames<C>]: Name extends Flag ? true : string };
    intent?: DraftIntent;
  };
}[Command];
type Parsed = { help: true } | Invocation;
export function parseResearchArguments(args: readonly string[]): Parsed {
  if (args.length === 0 || (args.length === 1 && ['help', '--help', '-h'].includes(args[0])))
    return { help: true };
  const command = args.slice(0, 2).join(' ') as Command;
  const separator = command === 'action draft' ? args.indexOf('--', 2) : -1;
  const proposed = separator < 0 ? [] : args.slice(separator + 1);
  if (separator >= 0) args = args.slice(0, separator);
  const spec: readonly string[] = specifications[command];
  if (!spec) fail('CLI_UNKNOWN_COMMAND');
  const allowed = new Set(spec.map((v) => v.replace(/\?$/, ''))),
    options: Record<string, string | true> = {};
  for (let i = 2; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) fail('CLI_UNEXPECTED_ARGUMENT');
    const name = token.slice(2);
    if (!allowed.has(name)) fail('CLI_UNKNOWN_OPTION');
    if (Object.hasOwn(options, name)) fail('CLI_REPEATED_OPTION');
    if (flags.has(name)) options[name] = true;
    else {
      const value = args[++i];
      if (!value || value.startsWith('--') || value.includes('\0'))
        fail('CLI_OPTION_VALUE_REQUIRED');
      options[name] = value;
    }
  }
  for (const name of spec.filter((v) => !v.endsWith('?')))
    if (!Object.hasOwn(options, name)) fail('CLI_REQUIRED_OPTION');
  if (command === 'action draft') {
    if (
      proposed[0] !== 'reminder' ||
      !['add', 'defer', 'acknowledge', 'mark-shown'].includes(proposed[1])
    )
      fail('ACTION_INTENT_UNSUPPORTED');
    const parsed = parseResearchArguments([...proposed, '--store', options.store as string]);
    if (parsed.help) fail('ACTION_INTENT_UNSUPPORTED');
    const { store, ...parameters } = parsed.options;
    return {
      command,
      options,
      intent: { command: proposed[1], options: parameters }
    } as Invocation;
  }
  if (
    command === 'run submit' &&
    Boolean(options.manifest) === Boolean(options['approve-public-fetch'])
  )
    fail(options.manifest ? 'CLI_SOURCE_SCOPE_CONFLICT' : 'CLI_REQUIRED_OPTION');
  return { command, options } as Invocation;
}
function decodeText(bytes: Uint8Array) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('CLI_INVALID_UTF8');
  }
  if (!text.trim() || text.includes('\0')) fail('CLI_EMPTY_OR_BINARY_TEXT');
  return text;
}
async function questionPipe(input: KeyInput) {
  if (input.isTTY) fail('CLI_QUESTION_PIPE_REQUIRED');
  const bytes = Buffer.alloc(16000);
  let count = 0;
  for await (const chunk of input) {
    if (chunk.byteLength > bytes.length - count) fail('CLI_UNSAFE_TEXT_FILE');
    bytes.set(chunk, count);
    count += chunk.byteLength;
  }
  return decodeText(bytes.subarray(0, count));
}
async function textFile(path: string, limit: number) {
  await safeDirectory(dirname(resolve(path)));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await file.stat();
    if (!s.isFile() || s.size > limit) fail('CLI_UNSAFE_TEXT_FILE');
    const bytes = Buffer.alloc(limit + 1);
    let count = 0;
    while (count < bytes.length) {
      const { bytesRead } = await file.read(bytes, count, bytes.length - count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (count > limit) fail('CLI_UNSAFE_TEXT_FILE');
    return decodeText(bytes.subarray(0, count));
  } finally {
    await file.close();
  }
}
function integer(value: string, min: number, max: number) {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) fail('CLI_INVALID_INTEGER');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) fail('CLI_INVALID_INTEGER');
  return n;
}
function sourceResult(value: { manifestSha256: string; manifest: unknown }) {
  return { manifestSha256: value.manifestSha256, manifest: value.manifest };
}
type TaskView = {
  definition: FrozenTask;
  schedule?: unknown;
  run: null | {
    definition: { deadlineAt: number };
    snapshot: {
      phase: string;
      code?: string | null;
      cursor: number;
      responseQuestion?: string;
      proposal?: { calls?: readonly { arguments?: Readonly<Record<string, unknown>> }[] } | null;
    };
  };
};
function taskResult(value: TaskView) {
  const d = value.definition,
    r = value.run;
  return {
    ...(r?.snapshot
      ? {
          phase: r.snapshot.phase,
          ...(r.snapshot.code ? { code: r.snapshot.code } : {}),
          ...(r.snapshot.phase === 'awaiting-response'
            ? {
                response: {
                  deadlineAt: r.definition.deadlineAt,
                  questionId: r.snapshot.responseQuestion,
                  question: r.snapshot.proposal?.calls?.[r.snapshot.cursor]?.arguments?.question
                }
              }
            : {})
        }
      : {}),
    runId: d.runId,
    projectId: d.projectId,
    sourceManifestSha256: d.sourceManifestSha256,
    grantId: d.grantId,
    ...(d.visualPdf ? { visualPdf: d.visualPdf } : {}),
    ...(d.skillId === undefined ? {} : { skillId: d.skillId }),
    ...(d.researchMethod ? { researchMethod: d.researchMethod } : {}),
    ...(d.memoryMode === undefined ? {} : { memoryMode: d.memoryMode }),
    ...(d.specialistSelection ? { specialistSelection: d.specialistSelection } : {}),
    ...(value.schedule ? { schedule: value.schedule } : {}),
    run: r
      ? Object.fromEntries(
          [
            'runId',
            'rootId',
            'parentRunId',
            'status',
            'rootStatus',
            'rootUsage',
            'directory',
            'revision',
            'cancelled',
            'createdAt',
            'updatedAt'
          ]
            .filter((k) => Reflect.get(r, k) !== undefined)
            .map((k) => [k, Reflect.get(r, k)])
        )
      : null
  };
}
// Never expose arbitrary exception messages, provider response bodies, or stacks.
async function readableWorkResult(projectDir: string, runId: string) {
  const task = taskResult(await inspectResearchTask({ projectDir, runId }));
  let output;
  try {
    output = await readResearchOutput({ projectDir, runId });
  } catch (error) {
    output = {
      kind: 'unavailable',
      report: null,
      answer: null,
      ...researchError(error),
      deliveryWarning:
        '尚无可读交付内容，或已保存内容未通过读回核验。原任务状态和错误保持不变；未生成替代报告。'
    };
  }
  return { ...task, output };
}
export function researchError(error: unknown) {
  const reason = error as { code?: unknown } | null;
  const code =
    typeof reason?.code === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(reason.code)
      ? reason.code
      : 'RESEARCH_OPERATION_FAILED';
  return {
    error: code,
    hint:
      code === 'RESEARCH_OPERATION_FAILED'
        ? 'Check explicit input files, project state and configuration. No provider error body is displayed.'
        : 'See help and verify the named operation inputs.'
  };
}
function redact(text: string, secret?: string) {
  let value = text;
  if (secret) value = value.split(secret).join('[REDACTED]');
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]');
}
export async function runResearchCli(
  args: readonly string[],
  {
    stdout = process.stdout,
    stderr = process.stderr,
    signals = process,
    stdin = process.stdin
  }: ResearchIO = {}
) {
  let secret: string | undefined;
  const emit = (v: unknown) => stdout.write(redact(JSON.stringify(v), secret) + '\n');
  try {
    const parsed = parseResearchArguments(args);
    if (parsed.help) {
      stdout.write(RESEARCH_HELP);
      return 0;
    }
    const { command, options: o } = parsed;
    async function offerToEval(projectDir: string, runId: string, output: unknown) {
      if (typeof o['eval-batch'] !== 'string') return;
      try {
        const { definition } = await inspectResearchTask({ projectDir, runId });
        await handoffOriginal(o['eval-batch'], runId, definition.question, output, (s) =>
          redact(s, secret)
        );
      } catch (e) {
        stderr.write(
          'Eval handoff unavailable: ' + researchError(e).error + '; original run unchanged.\n'
        );
      }
    }
    if (command.startsWith('action ')) {
      if (typeof o.store !== 'string' || typeof o.conversation !== 'string')
        fail('CLI_REQUIRED_OPTION');
      // Local action confirmations own the SQLite-backed reminder adapter.
      const { reminderConfirmationAdapter } = await import('../actions/reminder-confirmation.mts');
      const actions = createActionConfirmations({
        directory: o.store,
        workspaceId: 'local-cli',
        conversationId: o.conversation,
        adapter: reminderConfirmationAdapter(o.store)
      });
      if (command === 'action draft') {
        if (!parsed.intent) fail('ACTION_INTENT_UNSUPPORTED');
        const ttlMs =
          o['ttl-seconds'] === undefined
            ? undefined
            : integer(o['ttl-seconds'], 1, Math.floor(Number.MAX_SAFE_INTEGER / 1000)) * 1000;
        emit(await actions.propose({ id: o.id, intent: parsed.intent, ttlMs }));
      } else if (command === 'action inspect') {
        emit(await actions.inspect(o.id));
      } else {
        emit(await actions.decide({ id: o.id, revision: o.revision, choice: command.slice(7) }));
      }
      return 0;
    }
    if (command.startsWith('reminder ')) {
      if (typeof o.store !== 'string') fail('CLI_REQUIRED_OPTION');
      const { actionReminder } = await import('../actions/reminders.mts');
      emit(
        await actionReminder({
          store: o.store,
          command: command.slice(9),
          options: o,
          confirmationRevision: undefined
        })
      );
      return 0;
    }
    const projectDir = resolve(o.project!),
      runId = o.run!;
    if (command.startsWith('specialist ') || command.startsWith('preset ')) {
      const [kind, operation] = command.split(' '),
        store = await openProjectSpecialists({ projectDir, create: command === 'specialist init' });
      if (operation === 'init' || operation === 'list') {
        emit(await store.list());
        return 0;
      }
      const suffix = kind === 'specialist' ? 'Profile' : 'Preset';
      if (operation === 'read') emit(await store[`read${suffix}`](o.id));
      else if (operation === 'remove')
        emit(await store[`remove${suffix}`](o.id, integer(o.revision!, 1, 256)));
      else {
        const input = await readProjectJson(
          o[kind === 'specialist' ? 'profile' : 'preset']!,
          65536
        );
        emit(
          operation === 'create'
            ? await store[`create${suffix}`](o.id, input)
            : await store[`update${suffix}`](o.id, integer(o.revision!, 1, 256), input)
        );
      }
      return 0;
    }
    if (command === 'schedule confirm') {
      emit(
        taskResult(
          await confirmScheduledTask({
            projectDir,
            runId,
            confirmOnce: o['confirm-once'],
            question: await textFile(o.question, 16000),
            sourceManifestSha256: o.manifest,
            schedule: await readProjectJson(o.schedule),
            authorization: {
              providerApproved: o['approve-provider'] === true,
              dataApproved: o['approve-data'] === true,
              costApproved: o['approve-cost'] === true
            }
          })
        )
      );
      return 0;
    }
    if (command === 'schedule list') {
      const result = await listScheduledTasks({ projectDir });
      emit({ items: result.items.map(taskResult) });
      return 0;
    }
    if (command === 'schedule inspect') {
      emit(taskResult(await inspectScheduledTask({ projectDir, runId })));
      return 0;
    }
    if (command === 'schedule cancel') {
      emit(taskResult(await cancelScheduledTask({ projectDir, runId, preferAsyncSession: true })));
      return 0;
    }
    if (command === 'schedule run-due') {
      const host = new AbortController(),
        stop = () => host.abort();
      signals.on('SIGINT', stop);
      signals.on('SIGTERM', stop);
      try {
        emit(
          await runDueScheduledTasks({
            projectDir,
            expectedPostgresProjectId: o['project-id'],
            gateway: undefined,
            limit: o.limit === undefined ? 16 : integer(o.limit, 1, 32),
            hostSignal: host.signal,
            resolveControls: async ({ config }: { config: ProjectConfig }) => {
              if (config.gateway.mode !== 'live') fail('CLI_LIVE_WORK_REQUIRED');
              secret = process.env[config.gateway.apiKeyEnv];
              if (!secret) fail('CLI_API_KEY_ENV_REQUIRED');
              return { apiKey: secret };
            }
          })
        );
      } finally {
        signals.off('SIGINT', stop);
        signals.off('SIGTERM', stop);
      }
      return 0;
    }
    if (command === 'capacity release-unknown') {
      const intent = await readProjectJson<
        Pick<
          Parameters<typeof releaseResearchUnknownCapacity>[0],
          'identity' | 'operationId' | 'expectedTicketSha256' | 'reason'
        >
      >(o.release!, 8192);
      if (
        !intent ||
        typeof intent !== 'object' ||
        Array.isArray(intent) ||
        Object.keys(intent).sort().join(',') !==
          ['operationId', 'identity', 'expectedTicketSha256', 'reason'].sort().join(',')
      )
        fail('CLI_RELEASE_FIELDS');
      emit(
        await releaseResearchUnknownCapacity({
          projectDir,
          runId,
          ...intent,
          acknowledgements: {
            preserveUnknown: o['preserve-unknown'],
            noReplay: o['no-replay'],
            noRefund: o['no-refund']
          }
        })
      );
      return 0;
    }
    if (command === 'capacity maintain') {
      emit(await maintainResearchUnknownCapacity({ projectDir, runId }));
      return 0;
    }
    if (command === 'capacity inspect') {
      emit(await inspectResearchCapacity({ projectDir, runId }));
      return 0;
    }
    if (command === 'knowledge import') {
      // Preserve the exact returned manifest bytes, including user-selected names.
      const result = sourceResult(
        await importProjectSources({ projectDir, files: await readProjectJson(o.files) })
      );
      stdout.write(JSON.stringify(result) + '\n');
      return 0;
    }
    if (command === 'knowledge query' && o.manifest !== undefined) {
      if (o['embedding-runtime'] !== undefined) fail('CLI_KNOWLEDGE_ARGUMENTS');
      // Explicit local input is returned only to its caller, not a provider response.
      // Redacting these bytes while retaining their original hash would forge evidence.
      const result = await queryImportedKnowledge({
        projectDir,
        manifestSha256: o.manifest,
        signal: undefined,
        query: await textFile(o.query!, 512)
      });
      stdout.write(JSON.stringify(result) + '\n');
      return 0;
    }
    if (['knowledge query', 'knowledge rebuild', 'knowledge read-page'].includes(command)) {
      const { projectId } = await inspectResearchProject({ projectDir });
      const controller = new AbortController(),
        stop = () => controller.abort();
      signals.on('SIGINT', stop);
      signals.on('SIGTERM', stop);
      try {
        const options: {
          projectDir: string;
          projectId: string;
          signal: AbortSignal;
          embedding: unknown;
        } = { projectDir, projectId, signal: controller.signal, embedding: undefined };
        if (o['embedding-runtime'] !== undefined)
          options.embedding = await readProjectJson(o['embedding-runtime'], 8192);
        let result;
        if (command === 'knowledge query')
          result = await queryCurrentKnowledge({
            ...options,
            query: await textFile(o.query!, 512)
          });
        else if (command === 'knowledge rebuild') result = await rebuildCurrentKnowledge(options);
        else
          result = await readCurrentKnowledgePage({
            ...options,
            id: o.id,
            revision: integer(o.revision!, 1, 32),
            page: integer(o.page!, 1, 16),
            expectedSha256: o.sha256
          });
        // Local page bytes and their source hashes are returned together unchanged.
        stdout.write(JSON.stringify(result) + '\n');
        return 0;
      } finally {
        signals.off('SIGINT', stop);
        signals.off('SIGTERM', stop);
      }
    }
    if (command === 'knowledge inspect') {
      emit(await inspectResearchKnowledge({ projectDir, runId }));
      return 0;
    }
    if (command === 'child cancel') {
      emit(await cancelResearchChild({ projectDir, runId, childRunId: o.child }));
      return 0;
    }
    if (command === 'child list') {
      emit(await inspectResearchChildren({ projectDir, runId }));
      return 0;
    }
    if (command === 'interaction list') {
      emit(
        await listResearchInteractions({
          projectDir,
          runId,
          limit: o.limit === undefined ? 50 : integer(o.limit, 1, 50),
          after: o.after
        })
      );
      return 0;
    }
    if (command === 'interaction inspect') {
      emit(await inspectResearchInteraction({ projectDir, runId, questionId: o['question-id'] }));
      return 0;
    }
    if (command === 'project init') {
      emit(
        await createResearchProject({
          directory: projectDir,
          config: await readProjectJson<ConfigInput>(o.config!)
        })
      );
      return 0;
    }
    if (command === 'project update') {
      emit(
        await updateResearchProject({
          projectDir,
          config: await readProjectJson<ConfigInput>(o.config!),
          expectedConfigSha256: o['expected-config']
        })
      );
      return 0;
    }
    if (command === 'project inspect') {
      emit(await inspectResearchProject({ projectDir }));
      return 0;
    }
    if (command.startsWith('material ')) {
      const project = await inspectResearchProject({ projectDir }),
        operation = command.split(' ')[1];
      const store = await openResearchMaterials({
        projectDir,
        projectId: project.projectId,
        create: operation === 'register',
        recover: operation === 'recover'
      });
      if (operation === 'list' || operation === 'recover') emit({ materials: await store.list() });
      else if (operation === 'read') emit(await store.read(o.id));
      else if (operation === 'select')
        emit(await store.select({ id: o.id, version: integer(o.version!, 1, 32) }));
      else if (operation === 'remove')
        emit(await store.remove({ id: o.id, expectedRevision: integer(o.revision!, 1, 33) }));
      else
        emit(
          await store.import({
            id: o.id,
            file: o.file,
            ...(operation === 'replace' ? { expectedRevision: integer(o.revision!, 1, 32) } : {})
          })
        );
      return 0;
    }
    if (command === 'follow-up change') {
      const { changeFollowUp } = await import('./follow-ups.mts');
      emit(
        await changeFollowUp(
          { projectDir, projectId: o['project-id'] },
          await readProjectJson(o.request, 4096),
          o['confirm-owner']
        )
      );
      return 0;
    }
    if (command === 'follow-up list') {
      const { listFollowUps } = await import('./follow-ups.mts');
      emit(await listFollowUps({ projectDir, projectId: o['project-id'] }, o.id, o.after));
      return 0;
    }
    if (command === 'follow-up due') {
      const { readDueFollowUps } = await import('./follow-ups.mts');
      emit({
        items: await readDueFollowUps(
          { projectDir, projectId: o['project-id'] },
          o['as-of'],
          o['approve-due-read']
        )
      });
      return 0;
    }
    if (command === 'source import') {
      await inspectResearchProject({ projectDir });
      emit(
        sourceResult(
          await importProjectSources({ projectDir, files: await readProjectJson(o.files) })
        )
      );
      return 0;
    }
    if (command === 'source list') {
      await inspectResearchProject({ projectDir });
      emit(sourceResult(await loadProjectSources({ projectDir, manifestSha256: o.manifest })));
      return 0;
    }
    if (command === 'source compare') {
      emit(
        await compareProjectSources(
          projectDir,
          await readProjectJson(o.selection, 8192),
          process.env.OPEN_ETF_SOURCE_REVISION_AUTHORITY
        )
      );
      return 0;
    }
    if (command === 'source acquisition') {
      emit(await inspectWebAcquisition({ projectDir, acquisitionId: o.acquisition }));
      return 0;
    }
    if (command === 'source acquire') {
      const controller = new AbortController(),
        stop = () => controller.abort();
      signals.on('SIGINT', stop);
      signals.on('SIGTERM', stop);
      try {
        const result = await acquireProjectWebSources({
          projectDir,
          acquisitionId: o.acquisition,
          urls: await readProjectJson<string[]>(o.urls, 32768),
          allowedRedirectUrls: o.redirects
            ? await readProjectJson<string[]>(o.redirects, 32768)
            : [],
          baseManifestSha256: o['base-manifest'] ?? null,
          approvePublicFetch: o['approve-public-fetch'] === true,
          networkProfile: o['network-profile'] ?? 'system-direct@1',
          signal: controller.signal
        });
        emit({ ...sourceResult(result), acquisition: result.acquisition });
      } finally {
        signals.off('SIGINT', stop);
        signals.off('SIGTERM', stop);
      }
      return 0;
    }
    if (command === 'run submit') {
      const question = await textFile(o.question, 16000),
        extra: Partial<
          Omit<
            SubmitTask,
            'projectDir' | 'runId' | 'question' | 'sourceManifestSha256' | 'authorization'
          >
        > = {
          ...(o['send-image-page'] === undefined
            ? {}
            : { sendImagePage: integer(o['send-image-page'], 1, 16) }),
          ...(o['skill'] === undefined ? {} : { skillId: o['skill'] }),
          ...(o['report-delivery'] === undefined ? {} : { reportDelivery: o['report-delivery'] })
        };
      if (o['approve-public-fetch']) {
        const { config, configSha256 } = await inspectResearchProject({ projectDir });
        if (config.ownerConnectivity?.evidenceReadOutcomes !== true)
          fail('CLI_PUBLIC_EVIDENCE_NOT_ENABLED');
        o.manifest = undefined;
        extra.expectedConfigSha256 = configSha256;
        if (config.ownerConnectivity.linkedPdf === true)
          extra.ownerLinkedPdfRevision = OWNER_LINKED_PDF_REVISION;
      }
      if (o['memory-mode'] === 'temporary' && o['memory-intents'])
        fail('PROJECT_TEMPORARY_MEMORY_INTENTS');
      for (const [key, arg] of [
        ['knowledgeVectorEvidence', 'knowledge-vectors'],
        ['specialistSelection', 'specialists'],
        ['memoryIntents', 'memory-intents'],
        ['memoryEntryIds', 'memory-entries'],
        ['taskTime', 'task-time'],
        ['schedule', 'schedule']
      ] as const)
        if (o[arg]) Object.assign(extra, { [key]: await readProjectJson(o[arg]) });
      await submitResearchTask({
        projectDir,
        runId,
        question,
        sourceManifestSha256: o.manifest === 'none' ? null : (o.manifest ?? null),
        authorization: {
          providerApproved: o['approve-provider'] === true,
          dataApproved: o['approve-data'] === true,
          costApproved: o['approve-cost'] === true
        },
        ...('memory-mode' in o ? { memoryMode: o['memory-mode'] } : {}),
        ...extra
      });
      emit(taskResult(await inspectResearchTask({ projectDir, runId })));
      return 0;
    }
    if (command === 'run work' || command === 'run ask') {
      const ask = command === 'run ask';
      const project = ask ? await inspectResearchProject({ projectDir }) : null;
      const definition = ask ? null : (await inspectResearchTask({ projectDir, runId })).definition;
      const config = project?.config ?? definition?.config;
      if (config?.gateway.mode !== 'live') fail('CLI_LIVE_WORK_REQUIRED');
      if (
        ask &&
        (config.gateway.protocol !== 'responses' ||
          !isOpenAITextOnly(config) ||
          config.limits.model !== 1 ||
          config.limits.maxRounds !== 1)
      )
        fail('CLI_ASK_DIRECT_TEXT_PROJECT_REQUIRED');
      const diagnostics: OpenAIResponsesUsageDiagnostic[] | null =
        ask || o['usage-diagnostics'] ? [] : null;
      if (diagnostics && config.gateway.protocol !== 'responses')
        fail('CLI_USAGE_DIAGNOSTICS_RESPONSES_ONLY');
      let localQuestion: string | undefined;
      if (o['key-stdin']) {
        if (Object.hasOwn(process.env, config.gateway.apiKeyEnv))
          fail('CLI_API_KEY_SOURCE_CONFLICT');
        if (ask) {
          if (o.question === '-') fail('CLI_QUESTION_FILE_REQUIRED');
          localQuestion = await textFile(o.question!, 16000);
        }
        secret = await readProviderKey(stdin);
        if (definition?.question.includes(secret)) fail('CLI_API_KEY_IN_QUESTION');
      } else {
        secret = process.env[config.gateway.apiKeyEnv];
        if (!secret) fail('CLI_API_KEY_ENV_REQUIRED');
      }
      if (ask && project) {
        if (!secret.trim() || secret !== secret.trim() || /[\r\n]/.test(secret))
          fail('CLI_API_KEY_ENV_INVALID');
        const question =
          localQuestion ??
          (o.question === '-' ? await questionPipe(stdin) : await textFile(o.question!, 16000));
        if (question.includes(secret)) fail('CLI_API_KEY_IN_QUESTION');
        await submitResearchTask({
          projectDir,
          runId,
          question,
          sourceManifestSha256: null,
          expectedConfigSha256: project.configSha256,
          requireUnusedRunId: true,
          authorization: {
            providerApproved: o['approve-provider'] === true,
            dataApproved: o['approve-data'] === true,
            costApproved: o['approve-cost'] === true
          }
        });
      }
      const host = new AbortController(),
        stop = () => host.abort();
      signals.on('SIGINT', stop);
      signals.on('SIGTERM', stop);
      try {
        await workResearchTask({
          projectDir,
          runId,
          apiKey: secret,
          hostSignal: host.signal,
          ...(diagnostics
            ? {
                observeOpenAIResponsesUsage: (fact: OpenAIResponsesUsageDiagnostic) => {
                  if (diagnostics.length < 100) diagnostics.push(fact);
                }
              }
            : {}),
          ...(o['embedding-runtime']
            ? { localEmbedding: await readProjectJson(o['embedding-runtime'], 65536) }
            : {})
        });
        const result = await readableWorkResult(projectDir, runId);
        emit(diagnostics ? { ...result, usageDiagnostics: diagnostics } : result);
        await offerToEval(projectDir, runId, result.output);
        if (
          ask &&
          (result.run?.status !== 'completed' ||
            !('kind' in result.output) ||
            result.output.kind !== 'published-answer')
        )
          return 1;
      } finally {
        signals.off('SIGINT', stop);
        signals.off('SIGTERM', stop);
      }
      return 0;
    }
    if (command === 'run inspect') {
      emit(taskResult(await inspectResearchTask({ projectDir, runId })));
      return 0;
    }
    if (command === 'run memory') {
      emit(await inspectResearchMemory({ projectDir, runId }));
      return 0;
    }
    if (command === 'run cancel') {
      const request = { projectDir, runId, preferAsyncSession: true };
      await cancelResearchTask(request);
      emit(taskResult(await inspectResearchTask({ projectDir, runId })));
      return 0;
    }
    if (command === 'run respond') {
      emit(
        await respondResearchTask({
          projectDir,
          runId,
          questionId: o['question-id'],
          responseId: o['response-id'],
          text: await textFile(o.text, 16000)
        })
      );
      return 0;
    }
    if (command === 'report compare-etf' || command === 'report read-etf') {
      const selection =
        command === 'report read-etf' ? { digest: o.digest } : { start: o.start, asOf: o['as-of'] };
      emit(await issuerReport({ projectDir, runId }, selection));
      return 0;
    }
    if (command === 'run report' || command === 'report inspect') {
      const output = await readResearchOutput({ projectDir, runId });
      emit(output);
      await offerToEval(projectDir, runId, output);
      return 0;
    }
    if (command.endsWith(' serve')) {
      const port = o.port === undefined ? 0 : integer(o.port, 0, 65535),
        report = await readResearchOutput({ projectDir, runId });
      if (!('directory' in report)) fail('PROJECT_REPORT_NOT_READY');
      type ReadOutput = NonNullable<Parameters<typeof startReader>[0]['readOutput']>;
      const readOutput = async () => {
        const current = await readResearchOutput({ projectDir, runId });
        if (!('directory' in current)) fail('PROJECT_REPORT_NOT_READY');
        return current;
      };
      const reader = await startReader({
        readAnswer: undefined,
        protectedContext: undefined,
        directory: report.directory,
        port,
        readOutput: readOutput as ReadOutput
      });
      try {
        await new Promise<void>((resolve) => {
          const stop = () => {
            signals.off('SIGINT', stop);
            signals.off('SIGTERM', stop);
            resolve();
          };
          signals.on('SIGINT', stop);
          signals.on('SIGTERM', stop);
          emit({
            runId,
            origin: reader.origin,
            directory: report.directory,
            receipt: report.receipt,
            ...('kind' in report &&
            'publicationStatus' in report &&
            ['degraded-answer', 'published-answer'].includes(report.kind)
              ? { kind: report.kind, publicationStatus: report.publicationStatus }
              : {})
          });
        });
      } finally {
        await reader.close();
      }
      return 0;
    }
    if (command === 'memory inspect') {
      await inspectResearchProject({ projectDir });
      const memory = await openMemoryLibrary({
        directory: join(projectDir, 'memory'),
        writable: false
      });
      try {
        emit(
          o.status
            ? await (o.entry ? memory.inspect(o.entry) : memory.inspectAll())
            : o.entry
              ? await memory.read(o.entry)
              : { libraryId: memory.libraryId, entries: await memory.list() }
        );
      } finally {
        await memory.close();
      }
      return 0;
    }
    if (command.startsWith('memory ')) {
      const operation = command === 'memory approve-intent' ? o.operation : command.split(' ')[1];
      if (
        !(
          command === 'memory approve-intent'
            ? ['save', 'revise', 'forget']
            : ['save', 'revise', 'forget', 'pause', 'restore', 'pin', 'unpin']
        ).includes(operation) ||
        (operation === 'save' && (o.entry || o.revision)) ||
        (operation === 'forget' && o.text) ||
        ((operation === 'save' || operation === 'revise') && !o.text) ||
        (operation !== 'save' && (!o.entry || !o.revision))
      )
        fail('CLI_MEMORY_ARGUMENTS');
      emit(
        await (
          command === 'memory approve-intent'
            ? approveProjectMemoryIntent
            : applyProjectMemoryIntent
        )({
          projectDir,
          operation: operation as MemoryIntent['operation'],
          intentId: o.intent!,
          explicit: o['approve-intent'] === true,
          ...(o.text ? { text: await textFile(o.text, 8000) } : {}),
          ...(o.entry
            ? {
                entryId: o.entry,
                expectedRevision: integer(o.revision!, 1, Number.MAX_SAFE_INTEGER)
              }
            : {})
        })
      );
      return 0;
    }
    fail('CLI_UNKNOWN_COMMAND');
  } catch (error) {
    stderr.write(JSON.stringify(researchError(error)) + '\n');
    return 1;
  }
}
