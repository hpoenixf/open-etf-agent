import {downloadAnswerImage} from './answer-image.mjs';

// The editor consumes only the saved answer's already rendered Markdown and
// host-accepted chart figures. It has no Run, provider or write API of its own.
const MAX_BLOCKS=400;
const htmlTags=new Set('DIV SECTION ARTICLE H1 H2 H3 H4 H5 H6 P PRE CODE STRONG EM DEL BR HR BLOCKQUOTE UL OL LI TABLE THEAD TBODY TR TH TD A SPAN FIGURE FIGCAPTION DETAILS SUMMARY SMALL'.split(' '));
const svgTags=new Set('svg g path circle rect line polygon polyline text title desc'.split(' '));
const svgAttributes=new Set('class viewBox x y x1 y1 x2 y2 cx cy r rx ry width height d points fill fill-opacity stroke stroke-width stroke-dasharray text-anchor font-size transform visibility'.split(' '));
const htmlAttributes=new Set(['class','colspan','rowspan','scope','start','open']);
const svgNS='http://www.w3.org/2000/svg';
const el=(doc,tag,text,cls)=>{
 const node=doc.createElement(tag);
 if(text!==undefined)node.textContent=text;
 if(cls)node.className=cls;
 return node;
};
const safeUrl=value=>{
 try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}
 catch{return null;}
};

