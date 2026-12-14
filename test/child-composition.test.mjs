import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { openSession } from '../src/session/owner.mts';
import { run } from '../src/composition/runtime.mts';
import {
  createSpecialistChildBinding,
  sourceCheckBinding,
  readSpecialistHandoff
} from '../src/child/specialist.mts';
test('versioned Child binding composes custom catalog while retaining original root, scope and handoff', async () => {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/child-composition-'));
  let store;
  try {
    store = await openSession({ directory: dir, leaseMs: 5000 });
    let token,
      mainCalls = 0,
      childCalls = 0;
    const documentCatalog = {
        schemaVersion: 'document-catalog@1',
        id: 'child-custom-library',
        documents: [
          {
            id: 'custom-child-doc',
            name: 'Synthetic child document',
            version: '2026',
            pages: ['Synthetic source A.', 'Synthetic source B.', 'Synthetic original third page.']
          }
        ]
      },
      question = 'Check synthetic third page',
      documents = ['custom-child-doc'];
    const selected = { question, documents, documentCatalog };
    const binding = createSpecialistChildBinding({
      store,
      parentClaim: () => token,
      outputRoot: join(dir, 'runs'),
      ...selected,
      gatewayFactory: () => ({
        mode: 'fixture',
        async next() {
          childCalls++;
          return childCalls === 1
            ? {
                kind: 'calls',
                calls: [
                  {
                    id: 'child-read',
                    name: 'read_page',
                    arguments: { documentId: documents[0], page: 3 }
                  }
                ],
                usage: null
              }
            : { kind: 'final', text: 'Derived synthetic source check.', usage: null };
        }
      })
    });
    const result = await run({
      ...selected,
      allowedDocuments: documents,
      allowedTools: ['read_page', 'source_check'],
      requireReport: false,
      extensions: [binding],
      outputRoot: join(dir, 'runs'),
      gateway: {
        mode: 'fixture',
        async next({ messages }) {
          mainCalls++;
          if (mainCalls === 1)
            return {
              kind: 'calls',
              calls: [
                {
                  id: 'delegate',
                  name: 'source_check',
                  arguments: { question: 'Check the original third page.' }
                }
              ],
              usage: null
            };
          assert.match(messages.at(-1).result.value.sources[0].text, /third page/);
          return { kind: 'final', text: 'Original source consumed.', usage: null };
        }
      },
      durable: {
        store,
        grantId: 'synthetic-catalog-child',
        onClaim: (t) => (token = t),
        bindings: {
          gateway: {
            mode: 'fixture',
            provider: 'synthetic',
            protocol: 'fixture@1',
            model: 'child-composition',
            version: '1'
          },
          plugins: [],
          adapters: [sourceCheckBinding(selected)]
        },
        rootLimits: { model: 8, tool: 4 }
      }
    });
    assert.equal(result.status, 'completed');
    assert.deepEqual(result.rootUsage, { model: 4, tool: 2 });
    assert.equal(childCalls, 2);
    const read = await readSpecialistHandoff({ store, parentRunId: result.runId, ...selected });
    assert.match(read.sources[0].text, /third page/);
    assert.equal(read.child.method.version, '2');
    const changed = structuredClone(documentCatalog);
    changed.documents[0].pages[2] = 'replacement';
    await assert.rejects(
      readSpecialistHandoff({
        store,
        parentRunId: result.runId,
        ...selected,
        documentCatalog: changed
      }),
      /SPECIALIST_BINDING_MISMATCH/
    );
  } finally {
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
