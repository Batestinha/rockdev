import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,expect,it,vi} from 'vitest';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {ClimbingNative} from '../src/rockdev/climbing-native.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {RockdevTopoWorkflowService} from '../src/rockdev/topo-workflow-service.js';
import {SOURCE_IMPORT_ACTOR,SourceTopoFeed,SourceTopoImporter,sourceImportAccess} from '../src/rockdev/source-topo-importer.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const migration=()=>readFile(new URL('../../../db/migrations/412_source_topo_roped_bindings.sql',import.meta.url),'utf8');
const base=(id:string,kind:ClimbingRecord['kind'],parentId:string)=>ClimbingRecordSchema.parse({id,kind,parentId,
 revision:1,name:'Owner '+kind,description:'',visibility:'PUBLIC',stage:'DEVELOPMENT_STARTED',generated:false,
 spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
 sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});

describe.skipIf(!file)('source topo bindings for every native climb kind',()=>{
 it.each(['PROBLEM','ROUTE','PITCH'] as const)('admits and attaches %s after backfill, preserving aliases and no-op rows',async(kind)=>{
  await discoveryDatabaseFixture(file!,async(owner,pool)=>{
   const sourceId=randomUUID(),parent=randomUUID(),id=randomUUID(),alias=randomUUID(),actor=randomUUID();
   await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'source-roped-binding-fixture',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
   await owner.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
   const parentKind=kind==='PROBLEM'?'BOULDER':kind==='ROUTE'?'CLIFF':'ROUTE';
   const place=parentKind==='BOULDER'?base(parent,parentKind,randomUUID()):ropedCreationRecord(parent,parentKind,randomUUID(),'Photo owner');
   const climb=kind==='PROBLEM'?base(id,kind,parent):ropedCreationRecord(id,kind,parent,'Source climb');
   climb.sources=[{sourceId,subjectId:'source-climb'}];
   for(const record of [place,climb])await owner.query('INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,1,true,$2,$3)',[record.id,record.id===id?[alias]:[],JSON.stringify(record)]);
   expect((await owner.query('SELECT id FROM rockdev.climbing_problem_bindings WHERE canonical_id=$1 ORDER BY id',[id])).rows.map(r=>r.id)).toEqual([id,alias].sort());
   // Model records replicated before this migration. Repair references without
   // issuing a no-op UPDATE against every cache row and its native triggers.
   await owner.query('DELETE FROM rockdev.climbing_problem_bindings WHERE canonical_id=$1',[id]);
   const cache=(await owner.query('SELECT xmin::text version FROM rockdev.climbing_cache WHERE id=$1',[id])).rows;
   await owner.query(await migration());
   expect((await owner.query('SELECT id FROM rockdev.climbing_problem_bindings WHERE canonical_id=$1 ORDER BY id',[id])).rows.map(r=>r.id)).toEqual([id,alias].sort());
   const bindings=(await owner.query('SELECT id,ctid::text version FROM rockdev.climbing_problem_bindings WHERE canonical_id=$1 ORDER BY id',[id])).rows;
   await owner.query(await migration());
   expect((await owner.query('SELECT id,ctid::text version FROM rockdev.climbing_problem_bindings WHERE canonical_id=$1 ORDER BY id',[id])).rows).toEqual(bindings);
   expect((await owner.query('SELECT xmin::text version FROM rockdev.climbing_cache WHERE id=$1',[id])).rows).toEqual(cache);
   const image=Buffer.from('Source route photo'),sha=createHash('sha256').update(image).digest('hex');
   await owner.query(`INSERT INTO rockdev.source_topo_inbox(sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes)
    VALUES(1,$1,$2,$3,747,528,7,'Source photo',$4,$5)`,[sourceId,randomUUID(),sha,JSON.stringify([{sourceSubjectId:'source-climb',label:'1',points:[{x:.2,y:.9},{x:.3,y:.1}]}]),image]);
   await owner.query('SET LOCAL ROLE rockdev_api');
   const feed=new SourceTopoFeed(pool,'https://fixture.invalid','fixture');await feed.admit();await feed.admit();
   expect((await pool.query('SELECT source_problem_id FROM rockdev.source_topo_import_lines')).rows).toEqual([{source_problem_id:id}]);
   const gateway:RockdevMediaGateway={authorizeUpload:async()=>({uploadUrl:'https://media.example/upload',uploadMethod:'PUT',requiredHeaders:{}}),
    finalizeUpload:async()=>({objectKey:'sha256/'+sha.slice(0,2)+'/'+sha,sha256:sha,byteSize:image.length,mimeType:'image/jpeg',
     width:747,height:528,canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
    authorizeRead:async()=>({url:'https://media.example/read',expiresAt:new Date(Date.now()+60000).toISOString()})};
   const photos=new RockdevPhotoService(pool,sourceImportAccess({check:async()=>({allowed:false})}) as never,gateway,undefined,
    new ClimbingNative(pool,{} as ClimbingClient,undefined,SOURCE_IMPORT_ACTOR));
   const importer=new SourceTopoImporter(pool,photos,new RockdevTopoWorkflowService(pool,photos,gateway),{controlOrigin:'http://media-gateway:59090',rockdevOrigin:'https://rockdev.example'});
   const upload=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(null,{status:204}));
   try{await importer.tick();await importer.tick();}finally{upload.mockRestore();}
   expect((await pool.query(`SELECT line.canonical_problem_id,line.created_by,i.boulder_id FROM rockdev.source_topo_import_lines l
    JOIN rockdev.topo_lines line ON line.id=l.line_id JOIN rockdev.source_topo_imports i ON i.id=l.import_id`)).rows)
    .toEqual([{canonical_problem_id:id,created_by:SOURCE_IMPORT_ACTOR,boulder_id:parent}]);
  });
 });
});
