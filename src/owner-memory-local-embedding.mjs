import {createHash} from 'node:crypto';

export function bindOwnerMemoryLocalEmbedding(backend, profile) {
 const {model,manifestSha256,dimensions,maxTokens}=profile??{};
 if(typeof model!=='string'||!model||typeof manifestSha256!=='string'||!/^[a-f0-9]{64}$/.test(manifestSha256)||
    !Number.isSafeInteger(dimensions)||dimensions<1||dimensions>4096||
    !Number.isSafeInteger(maxTokens)||maxTokens<1||
    backend?.identity?.model!==model||backend?.identity?.manifestSha256!==manifestSha256||
    backend.maxTokens!==maxTokens||
    !['tokenize','encodeDocument','encodeQuery'].every(k=>typeof backend[k]==='function'))
   throw new TypeError('Invalid local embedding binding');
 let pending=Promise.resolve();
 const embed=(text,kind)=>{
  if(!['document','query'].includes(kind)||typeof text!=='string'||!text.trim()||
      Buffer.byteLength(text)>(kind==='query'?512:8192))return Promise.reject(new TypeError('Invalid embedding input'));
  const work=pending.then(async()=>{
   const input={text,kind,truncation:false};
   const token=await backend.tokenize(input);
   if(token?.truncated!==false||!Array.isArray(token.tokenIds)||!token.tokenIds.length||
      token.tokenIds.length>maxTokens||!token.tokenIds.every(x=>Number.isSafeInteger(x)&&x>=0))
     throw new Error('Invalid local memory tokens');
   const tokenIdsSha256=createHash('sha256').update(JSON.stringify(token.tokenIds)).digest('hex');
   const result=await backend[kind==='query'?'encodeQuery':'encodeDocument']({...input,tokenIds:token.tokenIds,tokenIdsSha256});
   if(result?.truncated!==false||result.tokenIdsSha256!==tokenIdsSha256||!Array.isArray(result.vector)||
      result.vector.length!==dimensions||!result.vector.every(Number.isFinite))throw new Error('Invalid local memory vector');
   return result.vector;
  });
  pending=work.catch(()=>{});
  return work;
 };
 return Object.freeze({embed,dimensions,embeddingSpace:'local-sha256:'+manifestSha256});
}
