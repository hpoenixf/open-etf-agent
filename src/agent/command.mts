import { readFile } from 'node:fs/promises';
import { runLocal as run, completed } from './run.mts';
import { createFixtureGateway } from '../providers/fixture.mts';

const agentCases = Object.freeze([
  'document-compare',
  'artifact-table',
  'skill-mcp',
  'batch-read',
  'fixture-child',
  'retrieve-reread',
  'compact-and-reread',
  'explicit-memory',
  'memory-recall',
  'local-pdf',
  'result-consumption',
  'T1',
  'T2',
  'T3',
  'T4'
]);

type FixtureCase = Readonly<{
  id: 'T1' | 'T2' | 'T3' | 'T4';
  question: string;
  expected: Readonly<Record<string, unknown>>;
}>;
type CaseExtension = (
  options: Readonly<{ outputRoot: string; signal: AbortSignal }>
) => Promise<{ status: string }>;
type ValueOption = 'case' | 'output' | 'observe' | 'query' | 'memory-library' | 'pdf' | 'pdf-page';
type Options = Partial<Record<ValueOption, string>> & {
  case: string;
  output: string;
  temporary?: boolean;
  live: boolean;
};

export async function runAgentCli(
  args: readonly string[],
  extraCases: ReadonlyMap<string, CaseExtension> = new Map()
): Promise<void> {
  if (args.length === 1 && args[0] === '--list') {
    process.stdout.write(
      JSON.stringify({ cases: [...agentCases, ...extraCases.keys()] }, null, 2) + '\n'
    );
    return;
  }
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(
      'Agent CLI: --list | --case <id> | --observe <directory> [--summary] | --task <question> [--output <directory>] [--fixture-mcp | --data-config <trusted-file> [--data-skill <id:sha256>]]. For --task, supply JSONL model proposals on stdin.\n'
    );
    return;
  }
  if (args[0] === '--task') {
    const [, question, ...rest] = args;
    if (!question?.trim() || question.startsWith('--'))
      throw new Error('INVALID_ARGUMENT: --task needs a question');
    let dataConfig: string | undefined;
    const dataSkills: string[] = [];
    let outputRoot,
      withMcp = false;
    for (let i = 0; i < rest.length; i++) {
      if (
        rest[i] === '--output' &&
        outputRoot === undefined &&
        rest[i + 1] &&
        !rest[i + 1].startsWith('--')
      )
        outputRoot = rest[++i];
      else if (rest[i] === '--data-config' && !dataConfig && rest[i + 1]) dataConfig = rest[++i];
      else if (rest[i] === '--data-skill' && rest[i + 1]) dataSkills.push(rest[++i]);
      else if (rest[i] === '--fixture-mcp' && !withMcp) withMcp = true;
      else
        throw new Error(
          'INVALID_ARGUMENT: --task accepts --output, --fixture-mcp, --data-config and --data-skill'
        );
    }
    if ((withMcp && dataConfig) || (!dataConfig && dataSkills.length))
      throw new Error('INVALID_DATA_OPTIONS');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    try {
      const { runStdioTask } = await import('./stdio.mjs');
      if (
        !(await runStdioTask({
          question,
          outputRoot,
          withMcp,
          dataConfig,
          dataSkills,
          input: process.stdin,
          output: process.stdout,
          signal: controller.signal
        }))
      )
        process.exitCode = 1;
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    return;
  }
  const options: Options = { case: 'document-compare', output: 'runs', live: false };
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (seen.has(arg)) throw new Error('INVALID_ARGUMENT: duplicate option');
    seen.add(arg);
    if (arg === '--summary') continue;
    if (arg === '--live') {
      options.live = true;
      continue;
    }
    if (arg === '--temporary') {
      options.temporary = true;
      continue;
    }
    if (
      ![
        '--case',
        '--output',
        '--observe',
        '--query',
        '--memory-library',
        '--pdf',
        '--pdf-page'
      ].includes(arg) ||
      !args[i + 1] ||
      args[i + 1].startsWith('--')
    )
      throw new Error(
        'INVALID_ARGUMENT: --case and --output need values; only --live and --temporary are flags'
      );
    options[arg.slice(2) as ValueOption] = args[++i];
  }
  if (options.live)
    throw new Error(
      'LIVE_BLOCKED: provider/model, synthetic-data scope and fee authorization have not been approved for this public project; no network request was made'
    );
  if (seen.has('--summary') && !options.observe)
    throw new Error('INVALID_ARGUMENT: --summary requires --observe');
  if (options.observe) {
    if (
      seen.has('--case') ||
      seen.has('--output') ||
      seen.has('--query') ||
      seen.has('--memory-library') ||
      seen.has('--pdf') ||
      seen.has('--pdf-page') ||
      seen.has('--temporary')
    )
      throw new Error('INVALID_ARGUMENT: observe is read-only and cannot combine with case/output');
    const { readTimeline } = await import('../runtime/observe.mts');
    const timeline = await readTimeline(options.observe);
    if (seen.has('--summary')) {
      // A child can finish while its root is still running. Only an explicit null task is root.
      const root = timeline.entries.filter((entry) => entry.taskId === null);
      const terminal = root.findLast((entry) => entry.type === 'run_finished');
      const saved = root.some((entry) => entry.type === 'file_saved');
      const tools = timeline.entries.filter((entry) => entry.type === 'tool_result').length;
      process.stdout.write(
        `Recorded root outcome: ${terminal?.status ?? 'unrecorded'}\n` +
          `Visible result: ${saved ? 'file saved' : 'no file recorded'}\n` +
          `Tool records: ${tools}\n`
      );
      return;
    }
    process.stdout.write(JSON.stringify(timeline, null, 2) + '\n');
    return;
  }
  if ((seen.has('--pdf') || seen.has('--pdf-page')) && options.case !== 'local-pdf')
    throw new Error('INVALID_ARGUMENT: PDF options belong to local-pdf only');
  if (
    seen.has('--pdf-page') &&
    (!/^[1-9][0-9]*$/.test(options['pdf-page'] ?? '') || Number(options['pdf-page']) > 16)
  )
    throw new Error('INVALID_ARGUMENT: physical PDF page must be 1 through16');
  if (seen.has('--memory-library') && !['explicit-memory', 'memory-recall'].includes(options.case))
    throw new Error(
      'INVALID_ARGUMENT: memory-library belongs to explicit-memory or memory-recall only'
    );
  if (seen.has('--temporary') && options.case !== 'memory-recall')
    throw new Error('INVALID_ARGUMENT: temporary belongs to memory-recall only');
  if (options.case === 'memory-recall') {
    if (!options['memory-library'])
      throw new Error('INVALID_ARGUMENT: explicit Memory library --memory-library is required');
    const { validateMemoryQuery } = await import('../memory-recall-demo.mjs');
    validateMemoryQuery(options.query);
  }
  if (options.case === 'explicit-memory' && !options['memory-library'])
    throw new Error('INVALID_ARGUMENT: explicit Memory library --memory-library is required');
  if (seen.has('--query') && !['retrieve-reread', 'memory-recall'].includes(options.case))
    throw new Error('INVALID_ARGUMENT: query belongs to retrieve-reread or memory-recall only');
  if (options.case === 'model-child')
    throw new Error(
      'MODEL_CHILD_BLOCKED: no independent live model authorization/evidence; use fixture-child only for offline wiring'
    );
  if (!agentCases.includes(options.case) && !extraCases.has(options.case))
    throw new Error('INVALID_ARGUMENT: unsupported case');
  const definitions: { denominator: number; cases: readonly FixtureCase[] } = JSON.parse(
    await readFile(new URL('../../fixtures/cases.json', import.meta.url), 'utf8')
  );
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  if (options.case === 'memory-recall') {
    try {
      const { runMemoryRecall } = await import('../memory-recall-demo.mjs');
      const result = await runMemoryRecall({
        libraryDirectory: options['memory-library'],
        query: options.query,
        temporary: options.temporary === true,
        outputRoot: options.output,
        signal: controller.signal
      });
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      if (!completed(result)) process.exitCode = 1;
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    return;
  }
  if (['compact-and-reread', 'explicit-memory'].includes(options.case)) {
    let result;
    try {
      const { runMemoryDemo, prepareCompactionDemo } = await import('../working-demo.mjs');
      if (options.case === 'explicit-memory')
        result = await runMemoryDemo({
          libraryDirectory: options['memory-library'],
          outputRoot: options.output,
          signal: controller.signal
        });
      else {
        const prepared = prepareCompactionDemo();
        result = {
          caseId: 'compact-and-reread',
          ...(await run({
            question:
              'Compare original synthetic guides; use derived working notes without promoting them to original sources, reread and save.',
            ...prepared,
            contextBytes: 32000,
            outputRoot: options.output,
            signal: controller.signal
          }))
        };
      }
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    if ('runs' in result ? !result.runs.every(completed) : !completed(result)) process.exitCode = 1;
    return;
  }
  if (options.case === 'local-pdf') {
    try {
      const { preparePdfDemo } = await import('../pdf-demo.mjs');
      const selection = {
        path: options.pdf,
        page: Number(options['pdf-page'] || 1)
      };
      const prepared = preparePdfDemo(selection);
      const result = await run({
        question:
          'Read one explicitly selected physical PDF text page, preserve its original identity and save a cited report with the original file.',
        ...prepared,
        outputRoot: options.output,
        signal: controller.signal
      });
      process.stdout.write(
        JSON.stringify({ caseId: 'local-pdf', mode: 'fixture', ...result }, null, 2) + '\n'
      );
      if (!completed(result)) process.exitCode = 1;
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    return;
  }
  const extension = extraCases.get(options.case);
  if (extension) {
    try {
      const result = await extension({
        outputRoot: options.output,
        signal: controller.signal
      });
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      if (!completed(result)) process.exitCode = 1;
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    return;
  }
  if (options.case === 'result-consumption') {
    try {
      const { prepareResultConsumption } = await import('../result-consumption-demo.mjs');
      const result = await run({
        question:
          'Resolve two exact original synthetic rows, calculate once, and deliver the same result in report and CSV.',
        ...prepareResultConsumption(),
        outputRoot: options.output,
        signal: controller.signal
      });
      process.stdout.write(
        JSON.stringify({ caseId: 'result-consumption', mode: 'fixture', ...result }, null, 2) + '\n'
      );
      if (!completed(result)) process.exitCode = 1;
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    return;
  }
  if (options.case === 'artifact-table') {
    try {
      const { createArtifactDemoGateway } = await import('../artifact-demo.mjs');
      const result = await run({
        question:
          'Generate an explicit synthetic CSV table and cited report through the ordinary tool chain.',
        gateway: createArtifactDemoGateway(),
        outputRoot: options.output,
        signal: controller.signal
      });
      process.stdout.write(JSON.stringify({ caseId: 'artifact-table', ...result }, null, 2) + '\n');
      if (!completed(result)) process.exitCode = 1;
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    return;
  }
  if (options.case === 'retrieve-reread') {
    let result;
    try {
      const { prepareRetrieval } = await import('../retrieval-demo.mjs');
      const query = options.query || 'offline editing';
      const prepared = prepareRetrieval({ query });
      result = await run({
        question:
          'Search the allowed synthetic pages for: ' +
          query +
          '. Read candidates, reread the exact stored version, and save a cited report if sources exist.',
        gateway: prepared.gateway,
        extensions: prepared.extensions,
        allowedDocuments: prepared.allowedDocuments,
        contextBytes: 8192,
        outputRoot: options.output,
        signal: controller.signal,
        requireReport: true
      });
      process.stdout.write(
        JSON.stringify({ caseId: 'retrieve-reread', query, ...result }, null, 2) + '\n'
      );
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    if (!completed(result)) process.exitCode = 1;
    return;
  }
  if (['batch-read', 'fixture-child'].includes(options.case)) {
    let result;
    let assembled;
    try {
      const { prepareCooperation } = await import('../cooperation-demo.mjs');
      assembled = prepareCooperation({
        mode: options.case,
        outputRoot: options.output,
        signal: controller.signal
      });
      result = await run({
        question:
          'Compare the synthetic guides using ' + options.case + '; Main saves the cited report.',
        gateway: assembled.gateway,
        extensions: assembled.extensions,
        hooks: assembled.hooks,
        rootBudget: assembled.rootBudget,
        outputRoot: options.output,
        signal: controller.signal
      });
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    process.stdout.write(
      JSON.stringify(
        { caseId: options.case, ...result, observations: assembled.metadata },
        null,
        2
      ) + '\n'
    );
    if (!completed(result)) process.exitCode = 1;
    return;
  }
  if (options.case === 'skill-mcp') {
    let assembled;
    let result;
    let closed;
    try {
      const { prepareSkillMcp } = await import('../mcp/extensions.mts');
      assembled = await prepareSkillMcp({ signal: controller.signal });
      result = await run({
        question:
          'Read the comparison Skill, compare the two free-edition guides via MCP, and save a cited report.',
        gateway: assembled.gateway,
        extensions: assembled.extensions,
        outputRoot: options.output,
        requireReport: true,
        signal: controller.signal
      });
    } finally {
      try {
        closed = await assembled?.close();
      } finally {
        process.off('SIGINT', cancel);
        process.off('SIGTERM', cancel);
      }
    }
    process.stdout.write(
      JSON.stringify(
        {
          caseId: 'skill-mcp',
          ...result,
          mcp: closed,
          semanticStatus: 'unreviewed'
        },
        null,
        2
      ) + '\n'
    );
    if (!completed(result)) process.exitCode = 1;
    return;
  }
  const cases = [];
  try {
    for (const c of definitions.cases) {
      if (options.case !== 'document-compare' && options.case !== c.id) {
        cases.push({
          caseId: c.id,
          question: c.question,
          status: 'not-run',
          semanticStatus: 'unreviewed',
          httpDownload: 'not-applicable'
        });
        continue;
      }
      if (controller.signal.aborted) {
        cases.push({
          caseId: c.id,
          question: c.question,
          status: 'not-run',
          reason: 'cancelled',
          semanticStatus: 'unreviewed',
          httpDownload: 'not-applicable'
        });
        continue;
      }
      const started = performance.now();
      try {
        const result = await run({
          question: c.question,
          gateway: createFixtureGateway(c.id),
          outputRoot: options.output,
          requireReport: true,
          signal: controller.signal
        });
        cases.push({
          caseId: c.id,
          question: c.question,
          expected: c.expected,
          mode: 'fixture',
          ...result,
          elapsedMs: Math.round(performance.now() - started),
          httpDownload: 'not-applicable'
        });
      } catch {
        cases.push({
          caseId: c.id,
          question: c.question,
          status: 'failed',
          code: 'RUN_SETUP_FAILED',
          elapsedMs: Math.round(performance.now() - started),
          semanticStatus: 'unreviewed',
          httpDownload: 'not-applicable'
        });
      }
    }
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
  process.stdout.write(
    JSON.stringify({ mode: 'fixture', denominator: definitions.denominator, cases }, null, 2) + '\n'
  );
  if (
    cases.some((c) => 'status' in c && (c.status === 'failed' || c.status === 'cancelled')) ||
    controller.signal.aborted
  )
    process.exitCode = 1;
}
export async function main(args: readonly string[]): Promise<void> {
  try {
    await runAgentCli(args);
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
    process.exitCode = 2;
  }
}
