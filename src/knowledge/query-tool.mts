import { isDeepStrictEqual } from 'node:util';
import { sha256, normalizeDocumentCatalog, documentCatalogBinding } from '../artifacts/source.mts';
import { freezeVectorEvidence } from '../embedding/knowledge-vectors.mts';
import {
  createKnowledgeIndex,
  createKnowledgeTool,
  queryKnowledge,
  KNOWLEDGE_QUERY_GUIDANCE
} from './index.mts';
import { encodeTypedInputs } from '../embedding/embedding-protocol.mts';
import { validateKnowledgeQueryConfig } from './query-session.mts';

import { canonical, fail, object } from '../session/codec.mts';
import type { Claim } from '../session/contracts.mts';
import type { RuntimeToolCall } from '../runtime/proposal.mts';
import type { DispatchContext } from '../tools/host-contract.mts';
import type { QueryCall, Completed, QueryEffect, Encoding } from './query-session.mts';

type Stage = 'tokenize' | 'encode';
type MaybeAsync<T> = T | Promise<T>;
type TokenInput = Readonly<{
  kind: 'document' | 'query';
  id: string;
  text: string;
  truncation: false;
  signal?: AbortSignal;
}>;
type EncodingInput = TokenInput &
  Readonly<{ tokenIds: readonly number[]; tokenIdsSha256: string; inputSha256: string }>;
interface LocalBackend {
  identity: { model: string; manifestSha256: string };
  maxTokens: number;
  tokenize(input: TokenInput): MaybeAsync<{ tokenIds: readonly unknown[]; truncated: boolean }>;
  encodeQuery(
    input: EncodingInput
  ): MaybeAsync<{ vector: readonly unknown[]; truncated: boolean; tokenIdsSha256: string }>;
}
type SessionStore = Partial<
  Record<
    | 'knowledgeQueryEffect'
    | 'dispatchKnowledgeQuery'
    | 'completeKnowledgeQuery'
    | 'knowledgeQueryEffectAsync'
    | 'dispatchKnowledgeQueryAsync'
    | 'completeKnowledgeQueryAsync',
    unknown
  >
>;
interface SessionPorts {
  read(runId: string, callId: string): MaybeAsync<QueryEffect | null>;
  dispatch(claim: Claim, callId: string, stage: Stage): MaybeAsync<unknown>;
  complete(
    claim: Claim,
    callId: string,
    encoded: Omit<Encoding, 'kind'> & { kind: 'query' | 'document' }
  ): MaybeAsync<Completed>;
}
// Session validates persisted effects at the database boundary. Pick the
// entire native or local trio once; never substitute a missing native method.
function hasPorts(ports: Record<keyof SessionPorts, unknown>): ports is SessionPorts {
  return Object.values(ports).every((effect) => typeof effect === 'function');
}
interface Options {
  catalog: unknown;
  allowedDocuments: readonly string[];
  config?: { algorithm?: string; maxResults?: number; maxSourceBytes?: number };
  vectorEvidence: unknown;
  sourceManifestSha256: string | null;
  queryConfig: {
    modelManifestSha256: string;
    maxTokens: number;
    maxQueries: number;
    pageEvidenceSha256?: string;
  };
  store: SessionStore;
  runId: string;
  getClaim?: () => Claim | undefined;
  nativeSession?: boolean;
  backendFactory?: () => unknown;
}
type PageVectors = Readonly<{
  provider: Readonly<{ id: string; model: string; revision: string }>;
  dimensions: number;
  pages: readonly unknown[];
}>;
const hash = (v: unknown): string => sha256(canonical(v));
export const pageVectorIdentity = (v: PageVectors) =>
  hash({ provider: v.provider, dimensions: v.dimensions, pages: v.pages });