// Static, allowlisted copies strip hover controls, handlers, remote resources
// and transient loading UI. Both the preview and export receive these copies.
export function cloneReportContent(doc,node){
 if(node.nodeType===3)return doc.createTextNode(node.textContent??'');
 if(node.nodeType!==1)return null;
 if(node.hasAttribute('aria-live')||node.classList.contains('financial-chart-tooltip'))return null;
 const svg=node.namespaceURI===svgNS;
 if(svg?!svgTags.has(node.localName):!htmlTags.has(node.tagName))return null;
 const copy=svg?doc.createElementNS(svgNS,node.localName):doc.createElement(node.localName);
 for(const {name,value} of Array.from(node.attributes??[])){
  if((svg?svgAttributes:htmlAttributes).has(name)&&!/(?:url\s*\(|javascript:)/i.test(value))copy.setAttribute(name,value);
 }
 if(node.tagName==='A'){
  const href=safeUrl(node.getAttribute('href'));
  if(href){copy.href=href;copy.target='_blank';copy.rel='noopener noreferrer';copy.referrerPolicy='no-referrer';}
 }
 for(const child of node.childNodes){const part=cloneReportContent(doc,child);if(part)copy.append(part);}
 return copy;
}

function chartContent(doc,figure){
 const copy=cloneReportContent(doc,figure);
 // Existing PNG rendering reads direct note paragraphs. Move the exact saved
// chart's scope, receipt IDs and source URLs into those notes as well as its
// data disclosure, so a bitmap retains the chart-to-source association.
 const details=copy.querySelector('details');
 if(details)for(const row of Array.from(details.children)){
  if(row.tagName!=='P')continue;
  const note=cloneReportContent(doc,row);
  note.className='report-chart-source';
  for(const link of note.querySelectorAll('a'))link.textContent+=' · '+link.href;
  copy.insertBefore(note,details);
 }
 return copy;
}

function referenceNode(doc,source,index){
 const root=el(doc,'section',undefined,'report-reference');
 const pdfPage=source.pdfPage??source.page;
 root.append(el(doc,'h3','来源 ['+(index+1)+']'+(Number.isSafeInteger(pdfPage)&&pdfPage>0?' · PDF 第 '+pdfPage+' 页':'')));
 let url=safeUrl(source.url??source.web?.finalUrl);
 if(url&&(source.pdfPage||source.pdf||String(source.kind??'').startsWith('web-pdf-'))&&Number.isSafeInteger(pdfPage)&&pdfPage>0){const original=new URL(url);original.hash='page='+pdfPage;url=original.href;}
 if(url){const p=el(doc,'p'),a=el(doc,'a',url);a.href=url;a.target='_blank';a.rel='noopener noreferrer';p.append(a);root.append(p);}
 if(typeof source.text==='string'&&source.text.trim())root.append(el(doc,'p',source.text));
 else root.append(el(doc,'p','本条来源没有可读摘录；没有补写原文。'));
 if(source.citationRef)root.append(el(doc,'p','引用：'+source.citationRef,'report-source-id'));
 if(typeof source.sha256==='string'&&/^[a-f0-9]{64}$/.test(source.sha256))root.append(el(doc,'p','SHA-256 '+source.sha256,'report-source-id'));
 return {node:root,url};
}

export function collectReportBlocks(doc,{articles,charts=[],sources=[]}){
 if(!Array.isArray(articles)||!Array.isArray(charts))throw Error('REPORT_CONTENT_REQUIRED');
 const trusted=new Set(charts),seen=new Set(),blocks=[];
 const add=(node,kind)=>{
  if(blocks.length>=MAX_BLOCKS)throw Error('REPORT_TOO_MANY_BLOCKS');
  const copy=kind==='chart'?chartContent(doc,node):cloneReportContent(doc,node);
  if(!copy||(!copy.textContent.trim()&&kind!=='chart'&&copy.tagName!=='HR'))return;
  const id='block-'+(blocks.length+1),label=kind==='chart'?copy.querySelector('figcaption')?.textContent:copy.textContent;
  blocks.push({id,kind,label:(label??'分隔线').trim().slice(0,160)||'分隔线',node:copy,requiredSources:[]});
 };
 const chart=figure=>{if(trusted.has(figure)&&!seen.has(figure)){seen.add(figure);add(figure,'chart');}};
 for(const article of articles)for(const node of Array.from(article.childNodes??[])){
  // The safe Markdown renderer deliberately leaves raw HTML as literal text
  // nodes. Those are still part of the saved answer and must remain selectable.
  if(node.nodeType===3){if(node.textContent.trim())add(el(doc,'p',node.textContent),'paragraph');continue;}
  if(node.nodeType!==1)continue;
  if(trusted.has(node)){chart(node);continue;}
  if(node.classList.contains('answer-chart-inline')||node.classList.contains('answer-chart-overview')){
   for(const child of node.children)if(trusted.has(child))chart(child);
   continue;
  }
  const links=Array.from(node.querySelectorAll('a'));
  const sourceOnly=node.tagName==='P'&&links.length>0&&node.textContent.trim()===links.map(link=>link.textContent).join('').trim();
  add(node,node.tagName==='TABLE'||node.querySelector('table')?'table':/^H[1-6]$/.test(node.tagName)?'heading':sourceOnly?'citation':'paragraph');
 }
 // Old saved answers may have no placement hints. Preserve the export
// renderer's established behavior: append each unanchored chart once.
 for(const figure of charts)chart(figure);
 const byUrl=new Map(),seenSources=new Set();
 for(const source of sources){
  if(!source||typeof source!=='object')continue;
  const signature=source.citationRef??source.id??source.sha256??JSON.stringify([source.url,source.pdfPage??source.page,source.text]);
  if(seenSources.has(signature))continue;
  seenSources.add(signature);
  if(blocks.length>=MAX_BLOCKS)throw Error('REPORT_TOO_MANY_BLOCKS');
  const {node,url}=referenceNode(doc,source,seenSources.size-1),id='source-'+seenSources.size;
  blocks.push({id,kind:'citation',label:node.querySelector('h3').textContent,node,requiredSources:[]});
  if(url){if(!byUrl.has(url))byUrl.set(url,new Set());byUrl.get(url).add(id);}
 }
 for(const block of blocks){
  if(block.kind==='citation')continue;
  const required=new Set();
  for(const link of block.node.querySelectorAll('a'))for(const id of byUrl.get(safeUrl(link.href))??[])required.add(id);
  block.requiredSources=[...required];
 }
 return blocks;
}

export function selectedReportBlocks(blocks,order,selected){
 const byId=new Map(blocks.map(block=>[block.id,block]));
 if(byId.size!==blocks.length||!Array.isArray(order)||order.length!==blocks.length||new Set(order).size!==order.length||order.some(id=>!byId.has(id)))throw Error('INVALID_REPORT_ORDER');
 if(!(selected instanceof Set)||[...selected].some(id=>!byId.has(id)))throw Error('INVALID_REPORT_SELECTION');
 const included=new Set(selected);
 for(const id of selected)for(const source of byId.get(id).requiredSources){if(!byId.has(source))throw Error('REPORT_SOURCE_MISSING');included.add(source);}
 return order.filter(id=>included.has(id)).map(id=>byId.get(id));
}

export function renderReportPreview(doc,blocks,{title='研究汇报',messageId='',runId=''}={}){
 if(!blocks.length)throw Error('REPORT_EMPTY_SELECTION');
 const root=el(doc,'article',undefined,'report-document');
 root.dataset.originalMessageId=messageId;
 root.dataset.originalRunId=runId;
 root.dataset.reportBlockOrder=JSON.stringify(blocks.map(block=>block.id));
 root.append(el(doc,'h1',title));
 const charts=[];
 for(const block of blocks){
  const wrapper=el(doc,'section',undefined,block.kind==='chart'?'answer-chart-inline':'report-block');
  wrapper.dataset.reportBlock=block.id;
  wrapper.dataset.reportKind=block.kind;
  const content=cloneReportContent(doc,block.node);
  wrapper.append(content);root.append(wrapper);
  if(block.kind==='chart')charts.push(content);
 }
 return {root,charts};
}

const escapeText=text=>String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function standaloneReportHtml(preview,{title,css}){
 if(!preview?.root||!Array.isArray(preview.charts)||typeof css!=='string'||css.length>64000||/<\/style/i.test(css))throw Error('REPORT_HTML_UNAVAILABLE');
 // The current preview is the entire payload, including the exact selected
// order, inline SVG, table values and source notes. There are no scripts,
// remote styles/fonts/images, or a second answer renderer in the file.
 return '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
  '<title>'+escapeText(title)+'</title><style>'+css+'</style></head><body class="report-export-page">'+preview.root.outerHTML+'</body></html>\n';
}

const labels={heading:'标题',paragraph:'段落',table:'表格',chart:'图表与来源',citation:'引用'};
const errors={REPORT_EMPTY_SELECTION:'请至少选择一项内容。',ANSWER_IMAGE_TOO_LONG:'所选内容太长，无法完整导出为一张图片。请减少内容或下载单文件 HTML。',ANSWER_IMAGE_INCOMPLETE:'无法把所选图表完整纳入长图，已取消下载。请减少图表或下载单文件 HTML。'};

export function openReportComposer({document:doc,message,articles,charts=[],sources=[]}){
 if(message?.status!=='completed'||message.working||!message.output||!message.id)throw Error('SAVED_ANSWER_REQUIRED');
 const previous=doc.querySelector('dialog.report-composer');
 previous?.close();previous?.remove();
 const blocks=collectReportBlocks(doc,{articles,charts,sources});
 if(!blocks.length)throw Error('REPORT_EMPTY_SELECTION');
 let order=blocks.map(b=>b.id),selected=new Set(order),preview,busy=false;
 const trigger=doc.activeElement;
 const dialog=el(doc,'dialog',undefined,'report-composer');
 dialog.setAttribute('aria-labelledby','report-composer-heading');
 const heading=el(doc,'h2','编辑汇报');heading.id='report-composer-heading';
 const close=el(doc,'button','关闭','secondary');close.type='button';
 const head=el(doc,'header',undefined,'report-composer-header');head.append(heading,close);
 const intro=el(doc,'p','选择内容，用上移、下移调整顺序。图表的数据与来源随图保留。','report-composer-intro');
 const titleLabel=el(doc,'label','汇报标题','report-composer-title');
 const title=el(doc,'input');title.type='text';title.maxLength=160;title.value=(message.question??'研究汇报').trim().slice(0,100)||'研究汇报';
 title.setAttribute('aria-label','汇报标题');titleLabel.append(title);
 const layout=el(doc,'div',undefined,'report-composer-layout');
 const choices=el(doc,'section',undefined,'report-composer-choices');choices.setAttribute('aria-label','汇报内容选择与排序');
 const controls=el(doc,'div',undefined,'report-composer-controls');
 const all=el(doc,'button','全选','secondary'),none=el(doc,'button','取消全选','secondary'),reset=el(doc,'button','恢复原顺序','secondary');
 for(const button of [all,none,reset])button.type='button';controls.append(all,none,reset);
 const list=el(doc,'ol',undefined,'report-composer-list');choices.append(controls,list);
 const previewArea=el(doc,'section',undefined,'report-composer-preview');previewArea.setAttribute('aria-label','汇报预览');
 layout.append(choices,previewArea);
 const footer=el(doc,'footer',undefined,'report-composer-footer');
 const status=el(doc,'p',undefined,'report-composer-status');status.setAttribute('role','status');
 const png=el(doc,'button','下载长图','primary'),html=el(doc,'button','下载单文件 HTML','secondary');png.type=html.type='button';
 footer.append(status,png,html);dialog.append(head,intro,titleLabel,layout,footer);doc.body.append(dialog);
 const dispose=()=>{if(dialog.open)dialog.close();dialog.remove();if(trigger?.isConnected)trigger.focus();};
 close.addEventListener('click',dispose);dialog.addEventListener('cancel',event=>{event.preventDefault();dispose();});
 const updatePreview=()=>{
  const selectedBlocks=selectedReportBlocks(blocks,order,selected);
  if(!selectedBlocks.length){preview=null;previewArea.replaceChildren(el(doc,'p','选择左侧内容后，这里会显示成品预览。'));}
  else {preview=renderReportPreview(doc,selectedBlocks,{title:title.value.trim()||'研究汇报',messageId:message.id,runId:message.runId??''});previewArea.replaceChildren(preview.root);}
  png.disabled=html.disabled=busy||!preview;
  status.textContent='已选 '+selectedBlocks.length+' 项，其中图表 '+selectedBlocks.filter(b=>b.kind==='chart').length+' 张。';
  return selectedBlocks;
 };
 const paint=focus=>{
  const included=new Set(updatePreview().map(block=>block.id));
  const locked=new Set(blocks.filter(block=>selected.has(block.id)).flatMap(block=>block.requiredSources));
  list.replaceChildren();
  for(const [index,id] of order.entries()){
   const block=blocks.find(b=>b.id===id),row=el(doc,'li',undefined,'report-composer-item');row.dataset.blockId=id;
   const label=el(doc,'label'),check=el(doc,'input');check.type='checkbox';check.checked=included.has(id);check.disabled=locked.has(id);check.dataset.selectBlock=id;
   check.setAttribute('aria-label','选择'+labels[block.kind]+' '+block.label);
   const text=el(doc,'span',undefined,'report-composer-item-text');text.append(el(doc,'strong',labels[block.kind]+(locked.has(id)?' · 随正文保留':'')),el(doc,'span',block.label));label.append(check,text);
   check.addEventListener('change',()=>{check.checked?selected.add(id):selected.delete(id);paint({id,action:'select'});});
   const actions=el(doc,'div',undefined,'report-composer-item-actions');
   for(const [direction,caption] of [[-1,'上移'],[1,'下移']]){
    const button=el(doc,'button',caption,'secondary');button.type='button';button.dataset.moveBlock=id;button.dataset.direction=String(direction);
    button.setAttribute('aria-label',caption+labels[block.kind]+' '+block.label);button.disabled=index+direction<0||index+direction>=order.length;
    button.addEventListener('click',()=>{const j=index+direction;[order[index],order[j]]=[order[j],order[index]];paint({id,action:String(direction)});});actions.append(button);
   }
   row.append(label,actions);list.append(row);
  }
  if(focus){const row=Array.from(list.children).find(x=>x.dataset.blockId===focus.id);row?.querySelector(focus.action==='select'?'input':'button[data-direction="'+focus.action+'"]')?.focus();}
 };
 all.addEventListener('click',()=>{selected=new Set(order);paint();});
 none.addEventListener('click',()=>{selected=new Set();paint();});
 reset.addEventListener('click',()=>{order=blocks.map(b=>b.id);paint();});
 title.addEventListener('input',updatePreview);
 const download=async kind=>{
  if(busy||!preview)return;
  busy=true;png.disabled=html.disabled=true;
  // Capture the displayed revision before any await. Disable editing while
// exporting so download can never silently use an earlier ordering.
  const snapshot=preview,reportTitle=title.value.trim()||'研究汇报';
  for(const control of dialog.querySelectorAll('input,button'))control.disabled=true;
  status.textContent='正在生成'+(kind==='png'?'长图':'单文件 HTML')+'…';
  try{
   if(kind==='png')await downloadAnswerImage(doc,[snapshot.root],message.id+'-report',snapshot.charts,{strict:true});
   else{
    const response=await fetch(new URL('./report-composer.css',import.meta.url));
    if(!response.ok)throw Error('REPORT_HTML_UNAVAILABLE');
    const content=standaloneReportHtml(snapshot,{title:reportTitle,css:await response.text()});
    const url=URL.createObjectURL(new Blob([content],{type:'text/html;charset=utf-8'})),a=el(doc,'a');
    a.href=url;a.download='etf-report-'+String(message.id).replace(/[^A-Za-z0-9_-]/g,'_')+'.html';
    try{doc.body.append(a);a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
   }
   status.textContent='已下载'+(kind==='png'?'长图':'单文件 HTML')+'，内容顺序与当前预览一致。';
  }catch(error){status.textContent=errors[error.message]??'未能完成导出。请重试或改用另一种格式。';}
  finally{
   busy=false;title.disabled=false;close.disabled=false;all.disabled=none.disabled=reset.disabled=false;
   const result=status.textContent;paint();status.textContent=result;
  }
 };
 png.addEventListener('click',()=>download('png'));html.addEventListener('click',()=>download('html'));
 paint();dialog.showModal();title.focus();
 return {dialog,blocks,getPreview:()=>preview};
}
