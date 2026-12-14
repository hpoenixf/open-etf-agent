import {
  createKnowledgeIndex,
  createKnowledgeTool,
  queryKnowledge,
  type KnowledgeIndex,
  type KnowledgeQuery
} from '../../src/knowledge/index.mts';
import { queryImportedKnowledge } from '../../src/knowledge/imported.mts';
declare const index: KnowledgeIndex;
declare const query: KnowledgeQuery;
const status: 'no-evidence' | 'partial' | 'complete' = queryKnowledge(index, query).status;
const text: string = createKnowledgeTool(index).execute(query).sources[0].text;
const count: number = createKnowledgeIndex({
  allowedDocuments: ['a'],
  config: { algorithm: 'bm25' }
}).pages;
const imported: Promise<{ sources: { page: number }[] }> = queryImportedKnowledge({
  projectDir: 'local',
  manifestSha256: 'synthetic',
  query: 'test'
});
void [status, text, count, imported];
// @ts-expect-error document selection must be explicit, never unscoped
queryKnowledge(index, { query: 'test', documentMode: 'all' });
// @ts-expect-error index identity cannot be changed by a tool
index.indexSha256 = 'new';
// @ts-expect-error limit is a count, not a CLI string
createKnowledgeTool(index).execute({ query: 'test', limit: '1' });

import { queryCurrentKnowledge, readCurrentKnowledgePage } from '../../src/knowledge/current.mts';
declare const current: Awaited<ReturnType<typeof queryCurrentKnowledge>>;
const physicalPage: number = current.sources[0].page;
const project = { projectDir: 'local', projectId: 'docs' };
// @ts-expect-error every page lookup must bind the original material revision
readCurrentKnowledgePage({ ...project, id: 'a', page: 1 });
type LocalFactory = NonNullable<Parameters<typeof queryCurrentKnowledge>[0]['backendFactory']>;
// @ts-expect-error local backend must expose a manifest identity and close on all exits
const invalidFactory: LocalFactory = async () => ({ maxTokens: 4 });
void [physicalPage, invalidFactory];

import {
  acquireKnowledgeVectors,
  inspectKnowledgeAcquisition
} from '../../src/knowledge/acquisition.mts';
import { submitPreparedKnowledgeTask } from '../../src/knowledge/prepared-task.mts';
declare const inspected: Awaited<ReturnType<typeof inspectKnowledgeAcquisition>>;
if (inspected.status === 'succeeded') {
  const id: string = inspected.vectorEvidence.pages[0].sourceId;
  const replay: false = inspected.automaticReplayAllowed;
  void [id, replay];
} else {
  // @ts-expect-error no evidence may be used before a successful terminal record
  void inspected.vectorEvidence;
}
declare const preparedTask: Parameters<typeof submitPreparedKnowledgeTask>[0];
// @ts-expect-error prepared admission cannot invoke an embedding adapter
submitPreparedKnowledgeTask({ ...preparedTask, embed: async () => [] });
declare const options: Parameters<typeof acquireKnowledgeVectors>[0];
declare const backend: NonNullable<typeof options.backend>;
// @ts-expect-error choose a single port per acquisition
acquireKnowledgeVectors({ ...options, backend, embed: async () => [] });

import { verifyKnowledgeResult } from '../../src/knowledge/index.mts';
declare const hostCall: { name: string; arguments: unknown };
verifyKnowledgeResult(createKnowledgeTool(index), hostCall, {});
