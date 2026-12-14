import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createResearchProject } from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { listScheduledTasks } from '../src/schedule/tasks.mts';
import { previewScheduleDraft } from '../src/schedule/draft.mts';
import { createOnceScheduleConfirmer } from '../src/schedule/draft-confirm.mts';
import { createNativeOnceSchedulePort } from '../src/schedule/once-native.mts';

test('confirmed owner draft cold reads through native store, retry stays one occurrence', async () => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/once-draft-native-'));
  try {
    await createResearchProject({
      directory: projectDir,
      config: {
        schemaVersion: 'research-project@1',
        gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'synthetic' },
        capabilities: ['report', 'schedule']
      }
    });
    const sourceFile = join(projectDir, 'fixture.md');
    await writeFile(sourceFile, 'SYNTHETIC fixture content.');
    const source = await importProjectSources({ projectDir, files: [sourceFile] });
    const scope = { workspaceId: 'fixture-owner', conversationId: 'conv-1', draftId: 'draft-1' };
    const revision = 1,
      input = {
        session: { role: 'owner', workspaceId: scope.workspaceId },
        confirmation: {
          confirm: true,
          conversationId: scope.conversationId,
          draftId: scope.draftId,
          revision
        }
      };
    const timing = { kind: 'relative', amount: 30, unit: 'minute' };
    const draft = {
      ...scope,
      revision,
      ...previewScheduleDraft(
        { question: 'Read the fixture and save a cited report.', timing },
        { nowMs: Date.now(), timeZone: 'Asia/Shanghai' }
      )
    };
    const open = (stored) =>
      createOnceScheduleConfirmer({
        maxLatenessMs: 10_000,
        readDraft: async (key) => {
          assert.deepEqual(key, scope);
          return stored;
        },
        confirmOnce: createNativeOnceSchedulePort({
          resolveProject: async (key) => {
            assert.deepEqual(
              {
                workspaceId: key.workspaceId,
                conversationId: key.conversationId,
                draftId: key.draftId
              },
              scope
            );
            assert.equal(key.schedule.definitionRevision, revision);
            return { projectDir, sourceManifestSha256: source.manifestSha256 };
          }
        })
      });
    const first = await open(draft)(input);
    assert.equal(first.state, 'confirmed');
    assert.deepEqual(await open(draft)(input), first);
    await assert.rejects(open({ ...draft, question: 'A changed question' })(input), {
      code: 'PROJECT_TASK_ALREADY_DEFINED'
    });
    const { items } = await listScheduledTasks({ projectDir });
    assert.equal(items.length, 1);
    assert.equal(items[0].definition.runId, first.runId);
    assert.equal(items[0].definition.schedule.scheduledInstant, draft.scheduledAt);
    assert.equal(items[0].schedule.state, 'confirmed');
  } finally {
    await rm(projectDir, { recursive: true, force: true });
  }
});
