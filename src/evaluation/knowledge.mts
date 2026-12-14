import { sha256, normalizeDocumentCatalog, documentCatalogBinding } from '../artifacts/source.mts';
import {
  createKnowledgeIndex,
  queryKnowledge,
  KNOWLEDGE_VERSION,
  BM25_HEALTH_KNOWLEDGE_VERSION,
  HYBRID_KNOWLEDGE_VERSION
} from '../knowledge/index.mts';
type Input = {
  catalog: unknown;
  allowedDocuments: unknown;
  vectorEvidence?: unknown;
  evaluation: unknown;
  signal?: AbortSignal;
};
type Profile = 'lexical' | 'bm25' | 'hybrid';
type Annotation = 'direct-answer' | 'explicitly-unspecified' | 'insufficient';
type Rankings = {
  sourceIds: string[];
  recall: number | null;
  reciprocalRank: number | null;
  status: string;
  byteLimited: boolean;
  encodingLimited: boolean;
  vectorAvailable?: boolean;
  falsePositive?: boolean;
  noEvidenceCorrect?: boolean;
};
type LabelledRankings = Omit<Rankings, 'falsePositive' | 'noEvidenceCorrect'> & {
  candidateReturned: boolean;
  labelledSupportRetrieved: boolean | null;
};
type Positional = {
  relevantSourceIds: string[];
  profiles: Record<Profile, Rankings>;
  querySha256: string;
};
type LabelledRow = Omit<Positional, 'profiles'> & {
  answerability: Annotation;
  profiles: Record<Profile, LabelledRankings>;
};
type Metrics = {
  indexSha256: string;
  recallAtK: number | null;
  mrrAtK: number | null;
  noEvidenceAccuracy?: number | null;
  falsePositiveRate?: number | null;
};
const profilesRecord = <V,>(read: (name: Profile) => V): Record<Profile, V> => ({
  lexical: read('lexical'),
  bm25: read('bm25'),
  hybrid: read('hybrid')
});
const list = (v: unknown): v is unknown[] => Array.isArray(v);
const int = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const mean = <T,>(items: readonly T[], get: (value: T) => number) =>
  items.length ? items.reduce((n, row) => n + get(row), 0) / items.length : null;
