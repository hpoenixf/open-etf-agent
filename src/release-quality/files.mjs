import {createHash} from 'node:crypto';
import {constants,lstat,open,readdir,mkdir,writeFile,readFile,realpath} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';

export const fail=code=>{throw new Error(code);};
export const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']'
  :value&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}':JSON.stringify(value);
export const sha=value=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:canonical(value)).digest('hex');
export const gitBlob=data=>createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex');
export const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const validPath=value=>typeof value==='string'&&value.length<300&&!value.startsWith('/')&&value.split('/').every(x=>x&&x!=='.'&&x!=='..'&&!x.includes('\\')&&!/[\u0000-\u001f]/.test(x));
export async function safeDirectory(path) {
  path=resolve(path);const st=await lstat(path);
  if(!st.isDirectory()||st.isSymbolicLink()||await realpath(path)!==path)fail('QUALITY_UNSAFE_DIRECTORY');return path;
}
export async function bytes(path,max=32*1024*1024) {
  await safeDirectory(dirname(path));
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{const st=await file.stat();if(!st.isFile()||st.size>max)fail('QUALITY_UNSAFE_FILE');
    const data=await file.readFile();if(data.length!==st.size||data.length>max)fail('QUALITY_CHANGED_FILE');return data;
  }finally{await file.close();}
}
export const json=async(path,max)=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await bytes(path,max)));
export async function freshDirectory(path) {
  path=resolve(path);await safeDirectory(dirname(path));await mkdir(path,{mode:0o700});return safeDirectory(path);
}
export async function put(root,path,data) {
  if(!validPath(path))fail('QUALITY_INVALID_PATH');
  const target=join(root,path);await mkdir(dirname(target),{recursive:true,mode:0o700});await safeDirectory(dirname(target));
  const handle=await open(target,'wx',0o600);try{await handle.writeFile(data);await handle.sync();}finally{await handle.close();}
}
export async function listFiles(directory,{maxFiles=4096,maxBytes=128*1024*1024}={}) {
  directory=await safeDirectory(directory);let total=0;const files=[];
  async function visit(relative){
    const dir=relative?join(directory,relative):directory;
    for(const name of (await readdir(dir)).sort()){
      const path=relative?relative+'/'+name:name;if(!validPath(path))fail('QUALITY_INVALID_PATH');
      const stat=await lstat(join(directory,path));
      if(stat.isSymbolicLink())fail('QUALITY_SYMLINK_REJECTED');
      if(stat.isDirectory()){await visit(path);continue;}
      if(!stat.isFile()||files.length>=maxFiles||(total+=stat.size)>maxBytes)fail('QUALITY_ARTIFACT_LIMIT');
      const data=await bytes(join(directory,path));files.push({path,sha256:sha(data),bytes:data.length});
    }
  }
  await visit('');return files;
}
export async function copyVerifiedFiles(source,destination,files,prefix='') {
  for(const entry of files){
    const data=await bytes(join(source,entry.path));if(data.length!==entry.bytes||sha(data)!==entry.sha256)fail('QUALITY_SOURCE_CHANGED');
    await put(destination,prefix+entry.path,data);
  }
}
