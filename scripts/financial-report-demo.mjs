import {mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {initializeFinancialWorkspace,importFinancialDisclosure,readFinancialPage,fail} from '../src/finance/report/financial-report-evidence.mjs';
import {lockFinancialReport,generateFinancialReport,verifyFinancialReport} from '../src/finance/report/financial-report-report.mjs';

const fixtureRoot=fileURLToPath(new URL('../fixtures/financial-report/',import.meta.url));
const yearPeriod=year=>({label:'FY'+year,kind:'annual',start:year+'-01-01',end:year+'-12-31'});
export const syntheticCatalog={schemaVersion:'financial-disclosure-catalog@1',disclosures:[
  ...['orion','lyra'].flatMap(company=>[2024,2025].map(year=>({id:`${company}-fy${year}`,
    company:company==='orion'?'Orion Synthetic':'Lyra Synthetic',title:`${company} synthetic FY${year}`,
    announcementUrl:null,pdfUrl:null,period:yearPeriod(year),basis:'US-GAAP',scope:'consolidated',license:'MIT-synthetic'}))),
  {id:'scan-image-only',company:'Orion Synthetic',title:'Image-only synthetic statement',announcementUrl:null,pdfUrl:null,
    period:yearPeriod(2025),basis:'US-GAAP',scope:'consolidated',license:'MIT-synthetic'},
]};
export async function makeSyntheticPlan(directory) {
  const all=new Map();
  for(const disclosure of syntheticCatalog.disclosures) {
    const first=await readFinancialPage({directory,id:disclosure.id,page:1});
    all.set(disclosure.id,[first]);
    if(first.pageCount===2)all.get(disclosure.id).push(await readFinancialPage({directory,id:disclosure.id,page:2}));
  }
  const metric=(id,disclosureId,rowLabel,{page=1,basis='US-GAAP',unit,concept=rowLabel.toLowerCase().replaceAll(' ','-')}={})=>{
    const source=all.get(disclosureId)[page-1],lines=source.lines;
    const index=lines.findIndex(row=>row.text===rowLabel);
    if(index<0||!lines[index+1])fail('FINANCIAL_DEMO_ROW_NOT_FOUND');
    const disclosure=syntheticCatalog.disclosures.find(row=>row.id===disclosureId);
    const support=all.get(disclosureId).map(source=>({disclosureId,page:source.page,fromLine:1,toLine:Math.min(40,source.lines.length)}));
    return {id,label:rowLabel,concept,disclosureId,selector:{kind:'line-token',page,line:lines[index+1].line,token:1},
      interpretation:{unit:unit??(disclosureId==='orion-fy2025'?'USD billion':'USD million'),normalizedUnit:'USD million',
        basis,scope:'consolidated',measurementBasis:'reported',period:disclosure.period,evidence:support}};
  };
  const metrics=[
    metric('orion-revenue-2024','orion-fy2024','Revenue'),metric('orion-revenue-2025','orion-fy2025','Revenue'),
    metric('orion-income-2024','orion-fy2024','Net income'),metric('orion-income-2025','orion-fy2025','Net income'),
    metric('orion-tax-2024','orion-fy2024','Tax adjustment'),metric('orion-tax-2025','orion-fy2025','Tax adjustment'),
    metric('orion-adjusted-2025','orion-fy2025','Non-GAAP net income',{basis:'non-GAAP',concept:'net-income'}),
    metric('lyra-revenue-2024','lyra-fy2024','Revenue'),metric('lyra-revenue-2025','lyra-fy2025','Revenue'),
    metric('lyra-income-2024','lyra-fy2024','Net income',{page:2}),metric('lyra-income-2025','lyra-fy2025','Net income'),
    {id:'scan-revenue',label:'Revenue',concept:'revenue',disclosureId:'scan-image-only',selector:{kind:'missing',reason:'no-text-layer',pages:[1]},
      interpretation:{unit:'USD million',normalizedUnit:'USD million',basis:'US-GAAP',scope:'consolidated',measurementBasis:'reported',period:yearPeriod(2025),evidence:[]}},
  ];
  const adjustments=[{id:'orion-adjusted-2024',label:'Non-GAAP net income',sourceMetricId:'orion-income-2024',adjustmentMetricIds:['orion-tax-2024'],
    operation:'add',targetBasis:'non-GAAP',targetMeasurementBasis:'reported',explanation:'The synthetic note explicitly adds the tax adjustment to GAAP net income.',
    evidence:[{disclosureId:'orion-fy2024',page:1,fromLine:1,toLine:all.get('orion-fy2024')[0].lines.length}]}];
  const comparison=(id,label,baselineMetricId,currentMetricId)=>({id,label,baselineMetricId,currentMetricId});
  return {schemaVersion:'financial-report-plan@1',id:'synthetic-financial',title:'Synthetic financial evidence and comparable periods',
    disclosures:syntheticCatalog.disclosures.map(source=>source.id),metrics,adjustments,
    comparisons:[comparison('orion-revenue-growth','Orion revenue growth','orion-revenue-2024','orion-revenue-2025'),
      comparison('orion-basis-mismatch','GAAP versus non-GAAP','orion-income-2024','orion-adjusted-2025'),
      comparison('orion-adjusted-growth','Explicitly reconciled net income','orion-adjusted-2024','orion-adjusted-2025'),
      comparison('lyra-revenue-growth','Lyra revenue growth','lyra-revenue-2024','lyra-revenue-2025'),
      comparison('lyra-income-gap','Lyra missing net income','lyra-income-2024','lyra-income-2025')],
    sections:[
      {id:'orion-revenue',title:'Orion revenue: units normalized',metricIds:['orion-revenue-2024','orion-revenue-2025'],comparisonIds:['orion-revenue-growth'],chart:true},
      {id:'orion-reconciliation',title:'Orion net income: evidence for accounting adjustment',metricIds:['orion-adjusted-2024','orion-adjusted-2025'],comparisonIds:['orion-adjusted-growth','orion-basis-mismatch'],chart:true},
      {id:'lyra-revenue',title:'Lyra revenue',metricIds:['lyra-revenue-2024','lyra-revenue-2025'],comparisonIds:['lyra-revenue-growth'],chart:true},
      {id:'lyra-income',title:'Lyra cross-page table and missing value',metricIds:['lyra-income-2024','lyra-income-2025'],comparisonIds:['lyra-income-gap'],chart:true},
      {id:'scanned-source',title:'Image-only PDF: no text-layer claim',metricIds:['scan-revenue'],comparisonIds:[],chart:true},
    ]};
}

export async function runSyntheticFinancialReport(directory) {
  directory=resolve(directory);await mkdir(directory,{recursive:false});
  const workspace=join(directory,'workspace');await initializeFinancialWorkspace(workspace);
  await writeFile(join(directory,'catalog.json'),JSON.stringify(syntheticCatalog,null,2)+'\n');
  for(const disclosure of syntheticCatalog.disclosures)await importFinancialDisclosure({directory:workspace,disclosure,file:join(fixtureRoot,disclosure.id+'.pdf')});
  const plan=await makeSyntheticPlan(workspace);await writeFile(join(directory,'plan.json'),JSON.stringify(plan,null,2)+'\n');
  const lock=await lockFinancialReport({directory:workspace,plan});
  const report=await generateFinancialReport({directory:workspace,lockSha256:lock.lockSha256,outputDirectory:join(directory,'report')});
  const verified=await verifyFinancialReport({directory:report.directory,expectedManifestSha256:report.manifestSha256});
  return {directory,workspace,lock,report,verified};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  if(process.argv.length!==3)throw new Error('Usage: node scripts/financial-report-demo.mjs NEW_OUTPUT_DIRECTORY');
  process.stdout.write(JSON.stringify(await runSyntheticFinancialReport(process.argv[2]),null,2)+'\n');
}
