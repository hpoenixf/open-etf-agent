import {createOwnerPortfolioTool} from './owner-portfolio-snapshot.mjs';
import {createOwnerPortfolioScenarioTool} from './portfolio-scenarios.mjs';
import {renderPortfolioScenarioHtml,renderPortfolioScenarioCsv} from './portfolio-scenario-export.mjs';

const route='/api/owner/portfolio/overview';

function reply(res,status,value) {
  res.writeHead(status,{'content-type':'application/json; charset=utf-8',
    'cache-control':'no-store, private','vary':'Cookie','x-content-type-options':'nosniff',
    'cross-origin-resource-policy':'same-origin'});
  res.end(JSON.stringify(value));
}

function ownerAuthorization(resolveSession) {
  return async req=>{
    const session=await resolveSession(req);
    return session?.kind==='owner'&&session?.portfolioAccess===true?'owner':null;
  };
}

// Install behind the real host session resolver. The resolver must use
// authenticated server state and the intended workspace, not role headers.
export function createOwnerPortfolioHttp({resolveSession,snapshotFile,origin,now,maxAgeDays}) {
  if (typeof resolveSession!=='function'||typeof origin!=='string'||new URL(origin).origin!==origin||
      !origin.startsWith('https:')) throw new TypeError('Trusted session resolver and origin required');
  const read=createOwnerPortfolioTool({authorize:ownerAuthorization(resolveSession),snapshotFile,now,maxAgeDays});
  return async function ownerPortfolioHttp(req,res) {
    if(req.url?.split('?')[0]!==route)return false;
    if(req.url!==route){reply(res,400,{status:'invalid-request'});return true;}
    if(req.method!=='GET'){res.setHeader('allow','GET');reply(res,405,{status:'invalid-request'});return true;}
    if((req.headers.origin!==undefined&&req.headers.origin!==origin)||
        (req.headers['sec-fetch-site']!==undefined&&!['same-origin','none'].includes(req.headers['sec-fetch-site']))){
      reply(res,403,{status:'denied'});return true;
    }
    const value=await read(req);
    reply(res,value.status==='denied'?403:value.status==='unavailable'?503:200,value);
    return true;
  };
}

// Optional listener-free extension of the same owner adapter. The host fixes
// every source path and resolves the intended owner/workspace. A client may
// supply numerical scenarios only, never a principal, path or account import.
export function createOwnerPortfolioScenarioHttp({resolveSession,snapshotFile,compositionFile,riskFactorsFile,origin}) {
  if(typeof resolveSession!=='function'||typeof origin!=='string'||new URL(origin).origin!==origin||
    !origin.startsWith('https:'))throw new TypeError('Trusted session resolver and origin required');
  const authorize=ownerAuthorization(resolveSession);
  const allowed=new WeakSet();
  const read=createOwnerPortfolioScenarioTool({authorize:context=>allowed.has(context)?'owner':null,
    snapshotFile,compositionFile,riskFactorsFile});
  const scenarioRoute='/api/owner/portfolio/scenarios';
  return async function ownerPortfolioScenarioHttp(req,res) {
    if(req.url?.split('?')[0]!==scenarioRoute)return false;
    const url=new URL(req.url,origin),format=url.searchParams.get('format')??'json';
    if([...url.searchParams].some(([key])=>key!=='format')||url.searchParams.getAll('format').length>1||
      !['json','html','csv'].includes(format)){reply(res,400,{status:'invalid-request'});return true;}
    if(req.method!=='POST'){res.setHeader('allow','POST');reply(res,405,{status:'invalid-request'});return true;}
    if((req.headers.origin!==undefined&&req.headers.origin!==origin)||
      (req.headers['sec-fetch-site']!==undefined&&!['same-origin','none'].includes(req.headers['sec-fetch-site']))){
      reply(res,403,{status:'denied'});return true;
    }
    try {if(await authorize(req)!=='owner'){reply(res,403,{status:'denied'});return true;}}
    catch {reply(res,403,{status:'denied'});return true;}
    if(req.headers['content-type']?.split(';',1)[0].trim()!=='application/json'){
      reply(res,415,{status:'invalid-request'});return true;
    }
    let input;
    try {
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>32768)throw new Error('INPUT_TOO_LARGE');chunks.push(chunk);}
      input=JSON.parse(Buffer.concat(chunks));
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).join(',')!=='scenarios')throw new Error('INVALID_INPUT');
    } catch {reply(res,400,{status:'invalid-request'});return true;}
    try {
      allowed.add(req);
      const result=await read(req,input.scenarios);
      if(result.status!=='available') {reply(res,result.status==='denied'?403:503,result);return true;}
      const report=result.report;
      if(format==='json'){reply(res,200,report);return true;}
      res.writeHead(200,{'content-type':format==='html'?'text/html; charset=utf-8':'text/csv; charset=utf-8',
        'content-disposition':'attachment; filename="portfolio-scenarios.'+format+'"',
        'cache-control':'no-store, private','vary':'Cookie','x-content-type-options':'nosniff',
        'cross-origin-resource-policy':'same-origin'});
      res.end(format==='html'?renderPortfolioScenarioHtml(report):renderPortfolioScenarioCsv(report));
      return true;
    } catch(error) {
      reply(res,error.code==='INVALID_PORTFOLIO_SCENARIOS'?400:503,{status:error.code==='INVALID_PORTFOLIO_SCENARIOS'?'invalid-request':'unavailable'});
      return true;
    } finally {allowed.delete(req);}
  };
}
