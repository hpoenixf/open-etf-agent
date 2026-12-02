import {readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFinancialPage,loadFinancialDisclosure,fail} from '../src/financial-report-evidence.mjs';
import {lockFinancialReport,generateFinancialReport,verifyFinancialReport} from '../src/financial-report-report.mjs';

// The source-byte pins prevent a later publisher revision from silently reusing
// this sample's reviewed selectors. No publisher document is distributed here.
export const officialSourcePins={
  'apple-fy2024':'af9646018330484238d357f1168ae74194fd768f4ea9921e4b2828c88309320c',
  'apple-fy2025':'43e7f0730b3cce0fc37301a2f43c29712bbde6ab299d97c6df345fd0c754508a',
  'nvidia-fy2024':'2d92b2a80e543012314ed95ab95a4bb11d4223295eab1f533272002dce96f1b6',
  'nvidia-fy2025':'1c716d4fb428ad371801ecc2f71f4ec0d71d87e77649852d6d1449b37b0c8c9e',
};

export async function makeOfficialFinancialPlan(directory) {
  const sources=new Map(),pages=new Map();
  for(const [id,pin] of Object.entries(officialSourcePins)) {
    const source=await loadFinancialDisclosure({directory,id});
    if(source.record.originalSha256!==pin)fail('FINANCIAL_OFFICIAL_SAMPLE_SOURCE_CHANGED');
    sources.set(id,source);pages.set(id,new Map());
    for(const page of [1,2])pages.get(id).set(page,await readFinancialPage({directory,id,page}));
  }
  const common=(id,key,label,selector,support,{basis='US-GAAP',unit='USD million',normalizedUnit='USD billion',measurementBasis='reported'}={})=>({
    id:key,label,concept:label==='Revenue'?'revenue':label==='Diluted EPS'?'diluted-eps':'net-income',disclosureId:id,selector,
    interpretation:{unit,normalizedUnit,basis,scope:'consolidated',measurementBasis,
      period:sources.get(id).record.disclosure.period,evidence:support}
  });
  function apple(id,label,rowLabel,key) {
    const page=pages.get(id).get(1),anchor=page.lines.findIndex(row=>row.text.trim()===rowLabel);
    if(anchor<0)fail('FINANCIAL_OFFICIAL_ROW_CHANGED');
    const values=page.lines.slice(anchor+1,anchor+40).filter(row=>/^\d[\d,.]*$/.test(row.text.trim()));
    if(values.length<4)fail('FINANCIAL_OFFICIAL_ROW_CHANGED');
    // Statement columns are current quarter, prior quarter, current year, prior year.
    const selected=values[2];
    return common(id,key,label,{kind:'line-token',page:1,line:selected.line,token:1},[
      {disclosureId:id,page:1,fromLine:1,toLine:35},
      {disclosureId:id,page:1,fromLine:anchor+1,toLine:values[3].line},
    ]);
  }
  function nvidia(id,label,rowLabel,key,{occurrence=0,...interpretation}={}) {
    const page=pages.get(id).get(2),items=page.lines,joined=items.map(row=>row.text).join('');
    const escaped=rowLabel.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const matches=[...joined.matchAll(new RegExp(escaped+'\\*?\\$([0-9][0-9,.]*)','g'))];
    const match=matches[occurrence];if(!match)fail('FINANCIAL_OFFICIAL_ROW_CHANGED');
    const raw='$'+match[1],offset=match.index+match[0].indexOf('$'),end=offset+raw.length;
    let cursor=0,fromLine,toLine;
    for(const row of items) {
      if(cursor===offset)fromLine=row.line;
      cursor+=row.text.length;
      if(cursor===end){toLine=row.line;break;}
    }
    if(!fromLine||!toLine)fail('FINANCIAL_OFFICIAL_GLYPH_CHANGED');
    const support=[{disclosureId:id,page:2,fromLine:1,toLine:Math.min(85,items.length)},
      {disclosureId:id,page:2,fromLine:Math.max(1,fromLine-32),toLine:Math.min(items.length,toLine+30)}];
    if(id==='nvidia-fy2025') {
      const first=pages.get(id).get(1);
      support.push({disclosureId:id,page:1,fromLine:first.lines.length-60,toLine:first.lines.length});
    }
    return common(id,key,label,{kind:'glyph-span',page:2,fromLine,toLine},support,interpretation);
  }
  const metrics=[];
  for(const year of [2024,2025]) {
    metrics.push(apple(`apple-fy${year}`,'Revenue','Total net sales',`apple-revenue-${year}`));
    metrics.push(apple(`apple-fy${year}`,'Net income','Net income',`apple-income-${year}`));
    metrics.push(nvidia(`nvidia-fy${year}`,'Revenue','Revenue',`nvidia-revenue-${year}`));
    metrics.push(nvidia(`nvidia-fy${year}`,'Net income','Net income',`nvidia-income-${year}`));
    metrics.push(nvidia(`nvidia-fy${year}`,'Diluted EPS','Diluted earnings per share',`nvidia-eps-${year}`,{
      unit:'USD/share',normalizedUnit:'USD/share',measurementBasis:year===2024?'shares-before-2024-ten-for-one-split':'shares-after-2024-ten-for-one-split'}));
  }
  metrics.push(nvidia('nvidia-fy2025','Net income','Net income','nvidia-nongAAP-income-2025',{occurrence:1,basis:'non-GAAP'}));
  const comparisons=[],sections=[];
  for(const company of ['apple','nvidia'])for(const [concept,title]of [['revenue','Revenue'],['income','Net income']]) {
    const id=company+'-'+concept;
    comparisons.push({id:id+'-growth',label:`${company==='apple'?'Apple':'NVIDIA'} annual ${title.toLowerCase()} growth`,
      baselineMetricId:id+'-2024',currentMetricId:id+'-2025'});
    sections.push({id,title:`${company==='apple'?'Apple':'NVIDIA'}: ${title}`,metricIds:[id+'-2024',id+'-2025'],comparisonIds:[id+'-growth'],chart:true});
  }
  comparisons.push({id:'nvidia-eps-basis-change',label:'Reported EPS across the share split',baselineMetricId:'nvidia-eps-2024',currentMetricId:'nvidia-eps-2025'},
    {id:'nvidia-accounting-mismatch',label:'GAAP versus non-GAAP income',baselineMetricId:'nvidia-income-2024',currentMetricId:'nvidia-nongAAP-income-2025'});
  sections.push({id:'accounting-boundaries',title:'Accounting and share-basis limits',metricIds:['nvidia-eps-2024','nvidia-eps-2025','nvidia-nongAAP-income-2025'],
    comparisonIds:['nvidia-eps-basis-change','nvidia-accounting-mismatch'],chart:false});
  return {schemaVersion:'financial-report-plan@1',id:'official-financial-sample',title:'Apple and NVIDIA: locked annual financial evidence',
    disclosures:Object.keys(officialSourcePins),sourcePins:officialSourcePins,metrics,adjustments:[],comparisons,sections};
}

export async function runOfficialFinancialReport({directory,outputDirectory}) {
  const plan=await makeOfficialFinancialPlan(directory),lock=await lockFinancialReport({directory,plan});
  const report=await generateFinancialReport({directory,lockSha256:lock.lockSha256,outputDirectory});
  const verified=await verifyFinancialReport({directory:report.directory,expectedManifestSha256:report.manifestSha256});
  return {lock,report,verified};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  if(process.argv.length!==4)throw new Error('Usage: node scripts/financial-report-official.mjs WORKSPACE NEW_REPORT_DIRECTORY');
  process.stdout.write(JSON.stringify(await runOfficialFinancialReport({directory:process.argv[2],outputDirectory:process.argv[3]}),null,2)+'\n');
}
