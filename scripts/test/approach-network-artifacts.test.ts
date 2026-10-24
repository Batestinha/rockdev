import {createHash} from 'node:crypto';
import {chmod,mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,expect,it} from 'vitest';
import {ApproachNetworkShardSchema,canonicalJson,snapApproach,type ApproachNetworkShard} from '@topomare/rockdev-contracts';
import {buildApproachNetworkArtifacts} from '../approach-network-artifacts.js';
import {BuildReceiptSchema,verifyApproachNetworkRegistration} from '../register-approach-network.js';
const sha=(bytes:string)=>createHash('sha256').update(bytes).digest('hex');
describe('immutable original-node pedestrian network artifacts',()=>{
  it('accepts a bounded national receipt above 2 GiB and rejects oversized inventories',()=>{
    const receipt={schemaVersion:1,algorithm:'ORIGINAL_OSM_NODE_PEDESTRIAN_V1',releaseId:'national-test',
      manifestSha256:'a'.repeat(64),sourceSha256:'b'.repeat(64),sourceExportReceiptSha256:'c'.repeat(64),
      shardCount:4000,totalByteSize:3*1024**3};
    expect(BuildReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(()=>BuildReceiptSchema.parse({...receipt,totalByteSize:8*1024**3+1})).toThrow();
    expect(()=>BuildReceiptSchema.parse({...receipt,shardCount:20_001})).toThrow();
  });
  it('pins source and shard bytes, retains paved-road junctions across geographic seams, and rejects replacement',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-network-test-')),sourceRoot=join(root,'source'),mapStoreRoot=join(root,'maps');
    try{
      await mkdir(sourceRoot);await mkdir(mapStoreRoot);
      const feature=(way:string,nodes:string[],coordinates:number[][],extra={})=>({type:'Feature',
        properties:{'@id':`way/${way}`,'@nodes':nodes,highway:'residential',...extra},geometry:{type:'LineString',coordinates}});
      const text=[feature('1',['10','11','12'],[[-8.6,40.01],[-8.5625,40.01],[-8.52,40.01]]),
        feature('2',['11','13'],[[-8.5625,40.01],[-8.5625,40.03]],{'oneway:foot':'yes',
          '@version':4,'@tags':{highway:'residential','oneway:foot':'yes',lit:'yes'}}),
        feature('3',['90','91'],[[-8.59,40],[-8.59,40.04]],{bridge:'yes'}),
        feature('4',['98','99'],[[-8.6,40.015],[-8.52,40.015]],{access:'private'})].map(x=>JSON.stringify(x)+'\n').join('');
      const expectedSourceSha256='a'.repeat(64);
      await writeFile(join(sourceRoot,'-35_160.geojsonseq'),text);
      const sourceReceipt={schemaVersion:2,containsOriginalNodes:true,inputSha256:expectedSourceSha256,
        sourceSnapshot:'2026-09-01T00:00:00Z',shards:[{fileName:'-35_160.geojsonseq',bounds:[-8.75,40,-8.5,40.25],
          byteSize:Buffer.byteLength(text),sha256:sha(text)}]};
      await writeFile(join(sourceRoot,'receipt.json'),JSON.stringify(sourceReceipt));
      const {manifest,receipt}=await buildApproachNetworkArtifacts({sourceRoot,mapStoreRoot,expectedSourceSha256});
      expect(receipt.manifestSha256).toBe(sha(canonicalJson(manifest)));
      const reviewed={schemaVersion:1,contract:'topomare.rockdev.approach-network-registration.v1',
        id:'00000000-0000-4000-8000-000000000001',actorUserId:'00000000-0000-4000-8000-000000000002',
        sourceCommit:'b'.repeat(40),sourceTree:'c'.repeat(40),releaseId:manifest.releaseId,manifestSha256:receipt.manifestSha256,
        sourceSha256:expectedSourceSha256,buildReceiptSha256:sha(await readFile(join(mapStoreRoot,'approach-network',manifest.releaseId,'build-receipt.json'),'utf8')),
        selectForAuthoring:false,expectedPreviousReleaseId:null,reason:'Review original-node network without enabling the editor'};
      expect((await verifyApproachNetworkRegistration(mapStoreRoot,reviewed)).manifest).toEqual(manifest);
      await expect(verifyApproachNetworkRegistration(mapStoreRoot,{...reviewed,activateSharedApproaches:true})).rejects.toThrow('reviewed compatibility receipt');
      await expect(verifyApproachNetworkRegistration(mapStoreRoot,{...reviewed,sourceSha256:'d'.repeat(64)})).rejects.toThrow('reviewed source');
      await expect(verifyApproachNetworkRegistration(mapStoreRoot,{...reviewed,buildReceiptSha256:'e'.repeat(64)})).rejects.toThrow('build receipt');
      expect(manifest.source.license).toBe('ODbL-1.0');
      const shards:ApproachNetworkShard[]=[];
      for(const descriptor of manifest.shards){
        const bytes=await readFile(join(mapStoreRoot,descriptor.path),'utf8');
        expect(sha(bytes)).toBe(descriptor.sha256);expect(Buffer.byteLength(bytes)).toBe(descriptor.byteSize);
        shards.push(ApproachNetworkShardSchema.parse(JSON.parse(bytes)));
      }
      const edges=shards.flatMap(s=>s.edges);expect(edges.some(e=>e.wayId==='4')).toBe(false);
      expect(edges.find(e=>e.wayId==='2')?.tags).toEqual({highway:'residential','oneway:foot':'yes'});
      expect(edges.filter(e=>e.edgeId==='osm-way-1-0-1').length).toBeGreaterThan(1);
      const result=snapApproach(shards,[[-8.6,40.01],[-8.5625,40.03]],1);
      expect(result.steps.map(e=>e.edgeId)).toEqual(['osm-way-1-0-1','osm-way-2-0-1']);
      expect(()=>snapApproach(shards,[[-8.59,40],[-8.6,40.01]],1)).toThrow('connected');
      const lastShard=manifest.shards.at(-1)!,lastPath=join(mapStoreRoot,lastShard.path),retained=await readFile(lastPath,'utf8');
      await chmod(lastPath,0o640);
      await writeFile(lastPath,retained.replace('residential','residentialx'));
      await expect(verifyApproachNetworkRegistration(mapStoreRoot,reviewed)).rejects.toThrow('immutable size');
      await writeFile(lastPath,retained);
      await chmod(lastPath,0o440);
      await expect(buildApproachNetworkArtifacts({sourceRoot,mapStoreRoot,expectedSourceSha256})).rejects.toMatchObject({code:'EEXIST'});
      await expect(buildApproachNetworkArtifacts({sourceRoot,mapStoreRoot,expectedSourceSha256:'b'.repeat(64)})).rejects.toThrow('reviewed source');
      await writeFile(join(sourceRoot,'receipt.json'),JSON.stringify({...sourceReceipt,schemaVersion:1}));
      await expect(buildApproachNetworkArtifacts({sourceRoot,mapStoreRoot,expectedSourceSha256})).rejects.toThrow();
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
