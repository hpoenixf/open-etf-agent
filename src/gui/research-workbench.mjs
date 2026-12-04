const $=id=>document.getElementById(id),form=$('filters'),status=$('status'),results=$('results'),more=$('more');
let cursor=null,selection={},busy=false,request=0;
const labels={completed:'已完成',active:'进行中',failed:'失败',cancelled:'已取消',scheduled:'待执行',unavailable:'不可读'};
function node(tag,text,className){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(className)n.className=className;return n;}
function tell(text,error=false){status.textContent=text;status.dataset.error=String(error);}
async function api(path,input){const response=await fetch(path,input===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)});const value=await response.json();if(!response.ok)throw Error(value.error??'读取失败');return value;}
function errorText(e){return ({WORKBENCH_REVISION_CONFLICT:'此条研究已在其他窗口更新，请重新查找后操作。',WORKBENCH_CURSOR_EXPIRED:'本次分页已过期，请重新查找。',WORKBENCH_DATE_INVALID:'请检查开始和结束日期。'})[e.message]??e.message;}
async function organize(row,patch){
  try{await api('/api/research-results/'+encodeURIComponent(row.runId),{expectedRevision:row.revision,patch});await load(true);}
  catch(e){tell(errorText(e),true);}
}
async function read(row){
  try{
    const value=await api('/api/research-results/'+encodeURIComponent(row.runId));
    $('reader-title').textContent=value.title;$('reader-body').textContent=value.text||'此研究暂时没有可读回答。';
    $('reader-info').textContent=(labels[value.status]??value.status)+' · '+new Date(value.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' · 原始内容 '+(value.reportSha256?.slice(0,12)??'未生成');
    $('reader-sources').replaceChildren();
    if(value.sources.length)$('reader-sources').append(node('h3','引用原文'));
    for(const source of value.sources){const el=node('article');el.append(node('strong',source.sourceId+(source.page?' · 第 '+source.page+' 页':'')),node('pre',source.text));$('reader-sources').append(el);}
    const link=$('reader-conversation');link.hidden=!value.conversationId;
    if(value.conversationId)link.href='/#'+value.conversationId+'~'+value.messageId;
    $('reader').showModal();
  }catch(e){tell(errorText(e),true);}
}
function card(row){
  const el=node('article',undefined,'result'+(row.pinned?' pinned':''));el.dataset.runId=row.runId;
  el.append(node('h2',(row.pinned?'置顶 · ':'')+row.title),node('p',(labels[row.status]??row.status)+(row.createdAt?' · '+new Date(row.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'')+(row.archived?' · 已归档':''),'meta'));
  const tags=node('div',undefined,'tags');for(const tag of row.tags)tags.append(node('span',tag,'tag'));el.append(tags,node('p',row.readError?'结果暂时不可读，请回到原始会话检查。':row.excerpt||'等待保存研究结果','excerpt'));
  const actions=node('div',undefined,'actions');
  for(const [text,fn] of [['查看回答',()=>read(row)],[row.pinned?'取消置顶':'置顶',()=>organize(row,{pinned:!row.pinned})],[row.archived?'恢复到列表':'归档',()=>organize(row,{archived:!row.archived})]]){const b=node('button',text,'secondary');b.type='button';b.onclick=fn;actions.append(b);}
  const input=node('input');input.className='tag-input';input.value=row.tags.join('，');input.setAttribute('aria-label','标签：'+row.title);input.placeholder='多个标签用逗号分隔';input.maxLength=500;
  const save=node('button','保存标签','secondary');save.onclick=()=>organize(row,{tags:input.value.split(/[,，]/).map(t=>t.trim()).filter(Boolean)});actions.append(input,save);el.append(actions);return el;
}
async function load(reset=false){
  if(busy&&!reset)return;
  const generation=++request;busy=true;more.disabled=true;
  if(reset){cursor=null;selection=Object.fromEntries([...new FormData(form)].filter(([,v])=>v!==''));results.replaceChildren();}
  const q=new URLSearchParams(selection);if(cursor)q.set('cursor',cursor);tell('正在读取已保存的研究…');
  try{
    const page=await api('/api/research-results?'+q);
    if(generation!==request)return;
    for(const row of page.items)results.append(card(row));cursor=page.nextCursor;more.hidden=!cursor;
    tell(page.total?'已显示 '+results.children.length+' / '+page.total+' 条研究':'没有符合条件的研究。可以调整筛选，或返回研究页创建一条。');
  }catch(e){if(generation===request)tell(errorText(e),true);}
  finally{if(generation===request){busy=false;more.disabled=false;}}
}
form.addEventListener('submit',e=>{e.preventDefault();void load(true);});
$('reset').onclick=()=>{form.reset();void load(true);};more.onclick=()=>load();$('close-reader').onclick=()=>$('reader').close();
void load(true);
