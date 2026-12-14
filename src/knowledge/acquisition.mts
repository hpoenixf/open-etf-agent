import { mkdir, open, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { safeDirectory, ensureSafeDirectory, publishImmutable } from '../storage/files.mts';
import { readProjectJson } from '../research-project/project.mts';
import { loadProjectSources } from '../research-project/sources.mts';
import { sha256 } from '../artifacts/source.mts';
import { encodeTypedInputs } from '../embedding/embedding-protocol.mts';
import { freezeVectorEvidence } from '../embedding/knowledge-vectors.mts';
import type { Backend, Input, Identity, Receipt } from './ports.mts';
import type { FrozenVectors, KnowledgeCatalog } from './index.mts';
type Evidence = FrozenVectors['snapshot'];
type Vector = readonly number[];
type Provider = Evidence['provider'];
type LegacyPort = (
  request: Readonly<{
    provider: Provider;
    dimensions: number;
    texts: readonly string[];
    signal: AbortSignal;
  }>
) => readonly Vector[] | Promise<readonly Vector[]>;
type Claim = { projectDir: string; acquisitionId: string };
type Options = Claim & {
  manifestSha256: string;
  provider: Provider;
  dimensions: number;
  queries: readonly string[];
  approveSelectedText: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
} & (
    | { backend: Backend; embed?: never; reuseAcquisitionId?: string }
    | { backend?: never; embed: LegacyPort; reuseAcquisitionId?: never }
  );
type PlanVersion =
  'knowledge-acquisition-plan@1' | 'knowledge-acquisition-plan@2' | 'knowledge-acquisition-plan@3';
interface Plan {
  schemaVersion: PlanVersion;
  acquisitionId: string;
  manifestSha256: string;
  provider: Provider;
  dimensions: number;
  timeoutMs: number;
  inputSha256: string;
  reuse?: { acquisitionId: string; planSha256: string; evidenceSha256: string };
  vectorTemplate: ReturnType<typeof inputs>['base'];
  encoding?: {
    schemaVersion: 'typed-embedding@1';
    backendIdentity?: Identity;
    maxTokens: number;
    inputs: readonly { kind: Input['kind']; id: string; inputSha256: string }[];
  };
}
type Terminal = {
  planSha256: string;
  adapterInvocations: 0 | 1;
  responseObserved: boolean;
  automaticReplayAllowed: false;
} & (
  | { status: 'succeeded'; evidenceSha256: string; encodingSha256?: string }
  | { status: 'failed' | 'unknown' }
);
type Completed = Extract<Terminal, { status: 'succeeded' }> & {
  manifestSha256: string;
  planVersion: PlanVersion;
  backendIdentity?: Identity;
  vectorEvidence: Evidence;
};
type Inspected =
  | Completed
  | Exclude<Terminal, { status: 'succeeded' }>
  | { status: 'unknown'; automaticReplayAllowed: false };
type Result = {
  schemaVersion: 'typed-embedding-receipt@1';
  planSha256: string;
  results: readonly Receipt[];
};
function missingRecord(error: unknown) {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
}

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const digest = (value: unknown): string => sha256(JSON.stringify(value));
const validId = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id);
async function syncDirectory(directory: string) {
  const h = await open(directory, constants.O_RDONLY);
  try {
    await h.sync();
  } finally {
    await h.close();
  }
}
async function publish(directory: string, name: string, value: unknown) {
  await publishImmutable(directory, name, Buffer.from(JSON.stringify(value)));
  await syncDirectory(directory);
}
async function bounded<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let stopped: (() => void) | undefined;
  const cancellation = new Promise<never>((_, reject) => {
    stopped = () => reject(signal.reason);
    signal.addEventListener('abort', stopped, { once: true });
  });
  try {
    return await Promise.race([promise, cancellation]);
  } finally {
    if (stopped) signal.removeEventListener('abort', stopped);
  }
}
function inputs(
  catalog: KnowledgeCatalog,
  provider: Provider,
  dimensions: number,
  queries: readonly string[]
) {
  if (
    !Array.isArray(queries) ||
    !queries.length ||
    queries.length > 16 ||
    Array.from(queries).some(
      (q) => typeof q !== 'string' || !q.trim() || Buffer.byteLength(q) > 512
    ) ||
    new Set(queries).size !== queries.length
  )
    fail('EMBEDDING_INPUT_INVALID');
  const pages = catalog.documents.flatMap((d) =>
    d.pages.map((text, i) => ({
      sourceId: `${d.id}@${d.version}:p${i + 1}`,
      sha256: sha256(text),
      text
    }))
  );
  const dummy = Array.from(
    {
      length:
        Number.isSafeInteger(dimensions) && dimensions > 0 && dimensions <= 1024 ? dimensions : 1
    },
    () => 1
  );
  const base = {
    schemaVersion: 'knowledge-vector-evidence@1' as const,
    provider,
    dimensions,
    pages: pages.map(({ sourceId, sha256 }) => ({ sourceId, sha256, vector: dummy })),
    queries: queries.map((q) => ({ querySha256: sha256(q), vector: dummy }))
  };
  const normalized: FrozenVectors = freezeVectorEvidence(base, {
    catalog,
    allowedDocuments: catalog.documents.map((d) => d.id)
  });
  const texts = [...pages.map((p) => p.text), ...queries];
  if (Buffer.byteLength(JSON.stringify(texts)) > 1048576) fail('EMBEDDING_INPUT_LIMIT');
  return {
    base: { ...base, provider: normalized.snapshot.provider },
    texts,
    typedInputs: [
      ...pages.map((p) => ({ kind: 'document' as const, id: p.sourceId, text: p.text })),
      ...queries.map((text: string) => ({ kind: 'query' as const, id: sha256(text), text }))
    ] satisfies Input[]
  };
}
/** Experimental acquisition port, not an enabled transport or a Runtime tool.
 * Legacy embed returns ordered vectors; backend selects typed plan v2.
 * Both are bounded by the same owner timeout. Transport/provider budgets
 * remain the caller's responsibility. This owner invokes the port at most once
 * per ID, never auto-retries, and never invokes it during inspection/recovery.
 */