function fail(): never {
  throw Object.assign(new Error('KNOWLEDGE_EVALUATION_INPUT'), {
    code: 'KNOWLEDGE_EVALUATION_INPUT'
  });
}
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  object(v) && Object.keys(v).sort().join(',') === [...keys].sort().join(',');
// An evaluator of supplied labels, not an independent source of relevance truth.
// There is no network/provider port and no automatic qualification pass threshold.
export function evaluateKnowledgeRetrieval(input: Input) {
  const evaluation = input.evaluation;
  return object(evaluation) && evaluation.schemaVersion === 'knowledge-retrieval-evaluation@3'
    ? evaluateAnswerability(input)
    : evaluateBase(input);
}
function evaluateBase({
  catalog: rawCatalog,
  allowedDocuments,
  vectorEvidence,
  evaluation,
  signal
}: Input) {
  const catalog = normalizeDocumentCatalog(rawCatalog);
  if (!list(allowedDocuments)) fail();
  const negativeCases =
    object(evaluation) && evaluation.schemaVersion === 'knowledge-retrieval-evaluation@2';
  if (
    !exact(evaluation, ['schemaVersion', 'provenance', 'k', 'cases']) ||
    (evaluation.schemaVersion !== 'knowledge-retrieval-evaluation@1' &&
      evaluation.schemaVersion !== 'knowledge-retrieval-evaluation@2') ||
    (evaluation.provenance !== 'synthetic' && evaluation.provenance !== 'externally-supplied') ||
    !int(evaluation.k) ||
    evaluation.k < 1 ||
    evaluation.k > 8 ||
    !list(evaluation.cases) ||
    evaluation.cases.length < 1 ||
    evaluation.cases.length > 16
  )
    fail();
  const ids = new Set(
      catalog.documents
        .filter((d) => allowedDocuments.includes(d.id))
        .flatMap((d) => d.pages.map((_, i) => `${d.id}@${d.version}:p${i + 1}`))
    ),
    seen = new Set<string>();
  const k = evaluation.k;
  const cases = Array.from(evaluation.cases).map((c) => {
    if (
      !exact(c, ['query', 'relevantSourceIds']) ||
      typeof c.query !== 'string' ||
      !c.query.trim() ||
      Buffer.byteLength(c.query) > 512 ||
      c.query.includes('\0') ||
      seen.has(c.query) ||
      !list(c.relevantSourceIds) ||
      (!negativeCases && !c.relevantSourceIds.length) ||
      c.relevantSourceIds.length > ids.size ||
      new Set(c.relevantSourceIds).size !== c.relevantSourceIds.length ||
      !Array.from(c.relevantSourceIds).every(
        (id): id is string => typeof id === 'string' && ids.has(id)
      )
    )
      fail();
    seen.add(c.query);
    return { query: c.query, relevantSourceIds: (c.relevantSourceIds as string[]).slice().sort() };
  });
  const configuration = [
    ['lexical', KNOWLEDGE_VERSION, {}],
    ['bm25', BM25_HEALTH_KNOWLEDGE_VERSION, { algorithm: 'bm25' }],
    ['hybrid', HYBRID_KNOWLEDGE_VERSION, { algorithm: 'hybrid' }]
  ] as const;
  const profiles = configuration.map(([name, version, config]) => ({
    name,
    index: createKnowledgeIndex({
      catalog,
      allowedDocuments,
      version,
      config: { ...config, maxResults: k, maxSourceBytes: 512000 },
      ...(name === 'hybrid' ? { vectorEvidence } : {}),
      signal
    })
  }));
  const rows: Positional[] = cases.map((c) => ({
    querySha256: sha256(c.query),
    relevantSourceIds: c.relevantSourceIds,
    profiles: profilesRecord<Rankings>((name) => {
      const index = profiles.find((value) => value.name === name)?.index;
      if (!index) fail();
      const r = queryKnowledge(
          index,
          { query: c.query, limit: k },
          { signal, queryAcquisition: undefined }
        ),
        sourceIds: string[] = r.sources.map((s: { sourceId: string }) => s.sourceId),
        first = sourceIds.findIndex((id) => c.relevantSourceIds.includes(id));
      if (name === 'hybrid' && !r.retrieval) fail();
      return {
        sourceIds,
        recall: c.relevantSourceIds.length
          ? sourceIds.filter((id) => c.relevantSourceIds.includes(id)).length /
            c.relevantSourceIds.length
          : null,
        reciprocalRank: c.relevantSourceIds.length ? (first < 0 ? 0 : 1 / (first + 1)) : null,
        ...(negativeCases && !c.relevantSourceIds.length
          ? {
              falsePositive: sourceIds.length > 0,
              noEvidenceCorrect: r.status === 'no-evidence' && sourceIds.length === 0
            }
          : {}),
        status: r.status,
        byteLimited: r.coverage.byteLimited,
        encodingLimited: r.coverage.encodingLimited,
        ...(name === 'hybrid'
          ? { vectorAvailable: r.retrieval?.channels.vector.status === 'available' }
          : {})
      };
    })
  }));
  const positives = rows.filter((r) => r.relevantSourceIds.length),
    negatives = rows.filter((r) => !r.relevantSourceIds.length);
  const means = profilesRecord<Metrics>((name) => {
    const index = profiles.find((p) => p.name === name)?.index;
    if (!index) fail();
    return {
      indexSha256: index.indexSha256,
      recallAtK: mean(positives, (row) => Number(row.profiles[name].recall)),
      mrrAtK: mean(positives, (row) => Number(row.profiles[name].reciprocalRank)),
      ...(negativeCases
        ? {
            noEvidenceAccuracy: mean(negatives, (r) => Number(r.profiles[name].noEvidenceCorrect)),
            falsePositiveRate: mean(negatives, (r) => Number(r.profiles[name].falsePositive))
          }
        : {})
    };
  });
  return {
    schemaVersion: negativeCases
      ? ('knowledge-retrieval-evaluation-result@2' as const)
      : ('knowledge-retrieval-evaluation-result@1' as const),
    ...(negativeCases
      ? { positiveQueries: positives.length, negativeQueries: negatives.length }
      : {}),
    provenance: evaluation.provenance,
    qualification: 'not-certified' as const,
    boundary:
      'Metrics measure supplied relevance labels on the admitted snapshot only; external labels and provider provenance are not authenticated. Synthetic results are not semantic quality acceptance.',
    catalog: documentCatalogBinding(catalog),
    evaluationSha256: sha256(
      JSON.stringify({
        ...(negativeCases ? { schemaVersion: evaluation.schemaVersion } : {}),
        provenance: evaluation.provenance,
        k: evaluation.k,
        cases
      })
    ),
    vectorEvidenceSha256: profiles[2].index.vectorEvidenceSha256,
    k: evaluation.k,
    cases: rows,
    vectorCoveredQueries: rows.filter((r) => r.profiles.hybrid.vectorAvailable).length,
    totalQueries: rows.length,
    metrics: means
  };
}

