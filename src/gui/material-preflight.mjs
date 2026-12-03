const $=id=>document.getElementById(id);
const api='/api/material-preflights';
let state=null,busy=false,preview=null,repairTarget=null;
const statusNames={ready:'可读',failed:'读取失败',unknown:'结果未知',processing:'读取中'};
const messages={PREFLIGHT_CONFLICT:'清单已有更新，请刷新后继续。',PREFLIGHT_BUSY:'这一份清单正在处理，请稍后再试。',PREFLIGHT_FROZEN:'资料已经冻结，请新建清单再修改。',
  PREFLIGHT_RETRY_FAILED_ONLY:'只能重试已确认失败的项目；已成功资料会直接复用，结果未知的项目需要先检查记录。',
  PROJECT_SOURCE_LIMIT_PDFS:'每轮最多一个 PDF。请移除其他 PDF 后，再重新选择这一份。',PDF_NO_TEXT_LAYER:'没有可读文字层。请先 OCR 或提供文字版本，再重新选择文件。',
  PDF_ENCRYPTED:'PDF 已加密。请提供可读取的解密副本。',PDF_INVALID_FORMAT:'文件不是有效 PDF。请重新选择有效文件。',PDF_PARSE_FAILED:'PDF 解析失败，请检查文件后重新选择。',
  PDF_LIMIT_PAGES:'PDF 超过 16 页，请先选择本轮需要的页。',PDF_LIMIT_BYTES:'PDF 超过 1 MiB，请缩小文件后重试。',
  PROJECT_SOURCE_LIMIT_BYTES:'本地附件超过 1 MiB，请缩小文件后重试。',PROJECT_SOURCE_UNSUPPORTED_TYPE:'当前支持 PDF、TXT、Markdown、CSV / JSON 原文；请先转换这一项。',
  PROJECT_SOURCE_INVALID_UTF8:'文本不是 UTF-8 编码，请转换编码后重新选择。',PROJECT_SOURCE_EMPTY_OR_BINARY:'没有可读正文，请检查附件。',
  WEB_URL_INVALID:'链接格式不受支持。请使用不含账号凭据的公开 HTTPS 链接。',WEB_ACCESS_DENIED:'网站拒绝读取，请检查是否需要登录或使用另一份公开资料。',
  WEB_ROBOTS_DENIED:'网站规则不允许读取这一页，请选择允许公开获取的来源。',WEB_ACQUISITION_APPROVAL_REQUIRED:'尚未读取，请通过重试明确读取这条公开链接。',
  PREFLIGHT_OUTCOME_UNKNOWN:'读取过程被中断，结果尚不确定。检查已有记录不会重新发出请求。',
  PREFLIGHT_DUPLICATE:'资料已在本轮历史中。请重新添加以恢复原项目，再移除当前重复项。',PREFLIGHT_NOT_READY:'请先修复或移除失败、未知的资料，再确认。'};
