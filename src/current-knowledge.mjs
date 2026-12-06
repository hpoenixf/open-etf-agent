import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { createKnowledgeIndex, queryKnowledge } from './knowledge.mjs';
import { PROJECT_SOURCE_LIMITS } from './project-sources.mjs';
import { openResearchMaterials } from './research-materials.mjs';
import { readProjectJson } from './research-project.mjs';
import { normalizeDocumentCatalog, sha256 } from './source.mjs';
import { createProjectLocalEmbedding } from './local-knowledge-runtime.mjs';
import { encodeTypedInputs } from './embedding-protocol.mjs';
import { freezeVectorEvidence } from './knowledge-vectors.mjs';
import { ensureSafeDirectory, safeDirectory } from './storage-files.mjs';

const EMBEDDING_TIMEOUT_MS = 30000;
const CACHE_LIMIT = 1048576 + 1024;
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const hash = (value) => sha256(JSON.stringify(value));
const isHash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hasKeys = (value, keys) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === keys;

function embeddingConfig(config) {
  if (config === undefined) return;
  const { mapping, profile } = config ?? {};
  if (
    !hasKeys(config, 'mapping,profile') ||
    !hasKeys(mapping, 'manifestFile,modelDirectory,python,schemaVersion') ||
    mapping.schemaVersion !== 'local-embedding-runtime@1' ||
    ![mapping.manifestFile, mapping.modelDirectory, mapping.python].every(
      (path) => typeof path === 'string' && isAbsolute(path) && !path.includes('\0')
    ) ||
    !hasKeys(profile, 'dimensions,manifestSha256,maxTokens,model') ||
    !isHash(profile.manifestSha256) ||
    typeof profile.model !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(profile.model) ||
    !Number.isSafeInteger(profile.dimensions) ||
    profile.dimensions < 1 ||
    profile.dimensions > 1024 ||
    !Number.isSafeInteger(profile.maxTokens) ||
    profile.maxTokens < 1 ||
    profile.maxTokens > 1048576
  ) {
    fail('KNOWLEDGE_EMBEDDING_CONFIG');
  }
  return structuredClone(config);
}

function materialDocument({ id, revision, contentKey, bundle }) {
  const [file] = bundle.manifest.files;
  const pdf = bundle.pdfSnapshot;
  const pages = pdf ? pdf.pages : bundle.catalog.documents[0].pages;
  return {
    id,
    revision,
    contentKey,
    version: bundle.manifestSha256,
    name: file.name,
    kind: file.kind,
    originalSha256: file.originalSha256,
    pages,
    ...(pdf ? { parser: pdf.parser } : {})
  };
}

async function corpus({ projectDir, projectId, signal }) {
  const store = await openResearchMaterials({ projectDir, projectId });
  const { generationSha256, materials } = await store.current({ signal });
  const documents = materials
    .map(materialDocument)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const indexed = new Map(),
    seenContents = new Set();
  let totalBytes = 0;
  for (const document of documents) {
    if (seenContents.has(document.contentKey)) continue;
    seenContents.add(document.contentKey);
    const pages = document.pages.flatMap((text, index) => (text.trim() ? [index + 1] : []));
    if (!pages.length) continue;
    totalBytes += pages.reduce(
      (total, page) => total + Buffer.byteLength(document.pages[page - 1]),
      0
    );
    if (totalBytes > PROJECT_SOURCE_LIMITS.catalogBytes) fail('KNOWLEDGE_CURRENT_COLLECTION_LIMIT');
    indexed.set(document.id, { document, pages });
  }
  // Keep physical coordinates outside the compact page list that BM25 uses.
  const catalog = indexed.size
    ? normalizeDocumentCatalog({
        schemaVersion: 'document-catalog@1',
        id: 'current-materials:' + generationSha256,
        documents: [...indexed.values()].map(({ document: doc, pages }) => ({
          id: doc.id,
          name: doc.name,
          version: doc.version,
          pages: pages.map((page) => doc.pages[page - 1])
        }))
      })
    : null;
  return { store, generationSha256, catalog, indexed, materials: materials.length };
}

function originalPage(document, page) {
  if (!Number.isSafeInteger(page) || page < 1 || page > document.pages.length)
    fail('KNOWLEDGE_PAGE_NOT_FOUND');
  const text = document.pages[page - 1];
  if (!text.trim()) fail('KNOWLEDGE_PAGE_NO_TEXT');
  return {
    documentId: document.id,
    name: document.name,
    revision: document.revision,
    manifestSha256: document.version,
    originalSha256: document.originalSha256,
    kind: document.kind,
    sourceId: document.id + '@' + document.version + ':p' + page,
    page,
    pageCount: document.pages.length,
    sha256: sha256(text),
    text,
    mediaType: 'text/plain; charset=utf-8',
    ...(document.parser ? { parser: document.parser, extraction: 'text-layer' } : {})
  };
}

