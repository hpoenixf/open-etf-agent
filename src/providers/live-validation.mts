import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { openLiveLedger, createControlledFetch } from './live-transport.mts';
import type { LiveConfig } from './live-transport.mts';
import { safeDirectory, ensureSafeDirectory } from '../storage-files.mjs';
import { projectProposalTrace } from './live-trace.mts';

interface ValidationInput {
  version: string;
  baselineDirectory: string;
  configuration: LiveConfig;
  ledgerDirectory: string;
  outputRoot: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}
interface Pin {
  commit: string;
  remoteCommit?: string;
  files: Record<string, string>;
}
interface FrozenGateway {
  next(input: { tools: readonly { name: string }[] }): Promise<unknown>;
}
interface FrozenExecution {
  directory: string;
  status: string;
  code: string | null;
  receipt?: { path: string; sha256: string } | null;
}
// These interfaces describe the small common surface of the hash-pinned historical
// modules. Never bind them to today's Runtime: that would test the wrong version.
type PinnedRun = (input: {
  question: string;
  gateway: FrozenGateway;
  outputRoot: string;
  requireReport: true;
  signal?: AbortSignal;
  limits: { maxRounds: number; maxTools: number; timeoutMs: number };
}) => Promise<FrozenExecution>;
type PinnedGatewayFactory = (input: {
  endpoint: string;
  model: string;
  apiKey: string;
  authorization: { providerApproved: true; syntheticDataApproved: true; costApproved: true };
  fetchImpl: ReturnType<typeof createControlledFetch>;
}) => FrozenGateway;
type FixtureDocument = { id: string; version: string; pages: readonly unknown[] };
export async function runPinnedValidation({
  version,
  baselineDirectory,
  configuration,
  ledgerDirectory,
  outputRoot,
  signal,
  fetchImpl = globalThis.fetch
}: ValidationInput) {
  if (
    !Number.isFinite(configuration?.maxTotalCny) ||
    configuration.maxTotalCny < 100 ||
    configuration.maxTotalCny > 100000
  )
    throw new Error('LIVE_COST_LIMIT');
  const pins: Record<string, Pin> = JSON.parse(
    await readFile(new URL('../../scripts/live-version-pins.json', import.meta.url), 'utf8')
  );
  const pin = pins[version];
  if (!pin) throw new Error('LIVE_VERSION_UNSUPPORTED');
  baselineDirectory = await safeDirectory(baselineDirectory);
  const top = execFileSync('git', ['-C', baselineDirectory, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    timeout: 5000
  }).trim();
  if (resolve(top) !== baselineDirectory) throw new Error('LIVE_BASELINE_DIRECTORY');
  const dirty = execFileSync(
    'git',
    ['-C', baselineDirectory, 'status', '--porcelain', '--untracked-files=all'],
    { encoding: 'utf8', timeout: 5000 }
  ).trim();
  if (dirty) throw new Error('LIVE_BASELINE_DIRTY');
  const head = execFileSync('git', ['-C', baselineDirectory, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    timeout: 5000
  }).trim();
  if (head !== pin.commit && head !== pin.remoteCommit)
    throw new Error('LIVE_BASELINE_HEAD_MISMATCH');
  for (const [path, oid] of Object.entries(pin.files)) {
    const bytes = await readFile(join(baselineDirectory, path));
    const actual = createHash('sha1')
      .update(Buffer.from('blob ' + bytes.length + '\0'))
      .update(bytes)
      .digest('hex');
    if (actual !== oid) throw new Error('LIVE_BASELINE_INPUT_MISMATCH');
  }
  const { run }: { run: PinnedRun } = await import(
    pathToFileURL(join(baselineDirectory, 'src/runtime.mjs')).href
  );
  const { createChatGateway }: { createChatGateway: PinnedGatewayFactory } = await import(
    pathToFileURL(join(baselineDirectory, 'src/gateway.mjs')).href
  );
  const { cases }: { cases: { id: string; question: string }[] } = JSON.parse(
    await readFile(join(baselineDirectory, 'fixtures/cases.json'), 'utf8')
  );
  const fixture = cases.find((item) => item.id === 'T1');
  if (!fixture) throw new Error('LIVE_BASELINE_INPUT_MISMATCH');
  const { documents }: { documents: FixtureDocument[] } = JSON.parse(
    await readFile(join(baselineDirectory, 'fixtures/documents.json'), 'utf8')
  );
  const allowedSourceIds = documents.flatMap((document) =>
    document.pages.map((_, index) => `${document.id}@${document.version}:p${index + 1}`)
  );
  const traces: { path: string; sha256: string }[] = [];
  await ensureSafeDirectory(outputRoot);
  const adapterInputs: Record<string, string> = {};
  for (const path of [
    'src/live-options.mjs',
    'src/live-config.mjs',
    'src/live-transport.mjs',
    'src/live-validation.mjs',
    'src/live-trace.mjs',
    'src/providers/live-config.mts',
    'src/providers/live-options.mts',
    'src/providers/live-transport.mts',
    'src/providers/live-validation.mts',
    'src/providers/live-trace.mts',
    'scripts/live-validate.mjs',
    'scripts/live-version-pins.json'
  ])
    adapterInputs[path] = createHash('sha256')
      .update(await readFile(new URL('../../' + path, import.meta.url)))
      .digest('hex');
  const ledger = await openLiveLedger({
    directory: ledgerDirectory,
    capCny: configuration.maxTotalCny
  });
  let execution;
  let summary;
  try {
    const before = await ledger.snapshot();
    const transport = createControlledFetch({
      configuration,
      ledger,
      version,
      pin: head,
      sessionId: 'public-' + version + '-' + randomUUID(),
      fetchImpl
    });
    const nativeGateway = createChatGateway({
      endpoint: configuration.endpoint,
      model: configuration.model,
      apiKey: configuration.apiKey,
      authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
      fetchImpl: transport
    });
    const gateway: FrozenGateway = {
      ...nativeGateway,
      async next(input) {
        const proposal = await nativeGateway.next(input);
        const projected = projectProposalTrace(proposal, {
          allowedTools: input.tools.map((tool) => tool.name),
          allowedSourceIds,
          allowedDocuments: documents.map((document) => document.id)
        });
        const bytes = JSON.stringify(projected, null, 2) + '\n';
        const filename = 'proposal-' + String(traces.length + 1).padStart(2, '0') + '.safe.json';
        await writeFile(join(outputRoot, filename), bytes, { flag: 'wx', mode: 0o600 });
        traces.push({ path: filename, sha256: createHash('sha256').update(bytes).digest('hex') });
        return proposal;
      }
    };
    const question =
      'This is an integration acceptance test of our original agent software using entirely fictional Atlas guide documents, not real funds or market data. ' +
      fixture.question +
      ' Use the exposed tools to read atlas-a and atlas-b physical page 1, preserve the common online requirement, and save actual Markdown with the acquired source IDs. Do not assert that a file exists before a successful save_report receipt.';
    execution = await run({
      question,
      gateway,
      outputRoot: join(outputRoot, 'runs'),
      requireReport: true,
      signal,
      limits: { maxRounds: 8, maxTools: 12, timeoutMs: 110000 }
    });
    const after = await ledger.snapshot();
    const attempts = after.attempts.slice(before.attempts.length);
    let reportReadback = null;
    if (execution.receipt) {
      const bytes = await readFile(join(execution.directory, execution.receipt.path));
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (sha256 !== execution.receipt.sha256) throw new Error('LIVE_REPORT_READBACK_MISMATCH');
      reportReadback = {
        path: relative(outputRoot, join(execution.directory, execution.receipt.path)),
        bytes: bytes.length,
        sha256
      };
    }
    summary = {
      version,
      adapterInputs,
      proposalTrace: traces,
      baselineCommit: head,
      originalLocalCommit: pin.commit,
      baselineFilesVerified: Object.keys(pin.files).length,
      runtimeBlob: pin.files['src/runtime.mjs'],
      gatewayBlob: pin.files['src/gateway.mjs'],
      caseId: 'T1',
      model: configuration.model,
      endpoint: configuration.endpoint,
      synthetic: true,
      status: execution.status,
      code: execution.code,
      semanticStatus: 'unreviewed',
      calls: attempts.length,
      reservedCny: attempts.length * 100,
      totalReservedCny: after.reservedCny,
      totalAccountedCny: after.accountedCny,
      capCny: after.capCny,
      attempts,
      receipt: execution.receipt,
      postRunReportReadback: reportReadback,
      runRelativePath: relative(outputRoot, execution.directory),
      injectedPatch: [
        'bounded local configuration',
        'honest client/session headers',
        'max_tokens=2048',
        '32768-byte request bound',
        'durable cost/request reservations; no retry'
      ],
      scopeLimit:
        'one original synthetic question per frozen version; does not prove every feature or live semantic quality'
    };
    await mkdir(outputRoot, { recursive: true });
    await writeFile(
      join(outputRoot, 'execution.local.json'),
      JSON.stringify(execution, null, 2) + '\n',
      { mode: 0o600 }
    );
    await writeFile(
      join(outputRoot, 'receipt.safe.json'),
      JSON.stringify(summary, null, 2) + '\n',
      { mode: 0o600 }
    );
    return summary;
  } finally {
    await ledger.close();
  }
}
