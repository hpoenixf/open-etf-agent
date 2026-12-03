const error = (status,name)=>Response.json({error:name},{status,headers:{'cache-control':'no-store'}});
const ok = (value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store'}});
const route = /^\/api\/owner\/memories(?:\/([0-9a-f-]{36})(?:\/(source|revisions))?)?$/i;
const allowed = new Set(['GET','POST','PATCH','DELETE']);
async function payload(request) {
 const reader=request.body?.getReader();
 if(!reader)throw new TypeError();
 const chunks=[];let size=0;
 try {
  for(;;){
   const {done,value}=await reader.read();if(done)break;
   size+=value.byteLength;if(size>12288)throw new TypeError();
   chunks.push(value);
  }
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  if(!value || typeof value!=='object' || Array.isArray(value))throw new TypeError();
  return value;
 } catch(e){void reader.cancel().catch(()=>{});throw e;}
}
export function createOwnerMemoryHandler({trustedOrigin,resolveSession,store}) {
 if(!/^https?:\/\//.test(trustedOrigin) || new URL(trustedOrigin).origin!==trustedOrigin ||
    typeof resolveSession!=='function' || !store)throw new TypeError('Invalid memory route');
 return async request=>{
  const url=new URL(request.url), match=route.exec(url.pathname);
  if(!match)return null;
  try {
   const session=await resolveSession(request);
   if(session?.role!=='owner'||typeof session.workspaceId!=='string'||!session.workspaceId)
    return error(404,'NOT_FOUND');
   if(url.search)return error(400,'BAD_REQUEST');
   const id=match[1], detail=match[2], method=request.method;
   if(!allowed.has(method) || detail&&method!=='GET' || (method!=='GET' && (method==='POST')===!!id))
    return error(405,'METHOD_NOT_ALLOWED');
   const w=session.workspaceId;
   if(method==='GET') {
    if(!id)return ok({memories:await store.list(w)});
    if(detail==='source'){const source=await store.source(w,id);return source?ok(source):error(404,'NOT_FOUND');}
    if(detail==='revisions'){
     if(!await store.get(w,id))return error(404,'NOT_FOUND');
     return ok({revisions:await store.history(w,id)});
    }
    const row=await store.get(w,id); return row?ok(row):error(404,'NOT_FOUND');
   }
   if(request.headers.get('origin')!==trustedOrigin)return error(403,'ORIGIN');
   if(request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json')
    return error(415,'CONTENT_TYPE');
   let p;
   try{p=await payload(request);}catch{return error(400,'BAD_REQUEST');}
   const keys=Object.keys(p).sort().join(',');
   if(method==='POST'&&keys==='body')return ok(await store.create(w,p.body),201);
   if(method==='PATCH'&&keys==='body,version'){
    const row=await store.update(w,id,p.version,p.body);
    return row?ok(row):error(409,'STALE_OR_MISSING');
   }
   if(method==='DELETE'&&keys==='version')
    return await store.remove(w,id,p.version)?new Response(null,{status:204,headers:{'cache-control':'no-store'}}):error(409,'STALE_OR_MISSING');
   return error(400,'BAD_REQUEST');
  } catch(e) {return e instanceof TypeError?error(400,'BAD_REQUEST'):error(503,'MEMORY_UNAVAILABLE');}
 };
}