export async function acquireKnowledgeVectors(options: Options) {
  if (!options) fail('EMBEDDING_ADMISSION_INVALID');
  const {
    projectDir: inputDirectory,
    manifestSha256,
    acquisitionId,
    provider,
    dimensions,
    queries,
    embed,
    backend,
    reuseAcquisitionId,
    approveSelectedText = false,
    timeoutMs = 30000,
    signal
  } = options;
  const typed = backend !== undefined;
  if (
    reuseAcquisitionId !== undefined &&
    (!validId(reuseAcquisitionId) || reuseAcquisitionId === acquisitionId || !typed)
  )
    fail('EMBEDDING_REUSE_MISMATCH');
  if (
    typed &&
    (embed !== undefined ||
      !backend ||
      !Number.isSafeInteger(backend.maxTokens) ||
      backend.maxTokens < 1 ||
      backend.maxTokens > 1048576 ||
      (['tokenize', 'encodeDocument', 'encodeQuery'] as const).some(
        (k) => typeof backend[k] !== 'function'
      ))
  )
    fail('EMBEDDING_ADMISSION_INVALID');
  if (
    !validId(acquisitionId) ||
    approveSelectedText !== true ||
    (!typed && typeof embed !== 'function') ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 120000
  )
    fail('EMBEDDING_ADMISSION_INVALID');
  if (
    typed &&
    backend.identity !== undefined &&
    (!backend.identity ||
      typeof backend.identity.model !== 'string' ||
      !backend.identity.model ||
      !/^[a-f0-9]{64}$/.test(backend.identity.manifestSha256))
  )
    fail('EMBEDDING_ADMISSION_INVALID');
  const backendIdentity =
    typed && backend.identity
      ? Object.freeze({
          model: backend.identity.model,
          manifestSha256: backend.identity.manifestSha256
        })
      : undefined;
  const typedBackend = typed
    ? Object.freeze({
        maxTokens: backend.maxTokens,
        tokenize: backend.tokenize.bind(backend),
        encodeDocument: backend.encodeDocument.bind(backend),
        encodeQuery: backend.encodeQuery.bind(backend)
      })
    : null;
  signal?.throwIfAborted();
  const projectDir: string = await safeDirectory(inputDirectory);
  const { catalog }: { catalog: KnowledgeCatalog | null } = await loadProjectSources({
    projectDir,
    manifestSha256,
    signal
  });
  if (!catalog) fail('KNOWLEDGE_TEXT_REQUIRED');
  const { base, texts, typedInputs } = inputs(catalog, provider, dimensions, queries);
  let reused: Completed | undefined;
  if (reuseAcquisitionId !== undefined) {
    const previous = await inspectAcquisition(
      { projectDir, acquisitionId: reuseAcquisitionId },
      false
    );
    if (
      previous.status !== 'succeeded' ||
      previous.planVersion !== 'knowledge-acquisition-plan@2' ||
      !backendIdentity ||
      previous.manifestSha256 !== manifestSha256 ||
      JSON.stringify(previous.backendIdentity) !== JSON.stringify(backendIdentity) ||
      JSON.stringify(previous.vectorEvidence.provider) !== JSON.stringify(base.provider) ||
      previous.vectorEvidence.dimensions !== dimensions
    )
      fail('EMBEDDING_REUSE_MISMATCH');
    reused = previous;
  }
  const selectedInputs = reused ? typedInputs.filter((v) => v.kind === 'query') : typedInputs;
  const reuse = reused
    ? {
        acquisitionId: reuseAcquisitionId,
        evidenceSha256: reused.evidenceSha256,
        planSha256: reused.planSha256
      }
    : undefined;
  // Copy identity/input before awaiting or exposing values to an adapter.
  const plan: Plan = JSON.parse(
    JSON.stringify({
      schemaVersion: reused
        ? 'knowledge-acquisition-plan@3'
        : typed
          ? 'knowledge-acquisition-plan@2'
          : 'knowledge-acquisition-plan@1',
      ...(reuse ? { reuse } : {}),
      ...(typedBackend
        ? {
            encoding: {
              schemaVersion: 'typed-embedding@1',
              ...(backendIdentity ? { backendIdentity } : {}),
              maxTokens: typedBackend.maxTokens,
              inputs: selectedInputs.map((v) => ({
                kind: v.kind,
                id: v.id,
                inputSha256: digest(v)
              }))
            }
          }
        : {}),
      manifestSha256,
      acquisitionId,
      provider: base.provider,
      dimensions,
      timeoutMs,
      inputSha256: digest(texts),
      vectorTemplate: base
    })
  );
  const parent = await ensureSafeDirectory(join(projectDir, 'knowledge-acquisitions'));
  await syncDirectory(projectDir); // persist a newly created acquisitions directory
  const directory = join(parent, acquisitionId);
  await mkdir(directory, { mode: 0o700 }); // exclusive claim; EEXIST never dispatches
  await syncDirectory(parent); // persist the name before any side effect
  await publish(directory, 'plan.json', plan);
  let dispatched = false,
    responseObserved = false;
  const controller = new AbortController();
  const forward = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', forward, { once: true });
  if (signal?.aborted) forward();
  const timer = setTimeout(
    () =>
      controller.abort(
        Object.assign(new Error('EMBEDDING_TIMEOUT'), { code: 'EMBEDDING_TIMEOUT' })
      ),
    timeoutMs
  );
  try {
    controller.signal.throwIfAborted();
    await publish(directory, 'attempt.json', { planSha256: digest(plan), adapterInvocations: 1 });
    controller.signal.throwIfAborted();
    const pending = Promise.resolve().then<readonly Receipt[] | readonly Vector[]>(() => {
      controller.signal.throwIfAborted();
      dispatched = true;
      if (typedBackend)
        return encodeTypedInputs({
          inputs: selectedInputs,
          dimensions,
          backend: typedBackend,
          signal: controller.signal
        });
      if (!embed) fail('EMBEDDING_ADMISSION_INVALID');
      return embed(
        Object.freeze({
          provider: Object.freeze({ ...plan.provider }),
          dimensions,
          texts: Object.freeze([...texts]),
          signal: controller.signal
        })
      );
    });
    const output = await bounded(pending, controller.signal);
    // The typed port produces only receipts; the legacy port yields vectors.
    // Keep mapping after the cancellation race and before responseObserved.
    const vectors = typed ? (output as readonly Receipt[]).map((r) => r.vector) : output;
    responseObserved = true;
    controller.signal.throwIfAborted();
    if (
      !Array.isArray(vectors) ||
      vectors.length !== (reused ? selectedInputs.length : texts.length)
    )
      fail('EMBEDDING_RESPONSE_INVALID');
    const value = {
      ...plan.vectorTemplate,
      pages: reused
        ? reused.vectorEvidence.pages
        : plan.vectorTemplate.pages.map((p, i) => ({ ...p, vector: vectors[i] })),
      queries: plan.vectorTemplate.queries.map((q, i) => ({
        ...q,
        vector: vectors[(reused ? 0 : plan.vectorTemplate.pages.length) + i]
      }))
    };
    const frozen: FrozenVectors = freezeVectorEvidence(value, {
      catalog,
      allowedDocuments: catalog.documents.map((d) => d.id)
    });
    const encoding = typed
      ? { schemaVersion: 'typed-embedding-receipt@1', planSha256: digest(plan), results: output }
      : null;
    // Cancellation bounds backend work, not filesystem durability. After this
    // final synchronous check, commit is non-cancellable: persist the validated
    // outcome even if the caller aborts while writing. No backend work remains.
    controller.signal.throwIfAborted();
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
    if (typed) await publish(directory, 'encoding.json', encoding);
    await publish(directory, 'evidence.json', frozen.snapshot);
    await publish(directory, 'terminal.json', {
      status: 'succeeded',
      ...(typed ? { encodingSha256: digest(encoding) } : {}),
      planSha256: digest(plan),
      evidenceSha256: frozen.sha256,
      adapterInvocations: 1,
      responseObserved: true,
      automaticReplayAllowed: false
    });
    return {
      acquisitionId,
      manifestSha256,
      vectorEvidence: frozen.snapshot,
      vectorEvidenceSha256: frozen.sha256
    };
  } catch (error) {
    const terminal = {
      status: dispatched && !responseObserved ? 'unknown' : 'failed',
      planSha256: digest(plan),
      adapterInvocations: dispatched ? 1 : 0,
      responseObserved,
      automaticReplayAllowed: false
    };
    try {
      await publish(directory, 'terminal.json', terminal);
    } catch {
      /* Claim and attempt remain; no automatic replay on uncertain persistence. */
    }
    throw Object.assign(new Error('EMBEDDING_ACQUISITION_INCOMPLETE'), {
      code: 'EMBEDDING_ACQUISITION_INCOMPLETE',
      acquisition: terminal,
      cause: error
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}
export async function inspectKnowledgeAcquisition(args: Claim) {
  if (!args) fail('EMBEDDING_ADMISSION_INVALID');
  return inspectAcquisition(args, true);
}
async function inspectAcquisition(
  { projectDir, acquisitionId }: Claim,
  allowReuse: boolean
): Promise<Inspected> {
  if (!validId(acquisitionId)) fail('EMBEDDING_ADMISSION_INVALID');
  projectDir = await safeDirectory(projectDir);
  const directory = await safeDirectory(join(projectDir, 'knowledge-acquisitions', acquisitionId));
  let plan: Plan, terminal: Terminal;
  try {
    plan = await readProjectJson(join(directory, 'plan.json'), 2097152);
  } catch (e) {
    if (missingRecord(e)) return { status: 'unknown', automaticReplayAllowed: false };
    throw e;
  }
  if (
    ![
      'knowledge-acquisition-plan@1',
      'knowledge-acquisition-plan@2',
      'knowledge-acquisition-plan@3'
    ].includes(plan.schemaVersion) ||
    plan.acquisitionId !== acquisitionId
  )
    fail('EMBEDDING_RECORD_CHANGED');
  if (plan.schemaVersion === 'knowledge-acquisition-plan@3' && !allowReuse)
    fail('EMBEDDING_REUSE_MISMATCH');
  try {
    terminal = await readProjectJson(join(directory, 'terminal.json'), 4096);
  } catch (e) {
    if (missingRecord(e)) return { status: 'unknown', automaticReplayAllowed: false };
    throw e;
  }
  if (
    terminal.planSha256 !== digest(plan) ||
    terminal.automaticReplayAllowed !== false ||
    !['succeeded', 'failed', 'unknown'].includes(terminal.status)
  )
    fail('EMBEDDING_RECORD_CHANGED');
  if (
    !Number.isSafeInteger(terminal.adapterInvocations) ||
    ![0, 1].includes(terminal.adapterInvocations) ||
    typeof terminal.responseObserved !== 'boolean' ||
    (terminal.responseObserved && terminal.adapterInvocations !== 1) ||
    (terminal.status === 'unknown' &&
      (terminal.adapterInvocations !== 1 || terminal.responseObserved)) ||
    (terminal.status === 'succeeded' &&
      (terminal.adapterInvocations !== 1 || !terminal.responseObserved))
  )
    fail('EMBEDDING_RECORD_CHANGED');
  if (terminal.adapterInvocations === 1) {
    const attempt: { planSha256: string; adapterInvocations: number } = await readProjectJson(
      join(directory, 'attempt.json'),
      4096
    );
    if (
      attempt.planSha256 !== digest(plan) ||
      attempt.adapterInvocations !== 1 ||
      Object.keys(attempt).sort().join(',') !== 'adapterInvocations,planSha256'
    )
      fail('EMBEDDING_RECORD_CHANGED');
  }
  if (terminal.status !== 'succeeded') return terminal;
  const { catalog }: { catalog: KnowledgeCatalog | null } = await loadProjectSources({
    projectDir,
    manifestSha256: plan.manifestSha256
  });
  if (!catalog) fail('KNOWLEDGE_TEXT_REQUIRED');
  const frozen: FrozenVectors = freezeVectorEvidence(
    await readProjectJson(join(directory, 'evidence.json'), 1048576),
    { catalog, allowedDocuments: catalog.documents.map((d) => d.id) }
  );
  if (
    frozen.sha256 !== terminal.evidenceSha256 ||
    JSON.stringify(frozen.snapshot.provider) !== JSON.stringify(plan.provider) ||
    frozen.snapshot.dimensions !== plan.dimensions ||
    JSON.stringify(frozen.snapshot.queries.map((q) => q.querySha256).sort()) !==
      JSON.stringify(plan.vectorTemplate.queries.map((q) => q.querySha256).sort())
  )
    fail('EMBEDDING_RECORD_CHANGED');
  if (plan.schemaVersion === 'knowledge-acquisition-plan@3') {
    if (
      !plan.reuse ||
      !validId(plan.reuse.acquisitionId) ||
      plan.reuse.acquisitionId === acquisitionId
    )
      fail('EMBEDDING_RECORD_CHANGED');
    const parent = await inspectAcquisition(
      { projectDir, acquisitionId: plan.reuse.acquisitionId },
      false
    );
    if (
      parent.status !== 'succeeded' ||
      parent.planVersion !== 'knowledge-acquisition-plan@2' ||
      parent.manifestSha256 !== plan.manifestSha256 ||
      parent.planSha256 !== plan.reuse.planSha256 ||
      parent.evidenceSha256 !== plan.reuse.evidenceSha256 ||
      !plan.encoding?.backendIdentity ||
      JSON.stringify(parent.backendIdentity) !== JSON.stringify(plan.encoding.backendIdentity) ||
      JSON.stringify(parent.vectorEvidence.provider) !== JSON.stringify(frozen.snapshot.provider) ||
      parent.vectorEvidence.dimensions !== frozen.snapshot.dimensions ||
      JSON.stringify(parent.vectorEvidence.pages) !== JSON.stringify(frozen.snapshot.pages)
    )
      fail('EMBEDDING_RECORD_CHANGED');
  }
  if (
    ['knowledge-acquisition-plan@2', 'knowledge-acquisition-plan@3'].includes(plan.schemaVersion)
  ) {
    const receipt: Result = await readProjectJson(join(directory, 'encoding.json'), 2097152);
    const expected = [
      ...(plan.schemaVersion === 'knowledge-acquisition-plan@3'
        ? []
        : plan.vectorTemplate.pages.map((p) => ({ kind: 'document', id: p.sourceId }))),
      ...plan.vectorTemplate.queries.map((q) => ({ kind: 'query', id: q.querySha256 }))
    ];
    if (
      !plan.encoding ||
      plan.encoding.schemaVersion !== 'typed-embedding@1' ||
      !Number.isSafeInteger(plan.encoding.maxTokens) ||
      plan.encoding.maxTokens < 1 ||
      plan.encoding.maxTokens > 1048576 ||
      !Array.isArray(plan.encoding.inputs) ||
      plan.encoding.inputs.length !== expected.length ||
      receipt.schemaVersion !== 'typed-embedding-receipt@1' ||
      receipt.planSha256 !== digest(plan) ||
      digest(receipt) !== terminal.encodingSha256 ||
      !Array.isArray(receipt.results) ||
      receipt.results.length !== expected.length
    )
      fail('EMBEDDING_RECORD_CHANGED');
    for (const [i, e] of expected.entries()) {
      const input = plan.encoding.inputs[i],
        r = receipt.results[i];
      const vector =
        e.kind === 'document'
          ? frozen.snapshot.pages.find((p) => p.sourceId === e.id)?.vector
          : frozen.snapshot.queries.find((q) => q.querySha256 === e.id)?.vector;
      if (
        !input ||
        !r ||
        input.kind !== e.kind ||
        input.id !== e.id ||
        r.kind !== e.kind ||
        r.id !== e.id ||
        r.inputSha256 !== input.inputSha256 ||
        !/^[a-f0-9]{64}$/.test(r.inputSha256) ||
        !/^[a-f0-9]{64}$/.test(r.tokenIdsSha256) ||
        !Number.isSafeInteger(r.tokenCount) ||
        r.tokenCount < 1 ||
        r.tokenCount > plan.encoding.maxTokens ||
        JSON.stringify(r.vector) !== JSON.stringify(vector)
      )
        fail('EMBEDDING_RECORD_CHANGED');
    }
  }
  return {
    ...terminal,
    manifestSha256: plan.manifestSha256,
    planVersion: plan.schemaVersion,
    ...(plan.encoding?.backendIdentity ? { backendIdentity: plan.encoding.backendIdentity } : {}),
    vectorEvidence: frozen.snapshot
  };
}
