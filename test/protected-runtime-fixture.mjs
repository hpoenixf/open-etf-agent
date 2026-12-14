import { readFile } from 'node:fs/promises';
import { sha256, DOCUMENT_REVOCATION_PROFILE as profile } from '../src/artifacts/source.mts';
export const question =
  'Read the first page of Atlas A, reread that exact ResultRef, save a short cited report, then finish.';
export const bindings = {
  gateway: {
    mode: 'fixture',
    provider: 'local',
    protocol: 'fixture@1',
    model: 'synthetic',
    version: '1'
  },
  plugins: [],
  adapters: [
    { id: 'document-revocation', version: profile },
    { id: 'publication', version: 'publication@1' }
  ]
};
export async function initialize(store) {
  const docs = JSON.parse(
    await readFile(new URL('../fixtures/documents.json', import.meta.url))
  ).documents;
  return (store.initializeDocumentLibraryAsync ?? store.initializeDocumentLibrary).call(
    store,
    docs.map((d) => ({
      schemaVersion: 'protected-document@1',
      documentId: d.id,
      name: d.name,
      version: d.version,
      mediaType: 'text/plain; charset=utf-8',
      pages: d.pages.map((text, i) => ({ page: i + 1, sha256: sha256(text) }))
    }))
  );
}
export function gateway({ before, failFinal = false } = {}) {
  let calls = 0;
  return {
    mode: 'fixture',
    get calls() {
      return calls;
    },
    async next(request) {
      calls++;
      await before?.(calls, request);
      const value = request.messages.find((m) => m.role === 'tool' && m.result?.value?.sourceId)
        ?.result.value;
      if (calls === 1)
        return {
          kind: 'calls',
          calls: [
            { id: 'read-a', name: 'read_page', arguments: { documentId: 'atlas-a', page: 1 } }
          ]
        };
      if (calls === 2)
        return {
          kind: 'calls',
          calls: [
            { id: 'reread-a', name: 'read_result', arguments: { resultRef: value.resultRef } }
          ]
        };
      if (calls === 3)
        return {
          kind: 'calls',
          calls: [
            {
              id: 'save-a',
              name: 'save_report',
              arguments: {
                text: 'Synthetic page-grounded report [1].',
                sourceIds: [value.sourceId]
              }
            }
          ]
        };
      if (failFinal)
        throw Object.assign(new Error('synthetic final failure'), {
          code: 'SYNTHETIC_MODEL_FAILURE'
        });
      return { kind: 'final', text: 'Report saved.' };
    }
  };
}
export function options(store, outputRoot, model, extra = {}) {
  return {
    question,
    gateway: model,
    outputRoot,
    documentProtection: true,
    publication: true,
    requireReport: true,
    limits: { maxRounds: 6, maxTools: 6, timeoutMs: 10000 },
    durable: { store, bindings, grantId: 'protected-local-fixture' },
    ...extra
  };
}
