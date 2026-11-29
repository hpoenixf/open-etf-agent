import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createResearchProject, inspectResearchProject, inspectResearchTask } from '../src/research-project.mjs';
import { createConversation, listConversationQuestions, readConversationMessage,
  respondConversationQuestion, submitConversationMessage, workConversationMessage } from '../src/conversation.mjs';

const config = {
  schemaVersion: 'research-project@1',
  gateway: {mode: 'live', provider: 'opencode-go-owner', protocol: 'chat-completions',
    model: 'synthetic-owner', endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'},
  capabilities: ['report'],
  ownerConnectivity: {web: true},
};
const authorization = {providerApproved: true, dataApproved: true, costApproved: true};

for (const chartSkill of [undefined, 'financial-chart-agent@1']) {
test(`owner research (${chartSkill ?? 'charts off'}) freezes its clarification and adopts one reply`, async t => {
  await mkdir('test-output', {recursive: true});
  const projectDir = await mkdtemp(resolve('test-output/owner-clarification-'));
  t.after(() => rm(projectDir, {recursive: true, force: true}));
  await createResearchProject({directory: projectDir, config});
  const f = {projectDir, conversationId: 'research'};
  await createConversation(f);
  const request = {...f, messageId: 'fund', sourceManifestSha256: null, researchDepth: 'standard',
    text: 'Compare my chosen fund with its closest alternative.', chartSkill, authorization, enableOwnerClarification: true};
  const admitted = await submitConversationMessage(request);
  assert.equal((await inspectResearchTask({projectDir, runId: admitted.runId})).definition.ownerClarification,
    'owner-clarification@1');
  assert.deepEqual((await inspectResearchProject({projectDir})).config.capabilities, ['report']);
  assert.equal((await submitConversationMessage(request)).runId, admitted.runId);
  await assert.rejects(submitConversationMessage({...request, enableOwnerClarification: undefined}),
    /CONVERSATION_ID_CONFLICT/);
  await assert.rejects(submitConversationMessage({...request, messageId: 'direct', researchDepth: undefined}),
    /CONVERSATION_CLARIFICATION_UNAVAILABLE/);
  let calls = 0;
  const fetchImpl = async (_url, options) => {
    calls++;
    const body = JSON.parse(options.body);
    const reply = body.messages.find(message => message.role === 'tool');
    if (!reply) {
      assert.ok(body.tools.some(tool => tool.function.name === 'ask_response'));
      return Response.json({choices: [{message: {role: 'assistant', tool_calls: [{
        type: 'function', id: 'ask', function: {name: 'ask_response', arguments: '{"question":"Which fund?"}'},
      }]}, finish_reason: 'tool_calls'}]});
    }
    assert.match(reply.content, /Synthetic Alpha ETF/);
    return Response.json({choices: [{message: {role: 'assistant',
      content: 'I received the fund choice: Synthetic Alpha ETF.'}, finish_reason: 'stop'}]});
  };
  const work = { ...f, messageId: 'fund', apiKey: 'fixture-local-key', fetchImpl };
  await workConversationMessage(work);
  const questions = (await listConversationQuestions({...f, messageId: 'fund'})).items;
  assert.deepEqual(questions.map(q => [q.runId, q.question, q.state]),
    [[admitted.runId, 'Which fund?', 'awaiting-response']]);
  await workConversationMessage(work);
  assert.equal(calls, 1, 'polling and reopening while waiting must not call the provider');
  const response = {...f, messageId: 'fund', questionId: questions[0].questionId,
    responseId: 'stable-reply', text: 'Synthetic Alpha ETF'};
  const firstReceipt = await respondConversationQuestion(response);
  assert.deepEqual(await respondConversationQuestion(response), firstReceipt);
  await assert.rejects(respondConversationQuestion({...response, text: 'Synthetic Beta ETF'}),
    /CONVERSATION_ID_CONFLICT/);
  await workConversationMessage(work);
  assert.equal(calls, 2);
  assert.equal((await inspectResearchTask({projectDir, runId: admitted.runId})).run.status, 'completed');
  assert.match((await readConversationMessage({...f, messageId: 'fund'})).output.answer.text,
    /Synthetic Alpha ETF/);
});

}