function allowedDocuments(catalog) {
  return catalog.documents.map((document) => document.id);
}

function cachePath(projectDir, profile, lexical) {
  return join(
    projectDir,
    'knowledge-index',
    profile.manifestSha256 + '-' + lexical.indexSha256 + '.json'
  );
}

async function syncDirectory(directory) {
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writeCache(path, value, signal) {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > CACHE_LIMIT) fail('KNOWLEDGE_VECTOR_INDEX_LIMIT');
  const directory = await ensureSafeDirectory(dirname(path));
  await syncDirectory(dirname(directory));
  const temp = join(directory, '.prepared-' + randomUUID());
  let file;
  try {
    file = await open(temp, 'wx', 0o600);
    await file.writeFile(bytes);
    await file.sync();
    await file.close();
    file = null;
    await safeDirectory(directory);
    signal?.throwIfAborted();
    await rename(temp, path);
    await syncDirectory(directory);
  } finally {
    await file?.close().catch(() => {});
    await unlink(temp).catch(() => {});
  }
}

async function encode(inputs, config, backendFactory, signal) {
  const timeout = AbortSignal.timeout(EMBEDDING_TIMEOUT_MS);
  const localSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  localSignal.throwIfAborted();
  const backend = await backendFactory({ ...config, timeoutMs: EMBEDDING_TIMEOUT_MS });
  try {
    if (
      backend.identity?.manifestSha256 !== config.profile.manifestSha256 ||
      backend.identity?.model !== config.profile.model ||
      backend.maxTokens !== config.profile.maxTokens
    )
      fail('KNOWLEDGE_EMBEDDING_CONFIG');
    return await encodeTypedInputs({
      inputs,
      dimensions: config.profile.dimensions,
      backend,
      signal: localSignal
    });
  } finally {
    backend.close();
  }
}

async function vectorIndex({ projectDir, catalog, lexical, config, backendFactory, signal }) {
  const { profile } = config;
  let frozen;
  try {
    const inputs = catalog.documents.flatMap((doc) =>
      doc.pages.map((text, i) => ({
        kind: 'document',
        id: doc.id + '@' + doc.version + ':p' + (i + 1),
        text
      }))
    );
    const encoded = await encode(inputs, config, backendFactory, signal);
    const pages = encoded.map((row, i) => ({
      sourceId: row.id,
      sha256: sha256(inputs[i].text),
      vector: row.vector
    }));
    const evidence = {
      schemaVersion: 'knowledge-vector-evidence@1',
      provider: {
        id: 'local-sentence-transformers',
        model: profile.model,
        revision: profile.manifestSha256
      },
      dimensions: profile.dimensions,
      pages,
      queries: []
    };
    frozen = freezeVectorEvidence(evidence, {
      catalog,
      allowedDocuments: allowedDocuments(catalog),
      pageIndexOnly: true
    });
  } catch {
    signal?.throwIfAborted();
    return { status: 'unavailable', reason: 'local-embedding-unavailable' };
  }
  await writeCache(
    cachePath(projectDir, profile, lexical),
    {
      schemaVersion: 'current-knowledge-vectors@1',
      lexicalIndexSha256: lexical.indexSha256,
      evidenceSha256: frozen.sha256,
      evidence: frozen.snapshot
    },
    signal
  );
  return { status: 'ready', pages: frozen.snapshot.pages.length, sha256: frozen.sha256 };
}

async function queryVectors({
  projectDir,
  catalog,
  lexical,
  config,
  query,
  backendFactory,
  signal
}) {
  const { profile } = config;
  let frozen;
  try {
    const record = await readProjectJson(cachePath(projectDir, profile, lexical), CACHE_LIMIT);
    if (
      !hasKeys(record, 'evidence,evidenceSha256,lexicalIndexSha256,schemaVersion') ||
      record.schemaVersion !== 'current-knowledge-vectors@1' ||
      !isHash(record.lexicalIndexSha256)
    )
      fail('KNOWLEDGE_VECTOR_INDEX');
    if (record.lexicalIndexSha256 !== lexical.indexSha256)
      return { status: 'unavailable', reason: 'index-out-of-date' };
    frozen = freezeVectorEvidence(record.evidence, {
      catalog,
      allowedDocuments: allowedDocuments(catalog),
      pageIndexOnly: true
    });
    const { provider, dimensions } = frozen.snapshot;
    if (
      frozen.sha256 !== record.evidenceSha256 ||
      provider.id !== 'local-sentence-transformers' ||
      provider.model !== profile.model ||
      provider.revision !== profile.manifestSha256 ||
      dimensions !== profile.dimensions
    )
      fail('KNOWLEDGE_VECTOR_INDEX');
  } catch (error) {
    return {
      status: 'unavailable',
      reason: error.code === 'ENOENT' ? 'index-not-built' : 'index-unreadable'
    };
  }
  try {
    const querySha256 = sha256(query);
    const [receipt] = await encode(
      [{ kind: 'query', id: querySha256, text: query }],
      config,
      backendFactory,
      signal
    );
    const index = createKnowledgeIndex({
      catalog,
      allowedDocuments: allowedDocuments(catalog),
      config: { algorithm: 'hybrid' },
      vectorEvidence: { ...frozen.snapshot, queries: [{ querySha256, vector: receipt.vector }] },
      signal
    });
    return { status: 'available', index };
  } catch {
    signal?.throwIfAborted();
    return { status: 'unavailable', reason: 'local-embedding-unavailable' };
  }
}

