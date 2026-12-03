import {startLocalGui} from '../src/gui-server.mjs';
import {titleForConversationInput} from '../src/conversation.mjs';

// A reproducible public example. All numbers and model responses are synthetic.
// The existing ordinary Run creates the saved answer, tool receipts and chart;
// browsing/editing/exporting subsequently reads the real stored projection.
const question='合成 ETF 汇报导出演练。仅用我提供的虚构数据，不联网，不查持仓。\n柱状图：基金甲 8%、基金乙 3%、基金丙 5%。请保留正文、表格、图表与引用。';
const response=(message,finish_reason='stop')=>Response.json({choices:[{message:{role:'assistant',...message},finish_reason}]});
const call=(name,id,args)=>response({tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]},'tool_calls');

export async function startReportComposerDemo({projectDir,port=0}){
 let syntheticModelSteps=0;
 const fetchImpl=async(_url,init)=>{
  syntheticModelSteps++;
  const request=JSON.parse(init.body);
  const replies=request.messages.filter(message=>message.role==='tool').map(message=>JSON.parse(message.content).value);
  if(!replies.length)return call('read_supplied_chart_data','composer-demo-data',{});
  const reader=replies.find(value=>Array.isArray(value?.datasets)||Array.isArray(value?.receiptIds));
  const data=reader?.datasets?.[0]??reader;
  if(!data)throw Error('COMPOSER_DEMO_SOURCE_MISSING');
  if(!replies.some(value=>value?.schemaVersion==='financial-chart@1'))return call('build_financial_chart','composer-demo-chart',data);
  return response({content:[
   '# 合成 ETF 研究汇报',
   '以下为虚构数据，仅用于汇报编辑与导出验收。收益数字不代表行情或投资建议。',
   '## 比较结论',
   '基金甲在本合成区间为 8%，基金乙为 3%，基金丙为 5%。这些数值只说明本例的展示顺序。',
   '[[CHART:'+data.receiptIds[0]+']]',
   '| 基金 | 合成区间回报 | 资料口径 |\n| --- | ---: | --- |\n| 基金甲 | 8% | 手工录入 |\n| 基金乙 | 3% | 手工录入 |\n| 基金丙 | 5% | 手工录入 |',
   '## 使用限制',
   '本例没有实际日期、交易费用或市场价格。未计算超出已有资料的指标。可以在汇报中取消本段，原回答保持不变。',
   '## 引用',
   '[合成资料说明（示例链接，不在演练中请求外网）](https://example.invalid/synthetic-etf)',
  ].join('\n\n')});
 };
 const gui=await startLocalGui({projectDir,port,liveConfig:{gateway:{
  provider:'opencode-go-owner',endpoint:'https://opencode.ai/inference/go/openai/v1/chat/completions',
  model:'glm-5.3-flash',apiKeyEnv:'ETF_GUI_PROVIDER_KEY',
 },limits:{model:6},connectivity:{web:true}},env:{ETF_GUI_PROVIDER_KEY:'synthetic-demo-not-a-credential'},fetchImpl});
 try{
  const get=path=>fetch(gui.origin+path).then(r=>r.json());
  const post=async(path,input)=>{
   const r=await fetch(gui.origin+path,{method:'POST',headers:{origin:gui.origin,'content-type':'application/json'},body:JSON.stringify(input)});
   const body=await r.json();if(!r.ok)throw Error(body.error??'COMPOSER_DEMO_FAILED');return body;
  };
  const workspace=await get('/api/workspace');
  const conversationId=workspace.conversations.find(row=>row.title===titleForConversationInput(question))?.id??(await post('/api/conversations',{})).id;
  const path='/api/conversations/'+conversationId,messageId='composer-synthetic-report';
  let message=(await get(path)).messages.find(row=>row.id===messageId);
  if(!message)await post(path+'/messages',{messageId,question});
  const deadline=Date.now()+20000;
  do{
   message=(await get(path)).messages.find(row=>row.id===messageId);
   if(message?.status==='completed'&&!message.working)break;
   if(message&&['failed','cancelled','unknown'].includes(message.status))throw Error('COMPOSER_DEMO_RUN_FAILED');
   await new Promise(resolve=>setTimeout(resolve,40));
  }while(Date.now()<deadline);
  if(message?.status!=='completed'||message.working||message.chartViews?.length!==1)throw Error('COMPOSER_DEMO_RUN_NOT_READY');
  return {...gui,conversationId,message,get syntheticModelSteps(){return syntheticModelSteps;},providerCalls:0};
 }catch(error){await gui.close();throw error;}
}
