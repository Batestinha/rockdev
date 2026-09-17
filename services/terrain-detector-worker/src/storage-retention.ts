import {lstat,readdir,unlink,rmdir,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {StorageScratchManifestSchema,StorageScratchQueueSchema,type StorageScratchManifest} from '@topomare/rockdev-contracts';
import {z} from 'zod';
const missing=(e:unknown)=>(e as NodeJS.ErrnoException).code==='ENOENT';
async function checkedRoot(root:string,key:string) {
  if(!/^discovery\/jobs\/[a-f0-9]{64}$/u.test(key))throw Error('Invalid scratch directory');
  if(await realpath(root)!==resolve(root))throw Error('Scratch root must not contain symlinks');
  let path=resolve(root);
  for(const part of key.split('/')){path=join(path,part);const stat=await lstat(path).catch(e=>{if(!missing(e))throw e;return undefined;});
    if(stat&&(!stat.isDirectory()||stat.isSymbolicLink()))throw Error('Scratch directory must not contain symlinks');}
  return path;
}
export async function scratchManifest(root:string,key:string):Promise<StorageScratchManifest> {
  const base=await checkedRoot(root,key),files:StorageScratchManifest['files']=[],directories:string[]=[],pending=[''];
  while(pending.length){const relative=pending.pop()!,path=join(base,relative);
    const entries=await readdir(path,{withFileTypes:true}).catch(e=>{if(!missing(e))throw e;return [];});
    for(const entry of entries){const p=relative?`${relative}/${entry.name}`:entry.name,stat=await lstat(join(base,p));
      if(stat.isSymbolicLink()||(!stat.isFile()&&!stat.isDirectory()))throw Error('Unsafe scratch object');
      if(stat.isDirectory()){directories.push(p);pending.push(p);}else files.push({path:p,device:stat.dev,inode:stat.ino,size:stat.size,modified:stat.mtimeMs,blocks:stat.blocks});
      if(files.length+directories.length>10000)throw Error('Scratch manifest exceeds its bound');}
  }
  files.sort((a,b)=>a.path.localeCompare(b.path));directories.sort();return StorageScratchManifestSchema.parse({files,directories});
}
export async function removeScratch(root:string,key:string,raw:StorageScratchManifest) {
  const manifest=StorageScratchManifestSchema.parse(raw),base=await checkedRoot(root,key);
  // Validate the complete tree before removing any file. Changed or unexpected
  // objects stop cleanup, and a retry accepts only missing previously approved files.
  const current=await scratchManifest(root,key),approved=new Map(manifest.files.map(f=>[f.path,f]));
  for(const f of current.files){const old=approved.get(f.path);if(!old||f.device!==old.device||f.inode!==old.inode||f.size!==old.size||f.modified!==old.modified)throw Error('Scratch changed after authorization');}
  if(current.directories.some(d=>!manifest.directories.includes(d)))throw Error('Scratch directories changed after authorization');
  let removedFiles=0,reclaimedBytes=0,missingFiles=0;
  for(const f of manifest.files){const path=join(base,f.path),stat=await lstat(path).catch(e=>{if(!missing(e))throw e;return undefined;});
    if(!stat){missingFiles++;continue;}
    if(!stat.isFile()||stat.isSymbolicLink()||stat.dev!==f.device||stat.ino!==f.inode||stat.size!==f.size||stat.mtimeMs!==f.modified)throw Error('Scratch file changed during removal');
    await unlink(path);removedFiles++;if(stat.nlink===1)reclaimedBytes+=stat.blocks*512;
  }
  for(const directory of [...manifest.directories].sort((a,b)=>b.split('/').length-a.split('/').length))await rmdir(join(base,directory)).catch(e=>{if(!missing(e))throw e;});
  await rmdir(base).catch(e=>{if(!missing(e))throw e;});
  return {removedFiles,reclaimedBytes,missingFiles};
}
export async function cleanScratch(root:string,api:(action:string,body:unknown)=>Promise<unknown>,jobId?:string) {
  const work=StorageScratchQueueSchema.parse(await api('retention-work',jobId?{jobId}:{}));
  let reclaimedBytes=0;
  for(const job of work.jobs){const key=`discovery/jobs/${job.jobKey}`,manifest=job.authorized?.manifest??await scratchManifest(root,key);
    const authorization=job.authorized??z.object({operationId:z.string().uuid()}).strict().parse(await api('retention-authorize',{jobId:job.jobId,manifest}));
    const receipt=await removeScratch(root,key,manifest);await api('retention-removed',{operationId:authorization.operationId,...receipt});reclaimedBytes+=receipt.reclaimedBytes;
  }
  return {jobs:work.jobs.length,reclaimedBytes};
}
