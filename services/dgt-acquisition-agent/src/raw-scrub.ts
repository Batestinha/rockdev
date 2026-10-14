import {constants} from 'node:fs';
import {open,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {RawScrubWorkSchema,RawScrubResultSchema} from '@topomare/rockdev-contracts';
import {rawIdentity,sameRawIdentity} from '@topomare/rockdev-contracts/native-file';
/** Resumable chunk scrub, only during otherwise idle acquisition. It reads at
 * most 256 MiB per admission and at most 1 MiB/s. Quarantine preserves evidence. */
export async function scrubRaw(root:string,input:unknown,stop:()=>boolean){
 const work=RawScrubWorkSchema.parse(input),r=work.record;
 const path=join(root,'objects','sha256',r.sha256.slice(0,2),r.sha256);
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 let nextChunk=work.nextChunk,corrupt=false;
 try{
  corrupt=!sameRawIdentity(rawIdentity(await handle.stat({bigint:true})),r.identity);
  const buffer=Buffer.alloc(1024**2);
  for(;!corrupt&&nextChunk<Math.min(work.nextChunk+4,r.chunks.length);nextChunk++){
   if(stop())break;
   const hash=createHash('sha256'),end=Math.min(r.byteSize,(nextChunk+1)*r.chunkBytes);
   let offset=nextChunk*r.chunkBytes;
   for(;offset<end;){
    if(stop())break;
    const started=performance.now(),length=Math.min(buffer.length,end-offset);
    const {bytesRead}=await handle.read(buffer,0,length,offset);
    if(bytesRead!==length){corrupt=true;break;}
    hash.update(buffer.subarray(0,length));offset+=length;
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,1000*length/buffer.length-(performance.now()-started))));
   }
   if(offset!==end)break;
   if(hash.digest('hex')!==r.chunks[nextChunk]){corrupt=true;break;}
  }
  if(!sameRawIdentity(rawIdentity(await handle.stat({bigint:true})),r.identity))corrupt=true;
 }finally{await handle.close();}
 if(corrupt){
  const quarantine=join(root,'quarantine');await mkdir(quarantine,{recursive:true,mode:0o700});
  await rename(path,join(quarantine,r.sha256+'.'+work.leaseId));
 }
 return RawScrubResultSchema.parse({contract:'topomare.rockdev.raw-scrub-result.v1',leaseId:work.leaseId,
  sha256:r.sha256,nextChunk,outcome:corrupt?'CORRUPT':nextChunk===r.chunks.length?'VERIFIED':'CHECKPOINT'});
}
