import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {run} from '../src/runtime.mjs';
import {createConversationContext,projectConversationContext,verifyConversationContextProjection,normalizeConversationCompactionPolicy,conversationContextTurnReference,readCompletedConversationTurns,MAX_COMPACTABLE_HISTORY_TURNS} from '../src/conversation-context-compaction.mjs';
import {syntheticHistory} from './fixtures/conversation-context.mjs';
const frameOf = messages => JSON.parse(messages.find(message => message.conversationContext)?.content);
const sha = text => createHash('sha256').update(text).digest('hex');

test('adopted clarification text, original option labels and receipt identity survive answer compaction and are hash bound',()=>{
  const fixture=syntheticHistory(),question='Choose constraints: cny-only = use only CNY and never discuss leveraged products; broad = no extra constraint.';
  const reply={questionId:'question-synthetic',callId:'ask-synthetic',question,questionHash:sha(question),
    responseId:'response-synthetic',text:'cny-only',responseHash:sha('cny-only'),adoptionHash:sha('synthetic-adoption')};
  fixture.turns[0].clarifications=[reply];
  fixture.reference.turns[0]=conversationContextTurnReference(fixture.turns[0]);
  const context=createConversationContext(fixture),result=projectConversationContext({messages:fixture.messages,context,maxBytes:24000});
  assert.ok(frameOf(result.messages).turns[0].summary);
  assert.deepEqual(frameOf(result.messages).turns[0].clarifications,[reply]);
  verifyConversationContextProjection(result.messages,context);
  const changed=structuredClone(fixture);
  changed.turns[0].clarifications[0].text='broad';changed.turns[0].clarifications[0].responseHash=sha('broad');
  assert.throws(()=>createConversationContext(changed),/SOURCE_CHANGED/);
  const rebound=structuredClone(fixture);rebound.turns[0].clarifications[0].responseId='another-response';
  assert.throws(()=>createConversationContext(rebound),/SOURCE_CHANGED/);
  const forged=structuredClone(result.messages),message=forged.find(value=>value.conversationContext),frame=JSON.parse(message.content);
  frame.turns[0].clarifications[0].question='Invented replacement option labels';message.content=JSON.stringify(frame);
  assert.throws(()=>verifyConversationContextProjection(forged,context),/PROJECTION_CHANGED/);
});

test('the turn cap rejects a 129th eligible turn but respects a scope or unsettled boundary before older history',async()=>{
  const candidates=Array.from({length:MAX_COMPACTABLE_HISTORY_TURNS+2},(_,index)=>({index}));
  const exactly=await readCompletedConversationTurns(candidates.slice(0,MAX_COMPACTABLE_HISTORY_TURNS),async row=>row);
  assert.equal(exactly.length,MAX_COMPACTABLE_HISTORY_TURNS);assert.equal(exactly[0].index,127);
  let inspected=0;
  await assert.rejects(readCompletedConversationTurns(candidates,async row=>{inspected++;return row;}),/CONVERSATION_CONTEXT_HISTORY_LIMIT/);
  assert.equal(inspected,129,'the boundary decision must inspect one more eligible source');
  for(const boundary of [7,128]){
    let reads=0;
    const selected=await readCompletedConversationTurns(candidates,async row=>{reads++;return row.index===boundary?null:row;});
    assert.equal(selected.length,boundary);assert.equal(reads,boundary+1);
  }
});