function notice(text,error=false){$('notice').textContent=text;$('notice').className=error?'error':'';}
async function request(path,body){
  const response=await fetch(path,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const value=await response.json();if(!response.ok)throw new Error(value.error??'PREFLIGHT_FAILED');return value;
}
async function loadDrafts(){
  const value=await request(api),select=$('drafts');select.replaceChildren(new Option('选择清单',''));
  for(const draft of value.drafts)select.add(new Option((draft.status==='frozen'?'已冻结':'整理中')+' · '+new Date(draft.createdAt).toLocaleString('zh-CN')+' · '+draft.itemCount+' 项',draft.id));
  if(state)select.value=state.id;
}
function choose(value){state=value;history.replaceState(null,'','/materials?draft='+value.id);render();}
async function openDraft(id){choose(await request(api+'/'+id));preview=null;renderPreview();}
async function action(work){
  if(busy)return;busy=true;render();notice('正在保存资料，请稍候…');
  try{await work();await loadDrafts();}
  catch(error){notice(messages[error.message]??'操作未完成：'+error.message,true);if(state){try{state=await request(api+'/'+state.id);}catch{}}}
  finally{busy=false;render();}
}
async function mutate(path,data={}){choose(await request(api+'/'+state.id+'/'+path,{expectedRevision:state.revision,...data}));}
function node(tag,text,cls){const value=document.createElement(tag);if(text!==undefined)value.textContent=text;if(cls)value.className=cls;return value;}
function button(text,fn,disabled=false,cls=''){const value=node('button',text,cls);value.disabled=disabled;value.addEventListener('click',fn);return value;}
function render(){
  $('create').disabled=busy;$('drafts').disabled=busy;$('reload').disabled=busy;
  $('empty').hidden=Boolean(state);$('workspace').hidden=!state;if(!state)return;
  const frozen=state.status==='frozen',disabled=busy||frozen;
  $('collection-status').textContent=frozen?'已冻结 · '+state.items.length+' 项':'整理中 · 修订 '+state.revision;
  $('inputs').hidden=frozen;$('files').disabled=disabled;$('urls').disabled=disabled;$('add-urls').disabled=disabled;
  $('retry').hidden=frozen;$('retry').disabled=disabled||!state.items.some(item=>item.retryable&&item.kind==='web');
  $('count').textContent=String(state.items.length);$('items').replaceChildren();
  if(!state.items.length)$('items').append(node('li','清单为空，先添加附件或网页。','muted'));
  for(const item of state.items){
    const li=node('li',undefined,'item');li.dataset.itemId=item.id;
    const top=node('div',undefined,'item-top');top.append(node('span',item.kind==='web'?'WEB':item.kind==='pdf'?'PDF':'TEXT','tag'),node('span',item.name,'item-title'),node('span',statusNames[item.status]??item.status,'status '+item.status));li.append(top);
    if(item.url)li.append(node('p',item.url,'source-url'));
    li.append(node('p',item.status==='ready'?item.pages+' 页 · '+item.readablePages+' 页可读 · '+(item.bytes/1024).toFixed(1)+' KiB':'已尝试 '+item.attempts.length+' 次','item-meta'));
    if(item.code)li.append(node('p',messages[item.code]??item.code,'error'));
    const actions=node('div',undefined,'actions');
    actions.append(button('预览正文',()=>showPreview(item.id,1),busy||item.status!=='ready'));
    if(!frozen){
      actions.append(button(item.primary?'✓ 主来源':'设为主来源',()=>action(async()=>{await mutate('primary',{itemId:item.id});notice('已标记本轮主来源。');}),busy||item.status!=='ready',item.primary?'selected':''));
      if(item.retryable&&item.kind==='web'){
        actions.append(button('重试这一项',()=>action(async()=>{await mutate('retry',{itemIds:[item.id],approvePublicFetch:true});notice('已处理这一项，其他成功资料保持原快照。');}),busy));
        actions.append(button('修改链接',()=>{repairTarget=item.id;$('repair-url').value=item.url;$('repair-url-dialog').showModal();},busy));
      }else if(item.retryable)actions.append(button('重新选择文件修复',()=>{repairTarget=item.id;$('repair-file').click();},busy));
      if(item.canReconcile)actions.append(button('检查已有记录',()=>action(async()=>{await mutate('reconcile',{itemId:item.id});notice('已检查保存的取证记录，没有重新请求网页。');}),busy));
      actions.append(button('移除',()=>action(async()=>{await mutate('remove',{itemId:item.id});if(preview?.itemId===item.id){preview=null;renderPreview();}notice('已从本轮清单移除。');}),busy));
    }else if(item.primary)actions.append(node('span','主来源','tag'));
    li.append(actions);$('items').append(li);
  }
  $('freeze').hidden=frozen;$('freeze').disabled=disabled||!state.readyToFreeze;
  $('freeze-help').textContent=frozen?'本轮资料清单已经冻结。':state.readyToFreeze?'当前全部资料可读。确认后，只冻结当前清单中的这些资料。':'请先修复或移除读取失败、结果未知的项目。每轮最多一个 PDF。';
  $('frozen').hidden=!frozen;
  if(frozen){$('manifest').textContent=state.frozen.manifestSha256;$('run-command').textContent=state.runCommand??'';$('run-notice').textContent=state.runCommandNotice??'';
    $('runtime-notice').hidden=!state.runtime.notice;$('runtime-notice').textContent=state.runtime.notice??'';$('copy-command').disabled=!state.runCommand||busy;}
}
async function bytesFor(file){
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(bytes.length>1048576)throw new Error('PROJECT_SOURCE_LIMIT_BYTES');
  let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return {name:file.name,base64:btoa(binary)};
}
function renderPreview(){
  $('preview-title').textContent=preview?.name??'资料预览';$('preview-info').textContent=preview?(preview.kind==='pdf'?'PDF 文字层预览；不代表图片、图形或扫描件已经视觉核验。':'读取已保存的来源快照。'):'选择一项可读资料，检查保存的正文。';
  $('preview-text').textContent=preview?.text??'预览读取已经保存的资料，不会重新抓取网页。';$('preview-page').textContent=preview?'第 '+preview.page+' / '+preview.pages+' 页':'';
  $('previous-page').disabled=!preview||preview.page<=1;$('next-page').disabled=!preview||preview.page>=preview.pages;
}
async function showPreview(itemId,page){
  try{preview=await request(api+'/'+state.id+'/preview?itemId='+encodeURIComponent(itemId)+'&page='+page);renderPreview();}
  catch(error){notice(messages[error.message]??error.message,true);}
}
$('create').addEventListener('click',()=>action(async()=>{choose(await request(api,{}));preview=null;renderPreview();notice('已新建本轮资料清单。');}));
$('drafts').addEventListener('change',()=>{if($('drafts').value)action(()=>openDraft($('drafts').value));});
$('reload').addEventListener('click',()=>action(async()=>{await loadDrafts();if(state)await openDraft(state.id);notice('已读取保存的清单。');}));
$('files').addEventListener('change',()=>{const files=[...$('files').files];$('files').value='';if(!files.length)return;action(async()=>{
  const before=state.items.length;
  for(let start=0;start<files.length;start+=4)await mutate('files',{files:await Promise.all(files.slice(start,start+4).map(bytesFor))});
  notice('新增 '+(state.items.length-before)+' 项；重复资料直接复用。请查看每项可读状态。');
});});
$('add-urls').addEventListener('click',()=>action(async()=>{const urls=$('urls').value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean);if(!urls.length)throw new Error('PREFLIGHT_URL_INVALID');
  await mutate('urls',{urls,approvePublicFetch:true});$('urls').value='';notice('已逐项处理所选链接。失败项可单独修复。');}));
