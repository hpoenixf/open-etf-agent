import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createResearchProject,inspectResearchTask} from '../src/research-project.mjs';
import {createConversation,submitConversationMessage,workConversationMessage,readConversationMessage,loadConversationContext} from '../src/conversation.mjs';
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
  for(let index=0;index<8;index++){
    const messageId=`past-${index}`,text=`Synthetic request ${index}. Keep the exact constraint: unit CNY, no trades.`;
    const answer=`Synthetic answer ${index}.\n`+'Synthetic historic explanation with uncertainty; this is not live financial evidence. '.repeat(70)+`\nLast qualification ${index}.`;
    const admitted=await submitConversationMessage({projectDir,conversationId,messageId,text,sourceManifestSha256:null,authorization,historyCompaction:{}});
    await workConversationMessage({projectDir,conversationId,messageId,apiKey:'synthetic-no-network',fetchImpl:async(_,request)=>{
      sent.push(JSON.parse(request.body));return Response.json({choices:[{message:{role:'assistant',content:answer},finish_reason:'stop'}]});
    }});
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
  t.diagnostic(JSON.stringify({beforeEncodedBytes,afterEncodedBytes,compactedTurns:frame.turns.filter(turn=>turn.summary).length,modelRequests:after.run.rootUsage.model}));
});
