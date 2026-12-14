import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openOnceScheduleActions} from '../src/actions/schedule-confirmation.mts';
import {createResearchProject} from '../src/research-project/project.mts';
import {importProjectSources} from '../src/research-project/sources.mts';
import {cancelScheduledTask, listScheduledTasks} from '../src/schedule/tasks.mts';

// Pass an isolated checkout containing the three reviewed public owner modules.
// All other dependencies may come from the candidate being assessed.
if (process.argv.length !== 3) throw new Error('Pass the isolated scheduling-owner checkout');
const source = resolve(process.argv[2], 'src');
const modules = [
  ['schedule-draft.mjs', 'd10ef14e3272c973a7afae8bbc584605f0c1afc9'],
  ['schedule-draft-confirm.mjs', 'b1dd30789d65960208f018e3618728093448214f'],
  ['schedule-once-native.mjs', '59bc2aa920a37f86b8c506146aec272fbbf66d1c']
];
for (const [name, hash] of modules) {
  const bytes = await readFile(join(source, name));
  const actual = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  assert.equal(actual, hash, 'reviewed owner blob ' + name);
}
const [{previewScheduleDraft}, {createOnceScheduleConfirmer}, {createNativeOnceSchedulePort}] =
  await Promise.all(modules.map(([name]) => import(pathToFileURL(join(source, name)).href)));

const directory = await realpath(await mkdtemp(join(tmpdir(), 'action-schedule-composition-')));
try {
  const projectDir = join(directory, 'project');
  const project = await createResearchProject({directory: projectDir, config: {
    schemaVersion: 'research-project@1', capabilities: ['report', 'schedule'],
    gateway: {mode: 'live', provider: 'synthetic', protocol: 'chat-completions', model: 'synthetic',
      endpoint: 'https://synthetic.invalid/v1/chat/completions', apiKeyEnv: 'SCHEDULE_LIVE_TEST_KEY'}
  }});
  const sourceFile = join(directory, 'synthetic.md');
  await writeFile(sourceFile, 'Synthetic comparison fixture.');
  const {manifestSha256} = await importProjectSources({projectDir, files: [sourceFile]});
  const session = {role: 'owner', workspaceId: 'synthetic-owner'};
  let nativeDispatches = 0;
  const conversationId = 'synthetic-conversation';
  const intent = {question: 'Read the synthetic comparison.', timing: {kind: 'relative', unit: 'hour', amount: 1}};
  const approved = {providerApproved: true, dataApproved: true, costApproved: true};
  const storedDrafts = new Map();
  const open = ({
    actionSession = session, maxLatenessMs = 10000,
    authorization = approved, expectedConfigSha256 = project.configSha256
  } = {}) => {
    const native = createNativeOnceSchedulePort({resolveProject: async request => {
      const {workspaceId, conversationId: requestedConversation, ...binding} = request;
      assert.deepEqual({workspaceId, conversationId: requestedConversation}, {workspaceId: session.workspaceId, conversationId});
      const draft = storedDrafts.get(binding.draftId);
      assert.ok(draft);
      assert.equal(binding.question, draft.card.preview.question);
      assert.equal(binding.schedule.scheduledInstant, draft.card.preview.scheduledAt);
      assert.equal(binding.schedule.definitionRevision, draft.card.definitionRevision);
      assert.equal(binding.schedule.maxLatenessMs, draft.card.maxLatenessMs);
      return {projectDir, sourceManifestSha256: manifestSha256, authorization, expectedConfigSha256};
    }});
    return openOnceScheduleActions({directory, session: actionSession, conversationId, timeZone: 'Asia/Shanghai',
      maxLatenessMs, previewScheduleDraft, createOnceScheduleConfirmer,
      confirmOnce: value => { nativeDispatches++; return native(value); }});
  };
  const propose = async id => {
    const draft = await open().propose({id, intent});
    storedDrafts.set(id, draft);
    return draft;
  };
  const confirmation = draft => ({id: draft.id, revision: draft.revision, choice: 'confirm'});
  assert.throws(() => open({actionSession: {...session, role: 'guest'}}), {code: 'SCHEDULE_CONFIRM_NOT_FOUND'});
  await assert.rejects(open().propose({id: 'daily', intent: {...intent, timing: {kind: 'daily', localTime: '08:00'}}}),
    {code: 'SCHEDULE_CONFIRM_UNSUPPORTED_DRAFT'});
  const d = await propose('once');
  assert.equal(d.card.preview.kind, 'once');
  assert.equal(d.card.preview.emailEnabled, false);
  const cancelled = await propose('cancelled');
  await open().decide({id: cancelled.id, revision: cancelled.revision, choice: 'cancel'});
  assert.equal(nativeDispatches, 0);
  assert.equal((await listScheduledTasks({projectDir})).items.length, 0);
  const refusals = [
    ['needs-approval', {authorization: null}, 'PROJECT_LIVE_APPROVAL_REQUIRED'],
    ['stale-config', {expectedConfigSha256: '0'.repeat(64)}, 'PROJECT_CONFIG_CONFLICT']
  ];
  for (const [id, options, code] of refusals) {
    const decision = confirmation(await propose(id));
    const rejected = await open(options).decide(decision);
    assert.equal(rejected.state, 'failed');
    assert.equal(rejected.code, code);
    assert.deepEqual(await open().inspect(id), rejected);
    assert.deepEqual(await open().decide(decision), rejected);
  }
  assert.equal(nativeDispatches, 2);
  assert.equal((await listScheduledTasks({projectDir})).items.length, 0);
  const decision = confirmation(d);
  await Promise.all(Array.from({length: 6}, () => open({maxLatenessMs: 20000}).decide(decision)));
  const result = await open().inspect(d.id);
  assert.equal(result.state, 'executed');
  assert.equal(result.result.state, 'confirmed');
  assert.equal(result.result.scheduledAt, d.card.preview.scheduledAt);
  assert.deepEqual(await open().decide(decision), result);
  const {items} = await listScheduledTasks({projectDir});
  assert.equal(items.length, 1);
  assert.equal(items[0].definition.runId, result.result.runId);
  assert.equal(items[0].definition.schedule.maxLatenessMs, 10000);
  assert.equal(items[0].schedule.state, 'confirmed');
  assert.equal(nativeDispatches, 3);
  const cancelledOccurrence = await cancelScheduledTask({projectDir, runId: result.result.runId});
  assert.equal(cancelledOccurrence.schedule.state, 'cancelled');
  assert.equal(cancelledOccurrence.run, null);
  console.log(JSON.stringify({ownerCommit: '952ff5e7ed091c66983d6c633f6732d56e629f1a',
    checkedBlobs: modules.length, contenders: 6, nativeDispatches, storedOnceOccurrences: items.length,
    refusalCodes: refusals.map(([, , code]) => code), finalOccurrenceState: cancelledOccurrence.schedule.state,
    runMaterialized: cancelledOccurrence.run !== null}));
} finally {
  await rm(directory, {recursive: true, force: true});
}