// The factory override is an in-process test seam. The CLI passes a validated
// local process configuration and uses the default factory.
export async function rebuildCurrentKnowledge({
  projectDir,
  projectId,
  embedding,
  signal,
  backendFactory = createProjectLocalEmbedding
}) {
  const config = embeddingConfig(embedding);
  const { store, catalog, generationSha256, materials } = await corpus({
    projectDir,
    projectId,
    signal
  });
  const lexical =
    catalog &&
    createKnowledgeIndex({
      catalog,
      allowedDocuments: allowedDocuments(catalog),
      config: { algorithm: 'bm25' },
      signal
    });
  const vector = !config
    ? { status: 'not-configured' }
    : !lexical
      ? { status: 'unavailable', reason: 'no-indexable-pages' }
      : await vectorIndex({ projectDir, catalog, lexical, config, backendFactory, signal });
  signal?.throwIfAborted();
  await store.assertCurrent(generationSha256);
  return {
    schemaVersion: 'current-knowledge-index@1',
    generationSha256,
    materials,
    documents: lexical?.documents ?? 0,
    pages: lexical?.pages ?? 0,
    indexSha256: lexical?.indexSha256 ?? null,
    retrieval: { lexical: { status: 'available', algorithm: 'bm25' }, vector }
  };
}

export async function queryCurrentKnowledge({
  projectDir,
  projectId,
  query,
  embedding,
  signal,
  backendFactory = createProjectLocalEmbedding
}) {
  if (
    typeof query !== 'string' ||
    !query.trim() ||
    query.includes('\0') ||
    Buffer.byteLength(query) > 512
  )
    fail('KNOWLEDGE_QUERY');
  const config = embeddingConfig(embedding);
  const { store, catalog, generationSha256, indexed } = await corpus({
    projectDir,
    projectId,
    signal
  });
  const lexical =
    catalog &&
    createKnowledgeIndex({
      catalog,
      allowedDocuments: allowedDocuments(catalog),
      config: { algorithm: 'bm25' },
      signal
    });
  const { index, ...vector } = !config
    ? { status: 'not-configured' }
    : !lexical
      ? { status: 'unavailable', reason: 'no-indexable-pages' }
      : await queryVectors({ projectDir, catalog, lexical, config, query, backendFactory, signal });
  const selected = index ?? lexical;
  const result = selected ? queryKnowledge(selected, { query }, { signal }) : null;
  const sources = (result?.sources ?? []).map(({ documentId, page }) => {
    const { document, pages } = indexed.get(documentId);
    return originalPage(document, pages[page - 1]);
  });
  signal?.throwIfAborted();
  await store.assertCurrent(generationSha256);
  return {
    schemaVersion: 'current-knowledge-query@1',
    generationSha256,
    indexSha256: selected?.indexSha256 ?? null,
    algorithm: index ? 'rrf' : 'bm25',
    status: result?.status ?? 'no-evidence',
    sources,
    coverage: {
      ...(result?.coverage ?? { documents: 0, pages: 0, matched: 0, returned: 0 }),
      scope: 'current-project-materials'
    },
    retrieval: { lexical: { status: 'available', algorithm: 'bm25' }, vector }
  };
}

export async function readCurrentKnowledgePage({
  projectDir,
  projectId,
  id,
  revision,
  page,
  expectedSha256,
  signal
}) {
  if (
    typeof id !== 'string' ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    (expectedSha256 !== undefined && !isHash(expectedSha256))
  )
    fail('KNOWLEDGE_PAGE_REFERENCE');
  const store = await openResearchMaterials({ projectDir, projectId });
  const {
    materials: [material],
    generationSha256
  } = await store.current({ id, expectedRevision: revision, signal });
  const source = originalPage(materialDocument(material), page);
  if (expectedSha256 !== undefined && source.sha256 !== expectedSha256)
    fail('KNOWLEDGE_PAGE_HASH_MISMATCH');
  signal?.throwIfAborted();
  await store.assertCurrent(generationSha256);
  return { schemaVersion: 'current-knowledge-page@1', generationSha256, source };
}
