import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createResearchProject,inspectResearchTask} from '../src/research-project.mjs';
import {createConversation,submitConversationMessage,workConversationMessage,readConversationMessage,loadConversationContext,listConversationQuestions,respondConversationQuestion,inspectConversationQuestion} from '../src/conversation.mjs';
import {projectConversationContext,verifyConversationContextProjection} from '../src/conversation-context-compaction.mjs';
import {createChatGateway} from '../src/gateway.mjs';
const exec=promisify(execFile);

test('Conversation → frozen Task references → Runtime → provider encoder → cold read preserves originals and reduces long inputs',async t=>{
  const projectDir=await mkdtemp(join(tmpdir(),'v136-context-e2e-'));
  t.after(()=>rm(projectDir,{recursive:true,force:true}));
  const conversationId='synthetic-long-conversation',current='Continue using CNY. Never execute a trade. Preserve uncertainty.';
  await createResearchProject({directory:projectDir,config:{schemaVersion:'research-project@1',gateway:{mode:'live',provider:'opencode-go-owner',protocol:'chat-completions',
    model:'synthetic-only',endpoint:'https://opencode.ai/inference/go/openai/v1/chat/completions',apiKeyEnv:'SYNTHETIC_CONTEXT_KEY'},
    capabilities:['report'],contextBytes:24000,limits:{model:2,tool:2,maxRounds:2,maxTools:2,timeoutMs:60000}}});
  await createConversation({projectDir,conversationId});
  const authorization={providerApproved:true,dataApproved:true,costApproved:true};
  const sent=[],originals=[];
  const clarificationQuestion='Which constraints? Options: cny-only = use only CNY and never discuss leveraged products; broad = no extra constraint.';
  const constraint='CRITICAL_USER_CONSTRAINT: use only CNY and never discuss leveraged products.';
  let clarification,originalClarifiedSnapshot;
  for(let index=0;index<8;index++){
    const messageId=`past-${index}`,text=`Synthetic request ${index}. Keep the exact constraint: unit CNY, no trades.`;
    const answer=`Synthetic answer ${index}.\n`+'Synthetic historic explanation with uncertainty; this is not live financial evidence. '.repeat(70)+`\nLast qualification ${index}.`;
    const admitted=await submitConversationMessage({projectDir,conversationId,messageId,text,sourceManifestSha256:null,authorization,historyCompaction:{},
      ...(index===0?{enableOwnerClarification:true,researchDepth:'standard'}:{})});
    let requests=0;
    const work={projectDir,conversationId,messageId,apiKey:'synthetic-no-network',fetchImpl:async(_,request)=>{
      sent.push(JSON.parse(request.body));requests++;
      if(index===0&&requests===1)return Response.json({choices:[{message:{role:'assistant',tool_calls:[{type:'function',id:'ask-synthetic-constraints',function:{name:'ask_response',arguments:JSON.stringify({question:clarificationQuestion})}}]},finish_reason:'tool_calls'}]});
      return Response.json({choices:[{message:{role:'assistant',content:answer},finish_reason:'stop'}]});
    }};
    await workConversationMessage(work);
    if(index===0){
      const question=(await listConversationQuestions({projectDir,conversationId,messageId})).items[0];
      assert.equal(question.state,'awaiting-response');
      await respondConversationQuestion({projectDir,conversationId,messageId,questionId:question.questionId,responseId:'synthetic-reply',text:constraint});
      await workConversationMessage(work);
      clarification=await inspectConversationQuestion({projectDir,conversationId,messageId,questionId:question.questionId});
      assert.equal(clarification.state,'adopted');
      originalClarifiedSnapshot=(await inspectResearchTask({projectDir,runId:admitted.runId})).run.snapshot;
      assert.ok(JSON.stringify(originalClarifiedSnapshot).includes(constraint));
      assert.ok(!answer.includes(constraint),'the final answer deliberately does not repeat the user reply');
    }
    if(index===1){const short=sent.at(-1).messages.find(message=>message.role==='assistant'&&message.content.includes('conversation-context-projection@1'));assert.ok(short);assert.ok(JSON.parse(short.content).turns.every(turn=>turn.summary===undefined));assert.equal(JSON.parse(short.content).turns[0].answer,originals[0].answer);}
    const output=await readConversationMessage({projectDir,conversationId,messageId});
    assert.equal(output.output.answer.text,answer);
    originals.push({messageId,runId:admitted.runId,text,answer,sha256:output.output.answer.sha256,
      bytes:await readFile(join(projectDir,'conversations',conversationId,'messages',messageId+'.json'))});
  }
  // The public CLI submits the opt-in with the exact current question; no model runs here.
  const input=join(projectDir,'input.json');
  await writeFile(input,JSON.stringify({messageId:'current',text:current,sourceManifestSha256:null,authorization,historyCompaction:{}}));
  const beforeSubmitCalls=sent.length;
  const {stdout}=await exec(process.execPath,['src/conversation-cli.mjs','submit','--project',projectDir,'--conversation',conversationId,'--input',input],{cwd:resolve('.')});
  const admitted=JSON.parse(stdout);
  assert.equal(sent.length,beforeSubmitCalls);
  const before=await inspectResearchTask({projectDir,runId:admitted.runId});
  assert.equal(before.definition.question,current);
  assert.equal(before.definition.conversationContext.turns.length,8);
  assert.equal(before.run.definition.config.workingInput.conversationHistory.version,'conversation-context-projection@1');
  const context=await loadConversationContext({projectDir,reference:before.definition.conversationContext});
  assert.match(before.definition.conversationContext.turns[0].clarificationsSha256,/^[a-f0-9]{64}$/);
  const expectedReply={questionId:clarification.questionId,callId:clarification.call.id,questionHash:clarification.questionHash,question:clarificationQuestion,
    responseId:clarification.receipt.responseId,responseHash:clarification.receipt.responseHash,text:constraint,adoptionHash:clarification.adoption.checkpointHash};
  assert.deepEqual(context.turns[0].clarifications,[expectedReply]);
  const changedReference=structuredClone(before.definition.conversationContext);changedReference.turns[0].clarificationsSha256='0'.repeat(64);
  await assert.rejects(loadConversationContext({projectDir,reference:changedReference}),/SOURCE_CHANGED/);
  const uncompressed=projectConversationContext({messages:before.run.snapshot.messages,context,maxBytes:1048576});
  const encoder=createChatGateway({...before.definition.config.gateway,apiKey:'synthetic-no-network',authorization,fetchImpl:()=>{throw Error('measurement must not dispatch');}}).inputBudget;
  const beforeEncodedBytes=encoder.measure({messages:uncompressed.messages,tools:[]});
  let actualInput,working;
  await workConversationMessage({projectDir,conversationId,messageId:'current',apiKey:'synthetic-no-network',onCheckpoint:async event=>{
    if(event.phase==='working-input')working=(await inspectResearchTask({projectDir,runId:admitted.runId})).run.snapshot.working;
  },fetchImpl:async(_,request)=>{
    actualInput=JSON.parse(request.body);sent.push(actualInput);
    return Response.json({choices:[{message:{role:'assistant',content:'Synthetic final answer: original history remains available.'},finish_reason:'stop'}]});
  }});
  const after=await inspectResearchTask({projectDir,runId:admitted.runId});
  assert.equal(after.run.status,'completed');
  assert.equal(after.run.rootUsage.model,1,'extractive compaction consumes no auxiliary model call');
  const originalMessages=after.run.snapshot.messages;
  assert.deepEqual(originalMessages,before.run.snapshot.messages,'stored Run transcript was not rewritten');
  const history=actualInput.messages.find(message=>message.role==='assistant'&&message.content.includes('conversation-context-projection@1'));
  assert.ok(history,'actual encoded provider input contains the working projection');
  const frame=JSON.parse(history.content);
  assert.ok(frame.turns.some(turn=>turn.summary));
  assert.ok(frame.turns[0].summary,'the clarification must survive an excerpted old answer');
  assert.deepEqual(frame.turns[0].clarifications,[expectedReply]);
  assert.ok(Buffer.byteLength(JSON.stringify(actualInput.messages))<Buffer.byteLength(JSON.stringify(uncompressed.messages))*0.65);
  for(const [index,turn]of frame.turns.entries()){
    assert.equal(turn.question,originals[index].text);
    assert.equal(turn.answerSha256,originals[index].sha256);
  }
  assert.deepEqual(frame.turns.slice(-2).map(turn=>turn.answer),originals.slice(-2).map(turn=>turn.answer));
  assert.ok(working);
  verifyConversationContextProjection(working.messages,context);
  const afterEncodedBytes=Buffer.byteLength(JSON.stringify(actualInput));
  assert.equal(afterEncodedBytes,encoder.measure({messages:working.messages,tools:[]}));
  assert.ok(afterEncodedBytes<beforeEncodedBytes*0.65);
  const calls=sent.length;
  await workConversationMessage({projectDir,conversationId,messageId:'current',apiKey:'synthetic-no-network',fetchImpl:()=>{throw Error('must not dispatch a completed Run');}});
  assert.equal(sent.length,calls);
  const cold=await exec(process.execPath,['src/conversation-cli.mjs','read','--project',projectDir,'--conversation',conversationId,'--message','past-0'],{cwd:resolve('.')});
  assert.equal(JSON.parse(cold.stdout).output.answer.sha256,originals[0].sha256);
  for(const original of originals)assert.deepEqual(await readFile(join(projectDir,'conversations',conversationId,'messages',original.messageId+'.json')),original.bytes);
  assert.deepEqual((await inspectResearchTask({projectDir,runId:originals[0].runId})).run.snapshot,originalClarifiedSnapshot);
  t.diagnostic(JSON.stringify({beforeEncodedBytes,afterEncodedBytes,compactedTurns:frame.turns.filter(turn=>turn.summary).length,modelRequests:after.run.rootUsage.model}));
});
