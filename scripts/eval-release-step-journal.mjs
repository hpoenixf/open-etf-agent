
import {constants} from 'node:fs';
import * as native from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
const hex=/^[a-f0-9]{64}$/u;
const cid=/^f1314-owner-(?:0[1-9]|10)$/u;
const missed=e=>e?.code==='ENOENT';
const need=(v,msg)=>{if(!v)throw Error(msg);};
export function createPrivateReleaseJournal(root, {fs=native,uid=process.getuid?.()}={}) {
  need(typeof root==='string'&&isAbsolute(root)&&resolve(root)===root&&
    !/(^|\/)tmp(\/|$)/u.test(root)&&Number.isSafeInteger(uid),'PRIVATE_JOURNAL_ROOT_REQUIRED');
  const modeOk=(st)=>st.uid===uid&&(st.mode&0o077)===0;
  async function dir(p){const st=await fs.lstat(p);need(st.isDirectory()&&!st.isSymbolicLink()&&modeOk(st),'UNSAFE_RELEASE_JOURNAL');return st;}
  async function readJSON(path) {
    let h;
    try{
      h=await fs.open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const s=await h.stat();
      need(s.isFile()&&modeOk(s)&&s.size>0&&s.size<=16384,'UNSAFE_RELEASE_RECORD');
      const bytes=await h.readFile();need(bytes.length===s.size,'RELEASE_RECORD_DRIFT');
      return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));
    }catch(e){if(missed(e))return null;throw e;}
    finally{await h?.close();}
  }
  async function sync(path){
    const file=await fs.open(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try{await file.sync();}finally{await file.close();}
  }
  async function put(path,value){
    const file=await fs.open(path,'wx',0o600);
    try{await file.writeFile(JSON.stringify(value)+'\n');await file.sync();}
    finally{await file.close();}
  }
  function paths(context,caseId){
    need(typeof context?.executionIdentity==='string'&&hex.test(context.executionIdentity)&&
      typeof caseId==='string'&&cid.test(caseId),'RELEASE_JOURNAL_SCOPE_REFUSED');
    const cohort=join(root,context.executionIdentity);
    return [cohort,join(cohort,caseId)];
  }
  function ensureClaim(claim,ctx,caseId){
    need(claim?.context===ctx.executionIdentity&&claim.caseId===caseId&&
      Number.isSafeInteger(claim.startedAt)&&claim.startedAt>0,'RELEASE_CLAIM_BINDING_REFUSED');
  }
  return Object.freeze({
    async read(ctx,caseId){
      const [cohort,slot]=paths(ctx,caseId);await dir(root);
      let st;
      try{await dir(cohort);st=await dir(slot);}catch(e){if(missed(e))return null;throw e;}
      const claim=await readJSON(join(slot,'claim.json'));
      if(claim===null){
        const orphanAt=Math.max(1,Math.floor(st.mtimeMs));
        return {context:ctx.executionIdentity,caseId,startedAt:orphanAt,result:null};
      }
      ensureClaim(claim,ctx,caseId);
      return {...claim,result:await readJSON(join(slot,'outcome.json'))};
    },
    async reserve(ctx,caseId,startedAt){
      const [cohort,slot]=paths(ctx,caseId);await dir(root);
      try{await fs.mkdir(cohort,{mode:0o700});await sync(root);}
      catch(e){if(e?.code!=='EEXIST')throw e;}
      await dir(cohort);
      const ticket={context:ctx.executionIdentity,caseId,startedAt};
      ensureClaim(ticket,ctx,caseId);
      try{await fs.mkdir(slot,{mode:0o700});}
      catch(e){if(e?.code!=='EEXIST')throw e;await dir(slot);return {...ticket,durable:true,created:false};}
      // fsync both the exclusive slot and its parent before reporting a durable claim.
      await put(join(slot,'claim.json'),ticket);
      await sync(slot);await sync(cohort);
      return {...ticket,durable:true,created:true};
    },
    async settle(ctx,caseId,outcome){
      const [cohort,slot]=paths(ctx,caseId);await dir(root);await dir(cohort);await dir(slot);
      ensureClaim(await readJSON(join(slot,'claim.json')),ctx,caseId);
      need(outcome?.context===ctx.executionIdentity&&outcome.caseId===caseId&&
        ['success','failure','unknown'].includes(outcome.status),'RELEASE_OUTCOME_BINDING_REFUSED');
      await put(join(slot,'outcome.json'),outcome);await sync(slot);await sync(cohort);
    }
  });
}
