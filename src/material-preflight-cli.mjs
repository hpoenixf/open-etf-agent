import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {createResearchProject,readProjectJson} from './research-project.mjs';
import {createMaterialPreflight,listMaterialPreflights,openMaterialPreflight} from './material-preflight.mjs';
import {readSelectedProjectFile} from './project-sources.mjs';
import {startMaterialPreflightServer} from './material-preflight-http.mjs';

export const MATERIAL_PREFLIGHT_HELP=`Research material preflight (existing Project source store; no model calls).
  node src/material-preflight-cli.mjs create|list --project DIR
  node src/material-preflight-cli.mjs show --project DIR --draft ID
  node src/material-preflight-cli.mjs add --project DIR --draft ID [--files JSON_ARRAY_FILE] [--urls JSON_ARRAY_FILE --approve-public-fetch]
  node src/material-preflight-cli.mjs primary|remove|reconcile --project DIR --draft ID --item ID
  node src/material-preflight-cli.mjs retry --project DIR --draft ID [--items JSON_ARRAY_FILE] --approve-public-fetch
  node src/material-preflight-cli.mjs repair-file --project DIR --draft ID --item ID --file LOCAL_FILE
  node src/material-preflight-cli.mjs repair-url --project DIR --draft ID --item ID --url HTTPS_URL --approve-public-fetch
  node src/material-preflight-cli.mjs preview --project DIR --draft ID --item ID [--page NUMBER]
  node src/material-preflight-cli.mjs freeze --project DIR --draft ID
  node src/material-preflight-cli.mjs serve --project DIR [--port NUMBER]
  node src/material-preflight-cli.mjs example --project NEW_DIR
Mutations may include --revision NUMBER; otherwise the latest saved revision is read first.
Supported attachments: PDF, UTF-8 TXT / Markdown / CSV / JSON (CSV and JSON are read as original text).
Freeze returns sourceManifestSha256 for the existing research-cli run submit --manifest contract.
example creates a synthetic PDF + Markdown + CSV and an unrequested public-link entry in a new fixture Project.
Public fetch is only attempted when explicitly approved; successful entries are never fetched again in this draft.
`;

export async function createMaterialPreflightExample(projectDir){
  projectDir=resolve(projectDir);
  await mkdir(projectDir,{mode:0o700});
  await createResearchProject({directory:projectDir,config:{schemaVersion:'research-project@1',
    gateway:{mode:'fixture',provider:'fixture',protocol:'fixture@1',model:'material-preflight-example'},capabilities:['report','pdf']}});
  const inputs=join(projectDir,'example-inputs');await mkdir(inputs,{mode:0o700});
  const source=JSON.parse(await readFile(new URL('../fixtures/local-pdf.json',import.meta.url),'utf8'));
  await writeFile(join(inputs,'synthetic-report.pdf'),Buffer.from(source.documents.text.base64,'base64'),{mode:0o600});
  await writeFile(join(inputs,'research-notes.md'),'# 合成研究资料\n\n这是一组虚构 ETF 资料，全部数字仅用于演示。\n\n基金甲费用 0.20%，基金乙费用 0.35%。\n',{mode:0o600});
  await writeFile(join(inputs,'synthetic-data.csv'),'fund,expense_ratio\nSYNTHETIC_A,0.20%\nSYNTHETIC_B,0.35%\n',{mode:0o600});
  await writeFile(join(inputs,'urls.json'),JSON.stringify(['https://example.com/'])+'\n',{mode:0o600});
  let state=await createMaterialPreflight({projectDir}),store=await openMaterialPreflight({projectDir,id:state.id});
  state=await store.addLocalFiles({expectedRevision:state.revision,files:['synthetic-report.pdf','research-notes.md','synthetic-data.csv'].map(name=>join(inputs,name))});
  state=await store.addUrls({expectedRevision:state.revision,urls:['https://example.com/'],approvePublicFetch:false});
  return {...state,example:true,projectDirectory:projectDir,notice:'本地三项为合成资料。网页尚未发出请求，可在预检页面明确读取或移除。'};
}

