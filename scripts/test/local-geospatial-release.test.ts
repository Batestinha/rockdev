import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {describe,it,expect} from 'vitest';
import {completeGeologyActivationSets,installLocalCartaArtifacts,LocalGeospatialOperationSchema} from '../local-geospatial-release-operator.js';
describe('image-contained local carta installation',()=>{
  it('replays immutable bytes and rejects altered installed evidence',async()=>{
    const root=await mkdtemp(join(tmpdir(),'local-carta-install-'));
    try{
      const bytes=Buffer.from('Retained synthetic PDF evidence'),sha256=createHash('sha256').update(bytes).digest('hex');
      const artifact={key:`discovery/artifacts/sha256/${sha256.slice(0,2)}/${sha256}`,sha256,byteSize:bytes.length,mediaType:'application/pdf'};
      const packet={schemaVersion:1,contract:'topomare.rockdev.local-cartas.v1',id:'4c1d8ce0-23dd-4dd4-a0ec-a624493e8d12',manifestSha256:'a'.repeat(64),createdAt:'2026-09-20T00:00:00Z',
        derivation:'LNEG_SHEET_DIGEST_V1',status:'DOCUMENTS',rankingAllowed:false,exclusionAllowed:false,regions:[],sheets:[{
          code:'38-B',title:'Fixture',edition:'1994',year:1994,sourcePage:'https://example.invalid/carta',status:'DOCUMENTS',legend:[],
          footprint:null,alignmentErrorMetres:null,tiles:null,diagnostics:[],originals:[{kind:'PDF',artifact,
            url:'https://example.invalid/carta.pdf',acquiredAt:'2026-09-20T00:00:00Z',attribution:'Fixture'}]}]};
      const source=join(root,'bundle/store',artifact.key),targetRoot=join(root,'target');
      await mkdir(dirname(source),{recursive:true});await mkdir(targetRoot);await writeFile(source,bytes,{mode:0o400});
      expect(await installLocalCartaArtifacts(join(root,'bundle'),targetRoot,packet)).toEqual({artifacts:1,installed:1});
      expect(await readFile(join(targetRoot,artifact.key))).toEqual(bytes);
      expect(await installLocalCartaArtifacts(join(root,'bundle'),targetRoot,packet)).toEqual({artifacts:1,installed:0});
      await rm(join(targetRoot,artifact.key));await writeFile(join(targetRoot,artifact.key),Buffer.alloc(bytes.length));
      await expect(installLocalCartaArtifacts(join(root,'bundle'),targetRoot,packet)).rejects.toThrow(/checksum/);
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it('rejects traversal and human UUID attribution in the owner release command',()=>{
    const packet={schemaVersion:1,contract:'topomare.rockdev.local-geospatial-release-operation.v1',
      id:'4c1d8ce0-23dd-4dd4-a0ec-a624493e8d12',releaseId:'fixture',sourceCommit:'a'.repeat(40),sourceTree:'b'.repeat(40),
      command:{action:'IMPORT',boundaries:[],geology:[{file:'geology/cgp50k-001.json',sha256:'d'.repeat(64)}],carta:{file:'releases/carta.json',sha256:'c'.repeat(64)}}};
    const parsed=LocalGeospatialOperationSchema.safeParse(packet);expect(parsed.success).toBe(true);
    expect(LocalGeospatialOperationSchema.parse({...packet,command:{...packet.command,geology:undefined}}).command).toMatchObject({geology:[]});
    expect(LocalGeospatialOperationSchema.safeParse({...packet,actorUserId:packet.id}).success).toBe(false);
    expect(LocalGeospatialOperationSchema.safeParse({...packet,command:{...packet.command,carta:{...packet.command.carta,file:'releases/../carta.json'}}}).success).toBe(false);
  });
  it('bounds dense preview batches independently of their repetition count',()=>{
    const base={schemaVersion:1,contract:'topomare.rockdev.local-geospatial-release-operation.v1' as const,
      id:'4c1d8ce0-23dd-4dd4-a0ec-a624493e8d12',releaseId:'dense-preview',sourceCommit:'a'.repeat(40),sourceTree:'b'.repeat(40)};
    expect(LocalGeospatialOperationSchema.parse({...base,command:{action:'ADVANCE_PREVIEW',batches:100}}).command)
      .toMatchObject({cellsPerBatch:64});
    expect(LocalGeospatialOperationSchema.parse({...base,command:{action:'ADVANCE_PREVIEW',batches:100,cellsPerBatch:16}}).command)
      .toMatchObject({cellsPerBatch:16});
    expect(()=>LocalGeospatialOperationSchema.parse({...base,command:{action:'ADVANCE_PREVIEW',batches:100,cellsPerBatch:257}})).toThrow();
    expect(LocalGeospatialOperationSchema.parse({...base,command:{action:'ABANDON_PREVIEW',revision:2,reason:'Superseded by a faster compiler'}}).command)
      .toMatchObject({action:'ABANDON_PREVIEW',revision:2});
  });
  it('accepts an audited scanning resume without human attribution',()=>{
    const base={schemaVersion:1,contract:'topomare.rockdev.local-geospatial-release-operation.v1' as const,
      id:'4c1d8ce0-23dd-4dd4-a0ec-a624493e8d12',releaseId:'resume-progression',sourceCommit:'a'.repeat(40),sourceTree:'b'.repeat(40)};
    expect(LocalGeospatialOperationSchema.parse({...base,command:{action:'RESUME',
      requestId:'613ecb14-41f4-4fb5-8c1e-0c0c97ae47d5',expectedGeneration:1}}).command).toMatchObject({action:'RESUME',expectedGeneration:1});
    expect(LocalGeospatialOperationSchema.safeParse({...base,command:{action:'RESUME',
      requestId:'613ecb14-41f4-4fb5-8c1e-0c0c97ae47d5',expectedGeneration:1,actorUserId:base.id}}).success).toBe(false);
  });
  it('requires every packet before replacing an active geology product',()=>{
    const packet=(part:number)=>({snapshotId:`part-${part}`,sourceId:`source-${part}`,sourceVersion:'v1',sourceSha256:'a'.repeat(64),
      metadata:{sourceUrl:'https://example.test/layer',metadataUrl:'https://example.test/metadata',scaleDenominator:50000,
        license:'CC-BY-4.0',attribution:'Fixture',acquiredAt:'2026-09-21T00:00:00Z',bounds:[-9,38,-8,39] as [number,number,number,number],
        pageReceipts:[{url:'https://example.test/page',sha256:'b'.repeat(64),byteSize:1}],productId:'lneg-cgp50k',
        activationScope:'PRODUCT_COMPLETE',activationSetId:'c'.repeat(64),activationSetSize:2},units:[]});
    expect(()=>completeGeologyActivationSets([packet(1)])).toThrow(/missing packets/);
    expect(completeGeologyActivationSets([packet(1),packet(2)]).get('lneg-cgp50k')?.snapshotIds).toEqual(['part-1','part-2']);
    expect(()=>completeGeologyActivationSets([packet(1),{...packet(2),metadata:{...packet(2).metadata,activationSetId:'d'.repeat(64)}}])).toThrow(/mixes activation sets/);
    expect(()=>completeGeologyActivationSets([packet(1),{...packet(2),sourceId:'source-1'}])).toThrow(/repeats a source/);
  });
});