test('long history shrinks only ended answers; constraints, citations, source identities and pending protocol remain exact',()=>{
  const fixture = syntheticHistory(),context=createConversationContext(fixture);
  const pending = {role:'assistant',calls:[{id:'pending-call',name:'read_result',arguments:{resultRef:'synthetic-only'}}]};
  const messages = [...fixture.messages,{role:'system',content:'Current policy: no trade.'},pending];
  const original = structuredClone({context,messages});
  const before = projectConversationContext({messages,context,maxBytes:1048576});
  const after = projectConversationContext({messages,context,maxBytes:24000});
  assert.equal(before.observation.status,'under-threshold');
  assert.equal(after.observation.status,'applied');
  assert.ok(after.observation.afterRawBytes < before.observation.beforeRawBytes*0.6);
  assert.equal(after.observation.fits,true);
  assert.deepEqual(after.messages[0],messages[0]);
  assert.deepEqual(after.messages[1],messages[1]);
  assert.deepEqual(after.messages.at(-1),pending);
  const frame=frameOf(after.messages);
  for(const [index,turn]of frame.turns.entries()){
    assert.equal(turn.question,context.turns[index].question);
    assert.deepEqual(turn.citationIds,context.turns[index].citationIds);
    assert.deepEqual(turn.sourceIds,context.turns[index].sourceIds);
    assert.equal(turn.answerSha256,context.turns[index].answerSha256);
    if(turn.summary)for(const span of turn.summary.spans)assert.equal(span.text,context.turns[index].answer.slice(span.start,span.end));
  }
  assert.deepEqual(frame.turns.slice(-2),context.turns.slice(-2));
  verifyConversationContextProjection(after.messages,context);
  assert.deepEqual({context,messages},original);
});

test('short conversation and unknown capacity never trigger compaction',()=>{
  const fixture=syntheticHistory({count:3,answerRepeat:1}),context=createConversationContext(fixture);
  for(const capacity of [{maxBytes:32000},{}]){
    const result=projectConversationContext({messages:fixture.messages,context,...capacity});
    assert.equal(result.observation.compactedTurns,0);
    assert.deepEqual(frameOf(result.messages).turns,context.turns);
  }
});

test('the actual request encoder including tool schema can cause pressure even with a large raw budget',()=>{
  const fixture=syntheticHistory(),context=createConversationContext(fixture),tools=[{name:'synthetic',description:'schema '.repeat(600)}];
  const inputBudget={maxBytes:29000,measure:input=>Buffer.byteLength(JSON.stringify({provider:'synthetic',...input}))};
  const result=projectConversationContext({messages:fixture.messages,tools,context,maxBytes:1048576,inputBudget});
  assert.equal(result.observation.status,'applied');
  assert.ok(result.observation.beforeEncodedBytes>inputBudget.maxBytes);
  assert.equal(result.observation.afterEncodedBytes,inputBudget.measure({messages:result.messages,tools}));
  assert.ok(result.observation.afterEncodedBytes<=inputBudget.maxBytes);
  const noPressure=projectConversationContext({messages:fixture.messages,tools,context,maxBytes:1048576,inputBudget:{...inputBudget,maxBytes:1048576}});
  assert.equal(noPressure.observation.compactedTurns,0);
});

test('oversized mandatory user constraints are retained and reported; no silent fitting by deleting them',()=>{
  const fixture=syntheticHistory({count:4});
  fixture.turns[0].question='MUST RETAIN 用户约束 '.repeat(2000);
  const context=createConversationContext(fixture),messages=fixture.messages;
  const result=projectConversationContext({messages,context,maxBytes:8000});
  assert.equal(result.observation.fits,false);
  assert.equal(frameOf(result.messages).turns[0].question,fixture.turns[0].question);
  assert.deepEqual(result.messages[0],messages[0]);
});

test('an oversized recent completed answer can be excerpted at the hard limit without removing its user request',()=>{
  const fixture=syntheticHistory({count:2,answerRepeat:300}),context=createConversationContext(fixture);
  const result=projectConversationContext({messages:fixture.messages,context,maxBytes:12000});
  assert.equal(result.observation.status,'applied');assert.equal(result.observation.fits,true);
  assert.equal(result.observation.recentFallbackTurns,2);
  assert.deepEqual(frameOf(result.messages).turns.map(turn=>turn.question),fixture.turns.map(turn=>turn.question));
  verifyConversationContextProjection(result.messages,context);
});

