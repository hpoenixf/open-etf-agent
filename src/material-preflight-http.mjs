import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {inspectResearchProject} from './research-project.mjs';
import {createMaterialPreflight, listMaterialPreflights, openMaterialPreflight} from './material-preflight.mjs';

const base='/api/material-preflights';
const pathPattern=/^\/api\/material-preflights\/(p[a-f0-9]{32})(?:\/(files|urls|remove|primary|retry|repair-file|repair-url|reconcile|freeze|preview))?$/;
const assets=new Map([['/materials',['material-preflight.html','text/html']],
  ['/material-preflight.mjs',['material-preflight.mjs','text/javascript']],['/material-preflight.css',['material-preflight.css','text/css']]]);
const fail=code=>{throw Object.assign(new Error(code),{code});};
const quote=value=>"'"+String(value).replaceAll("'","'\\''")+"'";
const exact=(value,required,optional=[])=>value&&typeof value==='object'&&!Array.isArray(value)&&
  required.every(key=>Object.hasOwn(value,key))&&Object.keys(value).every(key=>[...required,...optional].includes(key));
async function inputFor(req,max=12582912){
  if(req.headers['content-type']?.split(';',1)[0].trim()!=='application/json'||req.headers['content-encoding']!==undefined)fail('PREFLIGHT_JSON_REQUIRED');
  if(Number(req.headers['content-length'])>max)fail('PREFLIGHT_INPUT_TOO_LARGE');
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>max)fail('PREFLIGHT_INPUT_TOO_LARGE');chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks));}catch{fail('PREFLIGHT_INVALID_JSON');}
}
function upload(value){
  if(!exact(value,['name','base64'])||typeof value.base64!=='string'||value.base64.length>1398104)fail('PREFLIGHT_FILE_INVALID');
  const bytes=Buffer.from(value.base64,'base64');
  if(bytes.toString('base64')!==value.base64)fail('PREFLIGHT_FILE_INVALID');
  return {name:value.name,bytes};
}
function commandFor(projectDir,value,project){
  if(value.status!=='frozen')return value;
  const approval=project.config.gateway.mode==='live'?' --approve-provider --approve-data --approve-cost':'';
  return {...value,runCommand:'node src/research-cli.mjs run submit --project '+quote(projectDir)+
    ' --run '+quote('preflight-'+value.id.slice(1,17))+' --question /absolute/question.txt --manifest '+value.frozen.manifestSha256+approval,
    runCommandNotice:'先将研究问题保存为 UTF-8 文件并替换 --question 路径。此命令沿用当前 Project 配置，仅提交普通 Run；不会自动执行模型或创建定时任务。'+
      (project.config.gateway.mode==='fixture'?' 当前为合成演练 Project，实际执行需使用已有 fixture gateway 的宿主。':' Live Run 仍需原有提供方、资料和费用授权。')};
}

