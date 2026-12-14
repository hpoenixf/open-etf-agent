type HistoryTask = {
  run: {
    status: string;
    rootStatus: string;
    directory: string;
    runId: string;
    rootId: string;
    snapshot: { host?: { results?: unknown } | null };
  };
  definition: {
    config: { trustedPackages?: readonly unknown[] };
    sourceManifestSha256: string | null;
  };
};
type CalculationHistory = {
  schemaVersion: 'conversation-calculations@1';
  validity: 'historical-only-not-current-evidence';
  items: Array<{
    kind: string;
    synthetic: true;
    sourceKind: string;
    parentRunId: string;
    contentHash: string;
    sourceVersions: Array<{
      sourceId: string;
      documentId: string;
      version: string;
      page: number;
      sha256: string;
    }>;
    producer: string;
    inputs: unknown;
    data: { difference: unknown; ratio: unknown; increaseRatio: unknown };
    unit: unknown;
    currency: unknown;
    dataAsOf: unknown;
    coverage: unknown;
    operands: { baseline: unknown; current: unknown };
    arithmetic: unknown;
  }>;
  omitted: number;
};
type OriginalDocument = {
  id: string;
  version: string;
  name: string;
  pages: readonly string[];
  web?: unknown;
};
type Basis = Parameters<Awaited<ReturnType<typeof createResultStore>>['verifySnapshot']>[0];

import { createResultStore } from '../artifacts/result-store.mts';
import { loadProjectSources } from '../research-project/sources.mts';
import { sha256 } from '../artifacts/source.mts';

// Read-only historical projection. The Result owner, not model prose or an
// index hint, verifies the exact original calculation and selected operands.
export async function readConversationCalculations({
  projectDir,
  task,
  maxBytes = 2048
}: {
  projectDir: string;
  task: HistoryTask;
  maxBytes?: number;
}) {
  const result: CalculationHistory = {
    schemaVersion: 'conversation-calculations@1',
    validity: 'historical-only-not-current-evidence',
    items: [],
    omitted: 0
  };
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 256 || maxBytes > 2048)
    throw new Error('CONVERSATION_HISTORY_LIMIT');
  if (
    task.run.status !== 'completed' ||
    task.run.rootStatus !== 'completed' ||
    task.definition.config.trustedPackages?.length
  )
    return { ...result, unavailable: 'unsupported-parent' };
  const basis = task.run.snapshot.host?.results;
  if (!Array.isArray(basis)) return { ...result, unavailable: 'no-result-basis' };
  try {
    const sources = await loadProjectSources({
      projectDir,
      manifestSha256: task.definition.sourceManifestSha256
    });
    const store = await createResultStore({
      directory: task.run.directory,
      readOnly: true,
      derivedOwner: { runId: task.run.runId, rootId: task.run.rootId }
    });
    // The Result owner validates every reference before the projection reads it.
    const references: Basis = basis;
    await store.verifySnapshot(references);
    const catalog: readonly OriginalDocument[] = sources.catalog?.documents ?? [];
    for (const item of store.snapshot().filter((x) => x.kind === 'calculation')) {
      const value = await store.readCalculation(item.resultRef),
        binding = value.binding;
      if (!binding) {
        result.omitted++;
        continue;
      }
      if (typeof binding.sourceRef !== 'string')
        throw new Error('CONVERSATION_HISTORY_BINDING_INVALID');
      const source = await store.read(binding.sourceRef),
        doc = catalog.find((d) => d.id === source.documentId);
      // This initial projection supports imported text only. Web/PDF/Child and
      // unbound numeric results remain unavailable rather than losing provenance.
      if (
        !doc ||
        doc.web ||
        doc.version !== source.version ||
        doc.name !== source.name ||
        doc.pages[source.page - 1] !== source.text ||
        sha256(source.text) !== binding.contentHash
      ) {
        result.omitted++;
        continue;
      }
      const projected: CalculationHistory['items'][number] = {
        kind: 'historical-bound-calculation',
        synthetic: true,
        sourceKind: 'synthetic-comparison-table',
        parentRunId: task.run.runId,
        contentHash: item.recordSha256,
        sourceVersions: [
          {
            sourceId: source.sourceId,
            documentId: source.documentId,
            version: source.version,
            page: source.page,
            sha256: source.sha256
          }
        ],
        producer: 'calculate_change@1',
        inputs: value.inputs,
        data: {
          difference: value.difference,
          ratio: value.ratio,
          increaseRatio: value.increaseRatio
        },
        unit: value.unit,
        currency: binding.currency,
        dataAsOf: binding.dataAsOf,
        coverage: binding.coverage,
        operands: { baseline: binding.baseline, current: binding.current },
        arithmetic: value.arithmetic
      };
      if (
        result.items.length >= 2 ||
        Buffer.byteLength(
          JSON.stringify({ ...result, items: [...result.items, projected], omitted: basis.length })
        ) > maxBytes
      ) {
        result.omitted++;
        continue;
      }
      result.items.push(projected);
    }
    return result;
  } catch {
    return { ...result, items: [], unavailable: 'original-result-or-source-unavailable' };
  }
}
