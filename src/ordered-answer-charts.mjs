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
