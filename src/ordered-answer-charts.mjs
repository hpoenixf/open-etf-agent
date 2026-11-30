// Structure stays outside Markdown. The host passes only committed answer
// parts and the exact verified chart views of the same Run.
export function projectOrderedAnswerCharts(parts,views){
 const unique=new Map(),ambiguous=new Set(),used=new Set();
 for(const view of views){
  const id=view?.integrity;
  if(typeof id!=='string'||!(/^[a-f0-9]{64}$/).test(id))continue;
  if(unique.has(id))ambiguous.add(id);else unique.set(id,view);
 }
 const items=[];
 for(const part of parts){
  if(typeof part?.text!=='string')continue;
  if(part.text.trim())items.push({type:'markdown',text:part.text});
  if(!Array.isArray(part.chartIds)||part.chartIds.length>16)continue;
  for(const id of part.chartIds){
   if(!unique.has(id)||ambiguous.has(id)||used.has(id))continue;
   used.add(id);
   items.push({type:'chart',view:unique.get(id)});
  }
 }
 const unplaced=views.filter(v=>!used.has(v?.integrity));
 return {items,unplaced};
}

// Accept ordered parts only if they account for the whole saved answer.
// A partial or stale manifest must never replace authoritative Markdown.
export function composeOrderedAnswer({parts,views,savedText}, {markdown,chartSlot}){
 if(!Array.isArray(parts)||!Array.isArray(views)||typeof savedText!=='string'||!parts.length||parts.length>64)return null;
 if(parts.some(part=>typeof part?.text!=='string'))return null;
 const normalize=value=>value.replace(/\r\n?/g,'\n').trim();
 if(normalize(parts.map(part=>part.text).filter(text=>text.trim()).join('\n\n'))!==normalize(savedText))return null;
 const {items,unplaced}=projectOrderedAnswerCharts(parts,views);
 if(!items.some(item=>item.type==='chart'))return null;
 const jobs=[];
 const blocks=items.map(item=>{
  if(item.type==='markdown')return markdown(item.text);
  const slot=chartSlot();
  jobs.push({chart:item.view,slot});
  return slot;
 });
 // The same blocks are mounted in the page and handed to PNG export.
 return {blocks,jobs,unplaced};
}