// v3 measures retrieval against explicitly supplied answerability annotations.
// It does not infer answerability from scores or grade any generated answer.
// Keep v1/v2 outputs and their historical meaning byte-identical.
function evaluateAnswerability({
  catalog,
  allowedDocuments,
  vectorEvidence,
  evaluation,
  signal
}: Input) {
  if (!exact(evaluation, ['schemaVersion', 'provenance', 'k', 'cases']) || !list(evaluation.cases))
    fail();
  const cases = Array.from(evaluation.cases, (c) => {
    if (
      !exact(c, ['query', 'relevantSourceIds', 'answerability']) ||
      (c.answerability !== 'direct-answer' &&
        c.answerability !== 'explicitly-unspecified' &&
        c.answerability !== 'insufficient') ||
      !list(c.relevantSourceIds) ||
      (c.answerability === 'insufficient') !== (c.relevantSourceIds.length === 0)
    )
      fail();
    return {
      query: c.query,
      relevantSourceIds: [...c.relevantSourceIds],
      answerability: c.answerability as Annotation
    };
  });
  const r = evaluateBase({
    catalog,
    allowedDocuments,
    vectorEvidence,
    signal,
    evaluation: {
      ...evaluation,
      schemaVersion: 'knowledge-retrieval-evaluation@2',
      cases: cases.map(({ answerability, ...c }) => c)
    }
  });
  const rows: LabelledRow[] = r.cases.map((row, i) => ({
    ...row,
    answerability: cases[i].answerability,
    profiles: profilesRecord<LabelledRankings>((name) => {
      const p = row.profiles[name];
      const {
        falsePositive: _falsePositive,
        noEvidenceCorrect: _noEvidenceCorrect,
        ...retrieval
      } = p;
      return {
        ...retrieval,
        candidateReturned: p.sourceIds.length > 0,
        labelledSupportRetrieved:
          cases[i].answerability === 'insufficient'
            ? null
            : p.sourceIds.some((id) => row.relevantSourceIds.includes(id))
      };
    })
  }));
  const identity = {
    schemaVersion: evaluation.schemaVersion,
    provenance: evaluation.provenance,
    k: evaluation.k,
    cases: cases.map((c) => ({ ...c, relevantSourceIds: [...c.relevantSourceIds].sort() }))
  };
  return {
    ...r,
    schemaVersion: 'knowledge-retrieval-evaluation-result@3' as const,
    evaluationSha256: sha256(JSON.stringify(identity)),
    boundary:
      'Retrieval metrics use supplied answerability and supporting-source labels, not inferred semantic truth. Candidate return on insufficient cases is not a final-answer error. Generated answers are not evaluated.',
    finalAnswerQuality: 'not-evaluated',
    answerabilityCounts: Object.fromEntries(
      ['direct-answer', 'explicitly-unspecified', 'insufficient'].map((s) => [
        s,
        cases.filter((c) => c.answerability === s).length
      ])
    ),
    cases: rows,
    metrics: profilesRecord((name) => {
      const {
        falsePositiveRate: _falsePositiveRate,
        noEvidenceAccuracy: _noEvidenceAccuracy,
        ...retrieval
      } = r.metrics[name];
      return {
        ...retrieval,
        labelledSupportHitRate: mean(
          rows.filter((r) => r.answerability !== 'insufficient'),
          (r) => Number(r.profiles[name].labelledSupportRetrieved)
        ),
        candidateReturnRateOnInsufficient: mean(
          rows.filter((r) => r.answerability === 'insufficient'),
          (r) => Number(r.profiles[name].candidateReturned)
        )
      };
    })
  };
}