$('retry').addEventListener('click',()=>action(async()=>{await mutate('retry',{approvePublicFetch:true});notice('仅处理已确认失败的网页，成功项未重新抓取。');}));
$('freeze').addEventListener('click',()=>action(async()=>{await mutate('freeze');notice('已确认并冻结本轮资料。');}));
$('repair-file').addEventListener('change',()=>{const file=$('repair-file').files[0],itemId=repairTarget;$('repair-file').value='';if(file&&itemId)action(async()=>{await mutate('repair-file',{itemId,file:await bytesFor(file)});notice('已只重新处理这一份附件。');});});
$('cancel-url-repair').addEventListener('click',()=>$('repair-url-dialog').close());
$('repair-url-form').addEventListener('submit',event=>{event.preventDefault();const itemId=repairTarget,url=$('repair-url').value.trim();$('repair-url-dialog').close();action(async()=>{await mutate('repair-url',{itemId,url,approvePublicFetch:true});notice('已只重新处理这一条链接。');});});
$('previous-page').addEventListener('click',()=>{if(preview)showPreview(preview.itemId,preview.page-1);});
$('next-page').addEventListener('click',()=>{if(preview)showPreview(preview.itemId,preview.page+1);});
$('copy-command').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(state.runCommand);notice('已复制普通 Run 提交命令。');}catch{notice('请选中命令手动复制。');}});
renderPreview();
try{await loadDrafts();const selected=new URL(location.href).searchParams.get('draft');if(selected)await openDraft(selected);else render();}
catch(error){notice(messages[error.message]??'无法读取资料清单：'+error.message,true);}