test('source changes and forged cold summaries cannot change the original history identity',()=>{
  const fixture=syntheticHistory(),context=createConversationContext(fixture);
  const changed=structuredClone(fixture);changed.turns[0].answer+=' forged';
  assert.throws(()=>createConversationContext(changed),/TURN_INVALID/);
  const result=projectConversationContext({messages:fixture.messages,context,maxBytes:24000});
  const forged=structuredClone(result.messages),message=forged.find(value=>value.conversationContext),frame=JSON.parse(message.content);
  frame.turns[0].summary.spans[0].text='invented financial claim';message.content=JSON.stringify(frame);
  assert.throws(()=>verifyConversationContextProjection(forged,context),/PROJECTION_CHANGED/);
  const removed=structuredClone(result.messages);removed.splice(removed.findIndex(value=>value.conversationContext),1);
  assert.throws(()=>verifyConversationContextProjection(removed,context),/PROJECTION_CHANGED/);
});

test('policy and encoder failures fail explicitly; no negative or fabricated capacity',()=>{
  for(const value of [{triggerRatio:0.2},{targetRatio:0.9},{retainRecentTurns:0},{excerptBytes:1},{unknown:true}])assert.throws(()=>normalizeConversationCompactionPolicy(value));
  const fixture=syntheticHistory(),context=createConversationContext(fixture);
  assert.throws(()=>projectConversationContext({messages:fixture.messages,context,inputBudget:{maxBytes:20000,measure:()=>NaN}}),/MEASUREMENT/);
});

test('PDF and WEB citation identifiers retain exact full suffixes and per-turn scope',()=>{
  const fixture=syntheticHistory();
  const pdf=`[[PDF:web-pdf-page:sha256:${'a'.repeat(64)}]]`,web=`[[WEB:${'b'.repeat(64)}:7]]`;
  fixture.turns[0].answer+=` ${pdf} ${web}`;
  fixture.turns[0].answerSha256=createHash('sha256').update(fixture.turns[0].answer).digest('hex');
  fixture.reference.turns[0].answerSha256=fixture.turns[0].answerSha256;
  const context=createConversationContext(fixture),result=projectConversationContext({messages:fixture.messages,context,maxBytes:24000});
  assert.ok(frameOf(result.messages).turns[0].citationIds.includes(pdf));
  assert.ok(frameOf(result.messages).turns[0].citationIds.includes(web));
});

test('Runtime sends the projected long history and the exact newly settled tool pair together',async t=>{
  const root=await mkdtemp(join(tmpdir(),'v136-runtime-input-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const fixture=syntheticHistory(),context=createConversationContext(fixture),inputs=[];
  const call={id:'live-read',name:'synthetic_read',arguments:{}};
  const result=await run({question:fixture.messages[0].content,outputRoot:root,contextBytes:24000,
    workingInput:{conversationHistory:context},limits:{maxRounds:2,maxTools:1},
    extensions:[{name:'synthetic_read',description:'Synthetic read-only fixture.',parameters:{type:'object',properties:{},additionalProperties:false},validate(){},execute:async()=>({sourceId:'current-synthetic-source',value:42})}],
    gateway:{next:async({messages})=>{inputs.push(structuredClone(messages));return inputs.length===1?{kind:'calls',calls:[call]}:{kind:'final',text:'Synthetic completed answer.'};}}});
  assert.equal(result.status,'completed');assert.equal(inputs.length,2);
  for(const messages of inputs){assert.ok(frameOf(messages).turns.some(turn=>turn.summary));verifyConversationContextProjection(messages,context);assert.equal(messages[0].content,fixture.messages[0].content);}
  assert.deepEqual(inputs[1].at(-2).calls,[call]);
  assert.equal(inputs[1].at(-1).callId,call.id);assert.equal(inputs[1].at(-1).result.status,'succeeded');
  assert.deepEqual(inputs[1].at(-1).result.value,{sourceId:'current-synthetic-source',value:42});
  assert.deepEqual(frameOf(inputs[1]).turns.map(turn=>turn.citationIds),context.turns.map(turn=>turn.citationIds));
});
