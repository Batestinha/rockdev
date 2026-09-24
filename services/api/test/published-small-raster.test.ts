import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {zxyToTileId} from 'pmtiles';
import {describe,it,expect} from 'vitest';
import {MapPublicationReceiptSchema,type DiscoveryArtifact} from '@topomare/rockdev-contracts';
import {PublishedRasterReader} from '../../../packages/map-delivery/src/published.js';

function varints(values:number[]){const bytes:number[]=[];for(let n of values){while(n>=128){bytes.push(n%128+128);n=Math.floor(n/128);}bytes.push(n);}return Buffer.from(bytes);}
async function fixture(root:string,corrupt=false,maxZoom=19){
  const png=await sharp({create:{width:256,height:256,channels:4,background:{r:12,g:34,b:56,alpha:1}}}).png().toBuffer();
  const source='a'.repeat(64),raster='b'.repeat(64),core=[0,0,512,512];
  const metadata=Buffer.from(JSON.stringify({name:'COVERAGE',source,raster,core,encoding:'DISPLAY_RGBA',derivation:'DISCOVERY_MAP_NATIVE_V1'}));
  const directory=varints([1,zxyToTileId(13,4096,4096),1,png.length,1]);
  const header=Buffer.alloc(127);header.write('PMTiles');header[7]=3;
  for(const [offset,value] of [[8,127],[16,directory.length],[24,corrupt?999999:127+directory.length],[32,metadata.length],
    [40,127+directory.length+metadata.length],[48,0],[56,127+directory.length+metadata.length],[64,png.length],[72,1],[80,1],[88,1]] as const)
    header.writeBigUInt64LE(BigInt(value),offset);
  header[96]=1;header[97]=1;header[98]=1;header[99]=2;header[100]=13;header[101]=maxZoom;header[118]=13;
  const bytes=Buffer.concat([header,directory,metadata,png]);
  const sha=createHash('sha256').update(bytes).digest('hex'),path=join(root,sha);
  await writeFile(path,bytes);
  const artifact:DiscoveryArtifact={key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:bytes.length,mediaType:'application/vnd.pmtiles'};
  const product={kind:'COVERAGE' as const,display:artifact,minimumZoom:13,maximumZoom:maxZoom,resolutionMetres:.5};
  const receipt=MapPublicationReceiptSchema.parse({schemaVersion:1,contract:'topomare.rockdev.map-publication.v1',status:'CHECKPOINT',checkpoint:artifact,
    scanJobId:randomUUID(),sourceSha256:source,rasterSha256:raster,derivation:'DISCOVERY_MAP_NATIVE_V1',modality:'LIDAR',coreBounds:core,
    footprint:{type:'Polygon',coordinates:[[[0,0],[1,0],[1,1],[0,1],[0,0]]]},validCorePixels:512**2,totalCorePixels:512**2,
    products:[product],imageDigest:`sha256:${'c'.repeat(64)}`,resources:{wallSeconds:1,peakRssMiB:10,cpuThreads:1}});
  return {path,artifact,product,receipt,reader:new PublishedRasterReader(async()=>path)};
}
describe('small retained raster archives',()=>{
  it('verifies source binding and renders a valid archive smaller than the PMTiles header prefetch',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-small-map-'));
    try{
      const f=await fixture(root);expect(f.artifact.byteSize).toBeLessThan(16384);
      await f.reader.verifyProduct(f.receipt,f.product);
      const pixels=await f.reader.pixels({revision:'1',receipt:f.receipt,manifest:{},source_sha256:f.receipt.sourceSha256,native_resolution:.5},'COVERAGE',13,4096,4096,false);
      expect(pixels?.length).toBe(256*256*4);expect([...pixels!.subarray(0,4)]).toEqual([12,34,56,255]);
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it('still rejects an archive whose declared section is outside the retained file',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-invalid-map-'));
    try{const f=await fixture(root,true);await expect(f.reader.verifyProduct(f.receipt,f.product)).rejects.toThrow('Map archive section exceeds its bound');}
    finally{await rm(root,{recursive:true,force:true});}
  });
  it('still rejects a truncated retained archive',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-truncated-map-'));
    try{const f=await fixture(root);await writeFile(f.path,Buffer.alloc(127));await expect(f.reader.verifyProduct(f.receipt,f.product)).rejects.toThrow('Incomplete map archive');}
    finally{await rm(root,{recursive:true,force:true});}
  });
  it('uses parent pixels above a map native zoom and child pixels below it',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-local-scale-'));
    try{
      const f=await fixture(root,false,13);
      const up=await f.reader.artifactPixels(f.artifact,14,8192,8192);
      expect([...up!.subarray(0,4)]).toEqual([12,34,56,255]);
      const down=await f.reader.artifactPixels(f.artifact,12,2048,2048);
      expect([...down!.subarray(0,4)]).toEqual([12,34,56,255]);
      expect([...down!.subarray((128*256+128)*4,(128*256+128)*4+4)]).toEqual([0,0,0,0]);
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
