import {it,expect} from 'vitest';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {GeographyClient} from '@topomare/geography-client';
import {retainedGeographyAsset} from './geography-assets.js';
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
it('resumes an exact frozen asset and reuses only fully verified staging',async()=>{
  const root=await mkdtemp(join(tmpdir(),'geography-pack-'));console.info(JSON.stringify({testDirectoryCreated:root}));
  try{const full=Buffer.from('retained geographic bytes'),hash=sha(full),path=(part:string)=>join(root,part+'.part');let reads=0;
    await writeFile(path('asset-'+hash+'-download'),full.subarray(0,7));
    const client=new GeographyClient('https://rockexplorer:8443','c'.repeat(48),async(input,init)=>{
      reads++;expect(String(input)).toBe('https://rockexplorer:8443/v1/assets/'+hash);expect(new Headers(init?.headers).get('range')).toBe(`bytes=7-${full.length-1}`);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer '+'c'.repeat(48));
      const bytes=full.subarray(7);return new Response(bytes,{status:206,headers:{'content-range':`bytes 7-${full.length-1}/${full.length}`,'x-artifact-sha256':hash,'x-content-sha256':sha(bytes)}});
    });
    const asset={sha256:hash,byteSize:full.length},result=await retainedGeographyAsset(client,asset,path,async()=>{});
    expect(await readFile(result)).toEqual(full);expect(await retainedGeographyAsset(client,asset,path,async()=>{})).toBe(result);expect(reads).toBe(1);
  }finally{await rm(root,{recursive:true,force:true});}
});
it('rejects a corrupted range before it can become complete staging',async()=>{
  const root=await mkdtemp(join(tmpdir(),'geography-pack-'));console.info(JSON.stringify({testDirectoryCreated:root}));
  try{const full=Buffer.from('abc'),hash=sha(full),path=(part:string)=>join(root,part+'.part');
    const client=new GeographyClient('https://rockexplorer:8443','c'.repeat(48),async()=>new Response('bad',{status:206,headers:{'content-range':'bytes 0-2/3','x-artifact-sha256':hash,'x-content-sha256':hash}}));
    await expect(retainedGeographyAsset(client,{sha256:hash,byteSize:3},path,async()=>{})).rejects.toThrow(/integrity/);
    await expect(readFile(path('asset-'+hash))).rejects.toThrow();
  }finally{await rm(root,{recursive:true,force:true});}
});
