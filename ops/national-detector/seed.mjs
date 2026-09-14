import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,mkdir,link,unlink,readdir,statfs} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?`[${v.map(canonical).join(',')}]`:`{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
const digest=v=>createHash('sha256').update(canonical(v)).digest('hex');
async function file(path,expected,copy) {
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try {
    const before=await h.stat();if(!before.isFile()||before.size!==expected.byteSize)throw new Error('seed file size differs from the reviewed inventory');
    const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(8*1024**2);let offset=0;
    while(offset<before.size){const {bytesRead}=await h.read(buffer,0,Math.min(buffer.length,before.size-offset),offset);
      if(!bytesRead)throw new Error('seed input changed while reading');const data=buffer.subarray(0,bytesRead);hash.update(data);if(copy)await copy.writeFile(data);offset+=bytesRead;}
    const after=await h.stat();if(before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||hash.digest('hex')!==expected.sha256)throw new Error('seed checksum differs from the reviewed inventory');
  }finally{await h.close();}
}
async function privateDirectory(path) {
  const h=await open(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{const s=await h.stat();
    if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077)!==0)throw new Error('national seed destination must be owner-private');
  }finally{await h.close();}
}
async function usage(roots) {
  let n=0,bytes=0;const pending=[...roots];while(pending.length){const path=pending.pop();let entries;
    try{entries=await readdir(path,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')continue;throw e;}
    for(const e of entries){if(e.name==='national-cache')continue;if(++n>1000000)throw new Error('geodata inventory exceeds its bound');
      const next=join(path,e.name);if(e.isDirectory())pending.push(next);else if(e.isFile()){const h=await open(next,constants.O_RDONLY|constants.O_NOFOLLOW);try{bytes+=(await h.stat()).size;}finally{await h.close();}}
      else throw new Error('geodata inventory contains an unsafe entry');}
  }return bytes;
}
export async function installNationalSeed(source,output,expectedSha) {
  if(!/^[a-f0-9]{64}$/.test(expectedSha)||[source,output].some(p=>!p.startsWith('/')||resolve(p)!==p||p==='/'))throw new Error('explicit bounded seed paths and checksum are required');
  const handle=await open(join(source,'seed.json'),constants.O_RDONLY|constants.O_NOFOLLOW);let manifest;
  try{if((await handle.stat()).size>8*1024**2)throw new Error('seed manifest exceeds its bound');manifest=JSON.parse(await handle.readFile('utf8'));}finally{await handle.close();}
  if(manifest.schemaVersion!==1||manifest.contract!=='topomare.rockdev.national-data-seed.v1'||digest(manifest)!==expectedSha||!Array.isArray(manifest.files)||manifest.files.length<1||manifest.files.length>10000)throw new Error('seed manifest identity differs');
  const seen=new Set();let incoming=0;
  for(const f of manifest.files){if(typeof f.path!=='string'||!/^national\/[A-Za-z0-9_./-]{1,300}$/.test(f.path)||f.path.split('/').some(p=>!p||p==='.'||p==='..')||seen.has(f.path)||!Number.isSafeInteger(f.byteSize)||f.byteSize<1||f.byteSize>2*1024**3||!/^[a-f0-9]{64}$/.test(f.sha256))throw new Error('seed inventory is not bounded and unique');seen.add(f.path);incoming+=f.byteSize;}
  await privateDirectory(output);const disk=await statfs(output);
  if(incoming+await usage([output,'/map-data','/var/lib/rockdev-dgt-acquisition'])>512*1024**3||disk.bavail*disk.bsize-incoming<disk.blocks*disk.bsize*.2)throw new Error('national seed cannot preserve the managed storage budget');
  const ensure=async(relative)=>{let path=output;for(const part of relative.split('/')){path=join(path,part);await mkdir(path,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});await privateDirectory(path);}};
  for(const f of manifest.files){await ensure(dirname(f.path));const destination=join(output,f.path);
    try{await file(destination,f);continue;}catch(e){if(e.code!=='ENOENT')throw e;}
    const partial=destination+'.seed-partial';
    // An incomplete unpublished copy is disposable. Never overwrite a published name.
    try{const h=await open(partial,constants.O_RDONLY|constants.O_NOFOLLOW);try{const s=await h.stat();if(!s.isFile()||s.uid!==process.getuid())throw new Error('unsafe seed partial');}finally{await h.close();}await unlink(partial);}catch(e){if(e.code!=='ENOENT')throw e;}
    const out=await open(partial,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o400);
    try{await file(join(source,f.path),f,out);await out.sync();}finally{await out.close();}
    try{await link(partial,destination);}catch(e){if(e.code!=='EEXIST')throw e;await file(destination,f);}
    await unlink(partial);const directory=await open(dirname(destination),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await directory.sync();}finally{await directory.close();}
  }
  await ensure('national/bootstrap');const receiptPath=join(output,'national/bootstrap',`seed-${expectedSha}.json`);
  const receipt={schemaVersion:1,manifestSha256:expectedSha,files:manifest.files.length,byteSize:incoming};
  const bytes=Buffer.from(canonical(receipt)),binding={byteSize:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  try{await file(receiptPath,binding);return receipt;}catch(e){if(e.code!=='ENOENT')throw e;}
  const partial=receiptPath+'.seed-partial';
  try{const h=await open(partial,constants.O_RDONLY|constants.O_NOFOLLOW);try{if(!(await h.stat()).isFile())throw new Error('unsafe receipt staging path');}finally{await h.close();}await unlink(partial);}catch(e){if(e.code!=='ENOENT')throw e;}
  const h=await open(partial,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o400);
  try{await h.writeFile(bytes);await h.sync();}finally{await h.close();}
  try{await link(partial,receiptPath);}catch(e){if(e.code!=='EEXIST')throw e;await file(receiptPath,binding);}
  await unlink(partial);const directory=await open(dirname(receiptPath),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await directory.sync();}finally{await directory.close();}
  return receipt;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv.length!==5)throw new Error('usage: seed.mjs /absolute/seed /absolute/output MANIFEST_SHA256');
  console.log(JSON.stringify(await installNationalSeed(process.argv[2],process.argv[3],process.argv[4])));
}