export async function runMaterialPreflightCli(args,{stdout=process.stdout,stderr=process.stderr}={}){
  let server;
  try{
    if(args.length===1&&['--help','help'].includes(args[0])){stdout.write(MATERIAL_PREFLIGHT_HELP);return 0;}
    const [action,...rest]=args;
    const optionsByAction={create:['project'],list:['project'],show:['project','draft'],add:['project','draft','files','urls','approve-public-fetch','revision'],
      primary:['project','draft','item','revision'],remove:['project','draft','item','revision'],reconcile:['project','draft','item','revision'],
      retry:['project','draft','items','approve-public-fetch','revision'],'repair-file':['project','draft','item','file','revision'],
      'repair-url':['project','draft','item','url','approve-public-fetch','revision'],preview:['project','draft','item','page'],
      freeze:['project','draft','revision'],serve:['project','port'],example:['project']};
    const keys=optionsByAction[action];if(!keys)throw new Error('PREFLIGHT_ARGUMENTS');
    const {values,tokens}=parseArgs({args:rest,options:Object.fromEntries(keys.map(key=>[key,{type:key==='approve-public-fetch'?'boolean':'string'}])),tokens:true});
    if(!values.project||new Set(tokens.map(token=>token.name)).size!==tokens.length)throw new Error('PREFLIGHT_ARGUMENTS');
    const projectDir=resolve(values.project);let result;
    if(action==='serve'){
      if(values.port!==undefined&&!/^\d+$/.test(values.port))throw new Error('PREFLIGHT_ARGUMENTS');
      server=await startMaterialPreflightServer({projectDir,port:Number(values.port??0)});
      stdout.write(JSON.stringify({origin:server.origin,url:server.origin+'/materials',projectDirectory:projectDir})+'\n');
      await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});return 0;
    }
    if(action==='example')result=await createMaterialPreflightExample(projectDir);
    else if(action==='create')result=await createMaterialPreflight({projectDir});
    else if(action==='list')result=await listMaterialPreflights({projectDir});
    else{
      if(!values.draft)throw new Error('PREFLIGHT_ARGUMENTS');
      const store=await openMaterialPreflight({projectDir,id:values.draft});let current=await store.read();
      if(values.revision!==undefined&&!/^[1-9]\d*$/.test(values.revision))throw new Error('PREFLIGHT_ARGUMENTS');
      const expectedRevision=values.revision===undefined?current.revision:Number(values.revision),itemId=values.item;
      if(['primary','remove','reconcile','repair-file','repair-url','preview'].includes(action)&&!itemId)throw new Error('PREFLIGHT_ARGUMENTS');
      if(action==='show')result=current;
      else if(action==='add'){
        if(!values.files&&!values.urls)throw new Error('PREFLIGHT_ARGUMENTS');
        if(values.files)current=await store.addLocalFiles({expectedRevision,files:await readProjectJson(values.files,65536)});
        if(values.urls)current=await store.addUrls({expectedRevision:values.files?current.revision:expectedRevision,urls:await readProjectJson(values.urls,65536),approvePublicFetch:values['approve-public-fetch']===true});
        result=current;
      }else if(action==='primary')result=await store.markPrimary({expectedRevision,itemId});
      else if(action==='remove')result=await store.remove({expectedRevision,itemId});
      else if(action==='reconcile')result=await store.reconcile({expectedRevision,itemId});
      else if(action==='retry')result=await store.retryFailed({expectedRevision,itemIds:values.items?await readProjectJson(values.items,65536):undefined,approvePublicFetch:values['approve-public-fetch']===true});
      else if(action==='repair-file')result=await store.repairFile({expectedRevision,itemId,...await readSelectedProjectFile({file:values.file})});
      else if(action==='repair-url')result=await store.repairUrl({expectedRevision,itemId,url:values.url,approvePublicFetch:values['approve-public-fetch']===true});
      else if(action==='preview')result=await store.preview({itemId,page:Number(values.page??1)});
      else if(action==='freeze'){
        result=await store.freeze({expectedRevision});result={...result,sourceManifestSha256:result.frozen.manifestSha256,
          next:'Use the existing research-cli.mjs run submit --project DIR --run ID --question TEXT_FILE --manifest '+result.frozen.manifestSha256+'. Existing Project capabilities and live approvals still apply.'};
      }
    }
    stdout.write(JSON.stringify(result,null,2)+'\n');return 0;
  }catch(error){const code=typeof error.code==='string'&&/^[A-Z][A-Z0-9_]{1,80}$/.test(error.code)?error.code:/^PREFLIGHT_[A-Z_]+$/.test(error.message)?error.message:'PREFLIGHT_COMMAND_FAILED';stderr.write(code+'\n');return 1;}
  finally{await server?.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)process.exitCode=await runMaterialPreflightCli(process.argv.slice(2));