// Mount only after the existing host resolves its authenticated Project. The
// standalone CLI uses the same loopback/origin rules as the existing local GUI.
// No request may provide project paths, transport implementations or principals.
export function createMaterialPreflightHttp({projectDir,origin}) {
  if(typeof projectDir!=='string'||!projectDir||!(typeof origin==='string'||typeof origin==='function'))throw new TypeError('Trusted Project and origin required');
  const currentOrigin=()=>typeof origin==='function'?origin():origin;
  return async function materialPreflightHttp(req,res){
    const url=new URL(req.url,'http://local.invalid'),match=pathPattern.exec(url.pathname),asset=assets.get(url.pathname);
    if(!asset&&url.pathname!==base&&!match)return false;
    const headers={'cache-control':'no-store, private','x-content-type-options':'nosniff','referrer-policy':'no-referrer',
      'cross-origin-resource-policy':'same-origin',
      'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"};
    const send=(status,value,type='application/json; charset=utf-8')=>{
      const bytes=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value));
      res.writeHead(status,{...headers,'content-type':type,'content-length':bytes.length});res.end(req.method==='HEAD'?undefined:bytes);
    };
    try{
      const expected=currentOrigin();
      if(!expected||req.headers.host!==new URL(expected).host||req.headers.origin&&req.headers.origin!==expected||
        req.method==='POST'&&(req.headers.origin!==expected||req.headers['sec-fetch-site']==='cross-site')){
        send(403,{error:'PREFLIGHT_ORIGIN_REQUIRED'});return true;
      }
      if(!['GET','HEAD','POST'].includes(req.method)){send(405,{error:'METHOD_NOT_ALLOWED'});return true;}
      if(asset){
        if(req.method==='POST'){send(405,{error:'METHOD_NOT_ALLOWED'});return true;}
        send(200,await readFile(new URL('./gui/'+asset[0],import.meta.url)),asset[1]+'; charset=utf-8');return true;
      }
      const project=await inspectResearchProject({projectDir});
      if(url.pathname===base){
        if(req.method==='POST'){
          if(!exact(await inputFor(req,1024),[]))fail('PREFLIGHT_INVALID_INPUT');
          send(201,await createMaterialPreflight({projectDir}));
        }else send(200,{projectId:project.projectId,projectDirectory:projectDir,drafts:await listMaterialPreflights({projectDir})});
        return true;
      }
      const [,id,action]=match,store=await openMaterialPreflight({projectDir,id});
      if(req.method!=='POST'){
        if(action==='preview'){
          if([...url.searchParams.keys()].some(key=>!['itemId','page'].includes(key))||url.searchParams.getAll('itemId').length!==1||url.searchParams.getAll('page').length>1)fail('PREFLIGHT_INVALID_INPUT');
          send(200,await store.preview({itemId:url.searchParams.get('itemId'),page:Number(url.searchParams.get('page')??1)}));
        }else if(!action)send(200,commandFor(projectDir,await store.read(),project));
        else send(405,{error:'METHOD_NOT_ALLOWED'});
        return true;
      }
      const input=await inputFor(req,action==='files'||action==='repair-file'?12582912:16384);
      if(!Number.isInteger(input?.expectedRevision)||input.expectedRevision<1)fail('PREFLIGHT_INVALID_INPUT');
      let value;
      if(action==='files'&&exact(input,['expectedRevision','files'])&&Array.isArray(input.files)&&input.files.length<=8)
        value=await store.addFiles({expectedRevision:input.expectedRevision,files:input.files.map(upload)});
      else if(action==='urls'&&exact(input,['expectedRevision','urls','approvePublicFetch']))value=await store.addUrls(input);
      else if(action==='remove'&&exact(input,['expectedRevision','itemId']))value=await store.remove(input);
      else if(action==='primary'&&exact(input,['expectedRevision','itemId']))value=await store.markPrimary(input);
      else if(action==='retry'&&exact(input,['expectedRevision','approvePublicFetch'],['itemIds']))value=await store.retryFailed(input);
      else if(action==='repair-file'&&exact(input,['expectedRevision','itemId','file']))value=await store.repairFile({expectedRevision:input.expectedRevision,itemId:input.itemId,...upload(input.file)});
      else if(action==='repair-url'&&exact(input,['expectedRevision','itemId','url','approvePublicFetch']))value=await store.repairUrl(input);
      else if(action==='reconcile'&&exact(input,['expectedRevision','itemId']))value=await store.reconcile(input);
      else if(action==='freeze'&&exact(input,['expectedRevision']))value=await store.freeze(input);
      else fail('PREFLIGHT_INVALID_INPUT');
      send(200,commandFor(projectDir,value,project));return true;
    }catch(error){
      const code=typeof error.code==='string'&&/^[A-Z][A-Z0-9_]{1,80}$/.test(error.code)?error.code:'PREFLIGHT_FAILED';
      const status=code==='ENOENT'||code==='PREFLIGHT_ITEM_NOT_FOUND'?404:/CONFLICT|BUSY|FROZEN|NOT_READY|UNKNOWN|RETRY_FAILED_ONLY/.test(code)?409:
        code.includes('TOO_LARGE')?413:/INVALID|REQUIRED|DUPLICATE|UNSUPPORTED|LIMIT|PDF_/.test(code)?422:500;
      if(!res.headersSent&&!res.destroyed)send(status,{error:code});return true;
    }
  };
}

export async function startMaterialPreflightServer({projectDir,port=0}) {
  if(!Number.isInteger(port)||port<0||port>65535)fail('PREFLIGHT_PORT_INVALID');
  await inspectResearchProject({projectDir});
  let origin;
  const handle=createMaterialPreflightHttp({projectDir,origin:()=>origin});
  const server=createServer((req,res)=>{
    if(req.url==='/')req.url='/materials';
    handle(req,res).then(handled=>{if(!handled&&!res.headersSent)res.writeHead(404).end();})
      .catch(()=>{if(!res.headersSent)res.writeHead(500).end();});
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  origin='http://127.0.0.1:'+server.address().port;
  return {origin,server,close:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
