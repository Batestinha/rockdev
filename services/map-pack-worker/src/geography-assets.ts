import {GeographyClient} from '@topomare/geography-client';
import {constants} from 'node:fs';
import {open,lstat,rename,chmod,unlink} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {digestNationalPackFile} from './portable-v5.js';
export class GeographyAssetPending extends Error {}
export async function retainedGeographyAsset(client:GeographyClient,asset:{sha256:string;byteSize:number},path:(part:string)=>string,admit:(bytes:number)=>Promise<unknown>){
  if(!/^[a-f0-9]{64}$/u.test(asset.sha256)||!Number.isSafeInteger(asset.byteSize)||asset.byteSize<1||asset.byteSize>16*1024**3)throw Error('Geographic asset exceeds pack bounds');
  const ready=path('asset-'+asset.sha256),partial=path('asset-'+asset.sha256+'-download');
  const stat=await lstat(ready).catch(error=>{if(error.code==='ENOENT')return undefined;throw error;});
  if(stat){if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==asset.byteSize||(stat.mode&0o222)!==0)throw Error('Verified geographic staging changed');return ready;}
  const fd=await open(partial,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
  try{const stat=await fd.stat();if(!stat.isFile()||stat.size>asset.byteSize)throw Error('Invalid geographic staging');let offset=stat.size,remaining=64*1024**2;
    while(offset<asset.byteSize&&remaining>0){const length=Math.min(asset.byteSize-offset,16*1024**2,remaining),end=offset+length-1;await admit(length);
      const response=await client.response('/v1/assets/'+asset.sha256,undefined,undefined,{range:`bytes=${offset}-${end}`});
      if(response.status!==206||response.headers.get('content-range')!==`bytes ${offset}-${end}/${asset.byteSize}`||response.headers.get('x-artifact-sha256')!==asset.sha256){await response.body?.cancel();throw Error('Geographic range binding changed');}
      const bytes=await client.bytes(response,length);
      if(bytes.length!==length||createHash('sha256').update(bytes).digest('hex')!==response.headers.get('x-content-sha256'))throw Error('Geographic range checksum changed');
      let written=0;while(written<bytes.length){const n=(await fd.write(bytes,written,bytes.length-written,offset+written)).bytesWritten;if(!n)throw Error('Geographic staging write stalled');written+=n;}
      offset+=length;remaining-=length;
    }
    await fd.sync();if(offset<asset.byteSize)throw new GeographyAssetPending('Geographic download checkpoint saved');
  }finally{await fd.close();}
  const digest=await digestNationalPackFile(partial,16*1024**3,2*1024**2);
  if(digest.sha256!==asset.sha256||digest.byteSize!==asset.byteSize){await unlink(partial);throw Error('Geographic asset checksum changed');}
  await chmod(partial,0o400);await rename(partial,ready);return ready;
}
