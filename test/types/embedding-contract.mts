import type {
  encodeTypedInputs,
  EmbeddingBackend,
  EncodeRequest
} from '../../src/embedding/embedding-protocol.mts';
import type { createLocalEmbeddingBackend } from '../../src/embedding/local-embedding-process.mts';
import type { createProjectLocalEmbedding } from '../../src/embedding/local-knowledge-runtime.mts';
import type { writeLocalModelManifest } from '../../src/embedding/local-model-manifest.mts';
import type { freezeVectorEvidence, fuseRanks } from '../../src/embedding/knowledge-vectors.mts';

declare const local: ReturnType<typeof createLocalEmbeddingBackend>;
declare const runtime: Awaited<ReturnType<typeof createProjectLocalEmbedding>>;
declare const encode: typeof encodeTypedInputs;
declare const prepared: EncodeRequest;
declare const writeManifest: typeof writeLocalModelManifest;
declare const evidence: ReturnType<typeof freezeVectorEvidence>;
declare const fuse: typeof fuseRanks;
const backend: EmbeddingBackend = local;
const input = { kind: 'query', id: 'q', text: 'fixture' } as const;
void encode({ inputs: [input], dimensions: 2, backend });
void runtime.encodeQuery(prepared);
// @ts-expect-error A raw query has not passed tokenization.
void runtime.encodeQuery(input);
// @ts-expect-error Silent truncation may not be enabled in a tokenization request.
void local.tokenize({ ...input, truncation: true });
// @ts-expect-error Both prompt roles, model identity and output are mandatory.
void writeManifest({ modelDir: 'model', prompts: { query: '' } });
// @ts-expect-error A verified query vector is immutable.
evidence.snapshot.queries[0].vector[0] = 0;
const combined = fuse([{ documentId: 'd', page: 1, text: 'value' }], []);
const text: string = combined[0].text;
void text;
local.close();
runtime.close();