// The local encoder is an execution resource, never a replay/verification port.
// Session's original tool-dispatch transaction reserves the query and both stages.
export function createDynamicKnowledgeTool({
  catalog: inputCatalog,
  allowedDocuments,
  config,
  vectorEvidence,
  sourceManifestSha256,
  queryConfig,
  store,
  runId,
  getClaim,
  nativeSession = false,
  backendFactory
}: Options) {
  const catalog = normalizeDocumentCatalog(inputCatalog);
  const frozen = freezeVectorEvidence(vectorEvidence, { catalog, allowedDocuments }).snapshot;
  if (
    frozen.provider.id !== 'local-sentence-transformers' ||
    frozen.provider.revision !== queryConfig?.modelManifestSha256
  )
    fail('KNOWLEDGE_QUERY_MODEL_CHANGED');
  const catalogBinding = documentCatalogBinding(catalog),
    profile = Object.freeze(
      validateKnowledgeQueryConfig({
        schemaVersion: 'local-knowledge-query@1',
        model: frozen.provider.model,
        manifestSha256: queryConfig.modelManifestSha256,
        sourceManifestSha256,
        catalogSha256: catalogBinding.sha256,
        pageEvidenceSha256: pageVectorIdentity(frozen),
        dimensions: frozen.dimensions,
        maxTokens: queryConfig.maxTokens,
        maxQueries: queryConfig.maxQueries
      })
    );
  if (
    queryConfig.pageEvidenceSha256 !== undefined &&
    queryConfig.pageEvidenceSha256 !== profile.pageEvidenceSha256
  )
    fail('KNOWLEDGE_QUERY_MODEL_CHANGED');
  const binding = Object.freeze({
    id: 'knowledge-query-effect',
    version: profile.schemaVersion,
    contentSha256: hash(profile)
  });
  const index = createKnowledgeIndex({
      catalog,
      allowedDocuments,
      config: { ...config, algorithm: 'hybrid' },
      vectorEvidence: frozen
    }),
    base = createKnowledgeTool(index);
  const ports = {
    read: nativeSession ? store.knowledgeQueryEffectAsync : store.knowledgeQueryEffect,
    dispatch: nativeSession ? store.dispatchKnowledgeQueryAsync : store.dispatchKnowledgeQuery,
    complete: nativeSession ? store.completeKnowledgeQueryAsync : store.completeKnowledgeQuery
  };
  if (!hasPorts(ports)) fail('KNOWLEDGE_QUERY_RUNTIME_REQUIRED');
  const { read: readEffect, dispatch: dispatchEffect, complete: completeEffect } = ports;
  let backend: LocalBackend | undefined;
  async function executionBackend() {
    if (!backend) {
      if (typeof backendFactory !== 'function') fail('KNOWLEDGE_QUERY_RUNTIME_REQUIRED');
      // A project may supply a fixture. Its identity is checked here before
      // using the protocol, which validates every token and vector response.
      backend = (await backendFactory()) as LocalBackend | undefined;
    }
    if (
      backend?.identity?.model !== profile.model ||
      backend?.identity?.manifestSha256 !== profile.manifestSha256 ||
      backend?.maxTokens !== profile.maxTokens
    )
      fail('KNOWLEDGE_QUERY_MODEL_CHANGED');
    return backend;
  }
  function claimToken() {
    const token = getClaim?.();
    if (!token || token.runId !== runId || (token.rootId !== undefined && token.rootId !== runId))
      fail('KNOWLEDGE_QUERY_SCOPE');
    return token;
  }
  async function receipt(call: RuntimeToolCall) {
    const f = await readEffect.call(store, runId, call.id);
    if (!f || f.status !== 'completed') return null;
    if (f.profileSha256 !== binding.contentSha256 || !isDeepStrictEqual(f.call, call))
      fail('KNOWLEDGE_RESULT_MISMATCH');
    return f;
  }
  function result(f: Completed) {
    const evidence = {
      ...frozen,
      queries: [{ querySha256: sha256(f.call.arguments.query), vector: f.encoded.vector }]
    };
    const current = createKnowledgeIndex({
      catalog,
      allowedDocuments,
      config: index.config,
      vectorEvidence: evidence
    });
    return queryKnowledge(current, f.call.arguments, {
      queryAcquisition: {
        schemaVersion: profile.schemaVersion,
        requestSha256: f.requestSha256,
        receiptSha256: hash(f),
        reservedPhysicalOperations: 2,
        dispatchedPhysicalOperations: f.dispatchedPhysicalOperations
      }
    });
  }
  const tool = {
    ...base,
    historyCompaction: base.historyCompaction as 'read-only@1',
    description:
      'Query this Run’s admitted original text with cached page vectors and one new local query embedding. Each call reserves one query slot and two local protocol operations before execution. It never fetches sources or calls a billable embedding service. Completed query receipts are read during recovery; uncertain work is never retried. Returns original whole pages with exact sourceId and ResultRef for citations. Ranking is not an answerability judgment. Coverage describes only the admitted collection, not global absence or freshness. ' +
      KNOWLEDGE_QUERY_GUIDANCE,
    recoveryVersion: profile.schemaVersion,
    async validate(args: unknown) {
      base.validate(args);
      await executionBackend();
    },
    async execute(args: QueryCall['arguments'], context: DispatchContext) {
      const { callId, signal } = context ?? {};
      const call = { id: callId, name: 'knowledge_query', arguments: structuredClone(args) },
        f = await readEffect.call(store, runId, callId),
        token = claimToken();
      if (
        !f ||
        f.status !== 'reserved' ||
        f.dispatchedPhysicalOperations !== 0 ||
        f.fence !== token?.fence ||
        f.profileSha256 !== binding.contentSha256 ||
        !isDeepStrictEqual(f.call, call)
      )
        fail('KNOWLEDGE_QUERY_OUTCOME_UNKNOWN');
      signal?.throwIfAborted();
      const actual = await executionBackend();
      const guarded = {
        identity: actual.identity,
        maxTokens: actual.maxTokens,
        tokenize: async (input: TokenInput) => {
          signal?.throwIfAborted();
          await dispatchEffect.call(store, claimToken(), callId, 'tokenize');
          signal?.throwIfAborted();
          return actual.tokenize(input);
        },
        encodeDocument: () => fail('KNOWLEDGE_QUERY_DOCUMENT_ENCODING_FORBIDDEN'),
        encodeQuery: async (input: EncodingInput) => {
          signal?.throwIfAborted();
          await dispatchEffect.call(store, claimToken(), callId, 'encode');
          signal?.throwIfAborted();
          return actual.encodeQuery(input);
        }
      };
      const [encoded] = await encodeTypedInputs({
        inputs: [{ kind: 'query', id: sha256(args.query), text: args.query }],
        dimensions: profile.dimensions,
        backend: guarded,
        signal
      });
      signal?.throwIfAborted();
      try {
        const completed = await completeEffect.call(store, claimToken(), callId, encoded);
        signal?.throwIfAborted();
        return result(completed);
      } catch (error) {
        if (!nativeSession || !object(error) || error.code !== 'POSTGRES_ACK_UNKNOWN') throw error;
        // A dropped COMMIT is confirmed only by the original same-fence durable
        // receipt. Neither encoding nor the write is retried.
        const completed = await receipt(call);
        if (completed?.fence !== token.fence || !isDeepStrictEqual(completed.encoded, encoded))
          fail('KNOWLEDGE_QUERY_OUTCOME_UNKNOWN');
        signal?.throwIfAborted();
        return result(completed);
      }
    },
    async reconcile(args: object, context: DispatchContext) {
      const { callId } = context ?? {};
      base.validate(args);
      const f = await receipt({ id: callId, name: 'knowledge_query', arguments: args });
      return f ? result(f) : null;
    },
    async verifyResult(value: unknown, context: { call: RuntimeToolCall }) {
      const { call } = context ?? {};
      const f = await receipt(call);
      if (!f) fail('KNOWLEDGE_RESULT_MISMATCH');
      if (!object(value) || !Array.isArray(value.sources)) fail('KNOWLEDGE_RESULT_MISMATCH');
      const plain = {
        ...value,
        sources: value.sources.map((s: Record<string, unknown>) => {
          const { resultRef, ...original } = s;
          return original;
        })
      };
      if (!isDeepStrictEqual(plain, result(f))) fail('KNOWLEDGE_RESULT_MISMATCH');
    }
  };
  return { profile, binding, catalogBinding, tool };
}
