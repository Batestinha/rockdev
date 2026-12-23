import {createHash,randomUUID} from "node:crypto";
import {readFile} from 'node:fs/promises';
import Fastify from 'fastify';
import sharp from 'sharp';
import {describe,expect,it,vi} from "vitest";
import type {PoolClient} from "pg";
import type {DatabasePool} from '../src/database.js';
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {SourceTopoFeed,SourceTopoImporter,SOURCE_IMPORT_ACTOR} from "../src/rockdev/source-topo-importer.js";
import {RockdevPhotoPolicyError} from "../src/rockdev/photo-service.js";
import {RockdevPhotoReplacementService} from '../src/rockdev/photo-replacement-service.js';
import {registerClimbingMediaProvider} from '../src/rockdev/climbing-media-provider.js';
import {MediaSnapshotProofSchema} from '@topomare/rockexplorer/climbing/media';
import {undrawnProblems} from "../src/rockdev/undrawn-problems.js";
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');

/** A boulder whose source photos are seeded as rows, the way earlier imports left them.
 * Only the importer's decisions are under test here: foreign keys and the drawing
 * provisioning shape are relaxed inside the fixture transaction, which rolls back. */
async function boulderWithCrops(owner:PoolClient,kind:'PROBLEM'|'ROUTE'='PROBLEM'){
  const sourceId=randomUUID(),boulder=randomUUID(),person=randomUUID();
  await owner.query("SET LOCAL session_replication_role=replica");
  await owner.query("ALTER TABLE rockdev.drawing_documents DROP CONSTRAINT rockdev_drawing_locked_background_contract, DROP CONSTRAINT rockdev_drawing_provisioning_shape");
  await owner.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
  const record=(id:string,kind:ClimbingRecord['kind'],parentId:string|null,subjectId?:string)=>ClimbingRecordSchema.parse({id,kind,parentId,
    revision:1,name:'Owner '+kind,description:'',visibility:'PUBLIC',stage:'DEVELOPMENT_STARTED',generated:false,
    spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
    sources:subjectId?[{sourceId,subjectId}]:[],characteristics:[],media:[],establishment:[],grade:null,
    sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
  const cache=async(r:ClimbingRecord)=>owner.query('INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,1,true,$2,$3)',[r.id,[r.id],JSON.stringify(r)]);
  await cache(record(boulder,kind==='ROUTE'?'CLIFF':'BOULDER',randomUUID()));
  await owner.query('INSERT INTO rockdev.climbing_media_bindings(id,canonical_id) VALUES($1::uuid,$2) ON CONFLICT DO NOTHING',[boulder,boulder]);
  const problems:string[]=[];
  for(const subject of ['s1','s2','s3']){const id=randomUUID();problems.push(id);await cache(record(id,kind,boulder,subject));}
  let code=100;
  /** A photo an import of this source put on the boulder, with the lines it drew. */
  const crop=async(image:Buffer,problemIds:string[],options:{state?:string;createdMinutesAgo?:number;provisional?:boolean}={})=>{
    const photo=randomUUID(),drawing=randomUUID(),importId=randomUUID();
    await owner.query(`INSERT INTO rockdev.source_topo_imports(id,boulder_id,source_id,source_page,citation,image_sha256,image_mime_type,image_width,image_height,
        image_bytes,upload_mutation_id,photo_id,state,created_at,completed_at,failure_code,provisional)
      VALUES($1,$2,$3,7,'Guide p7',$4,'image/jpeg',100,80,$5,$6,$7,$8,clock_timestamp()-make_interval(mins=>$9),clock_timestamp(),$10,$11)`,
      [importId,boulder,sourceId,sha(image),image,randomUUID(),photo,options.state??'APPLIED',options.createdMinutesAgo??10,
        options.state==='FAILED'?'agent_rejected_session_reset_conflict':null,options.provisional??false]);
    const submission=randomUUID();
    await owner.query(`INSERT INTO rockdev.photo_submissions(id,boulder_id,uploader_user_id,captured_at,source_kind,submitted_sha256,upload_intent_id)
      VALUES($1,$2,$3,clock_timestamp(),'DIRECT',$4,$5)`,[submission,boulder,person,sha(image),randomUUID()]);
    await owner.query(`INSERT INTO rockdev.media_blobs(object_key,sha256,byte_size,mime_type,width,height,verified_at)
      VALUES($1,$2,$3,'image/jpeg',100,80,clock_timestamp()) ON CONFLICT(sha256) DO NOTHING`,
      ['sha256/'+sha(image).slice(0,2)+'/'+sha(image),sha(image),image.length]);
    const blob=(await owner.query('SELECT id FROM rockdev.media_blobs WHERE sha256=$1',[sha(image)])).rows[0].id;
    await owner.query(`INSERT INTO rockdev.protected_photos(id,submission_id,uploader_user_id,blob_id,canonical_pixel_sha256,pixel_decoder_sha256)
      VALUES($1,$2,$3,$4,$5,$5)`,[photo,submission,person,blob,'c'.repeat(64)]);
    await owner.query(`INSERT INTO rockdev.drawing_documents(id,photo_id,session_alias,background_pixel_sha256,started_by,background_blob_id,
        provisioning_idempotency_key,bootstrap_contract,bootstrap_contract_sha256,expected_admin_description,expected_admin_description_sha256)
      VALUES($1,$2,$3,$4,$5,$6,$7,'{}'::jsonb,$4,'fixture',$4)`,
      [drawing,photo,'topo-'+randomUUID().replaceAll('-','').slice(0,19),'b'.repeat(64),person,randomUUID(),'provision:'+drawing]);
    const lines:string[]=[];
    for(const problem of problemIds){
      const stable=`R${String(++code).padStart(6,'0')}`;
      await owner.query(`INSERT INTO rockdev.topo_lines(id,drawing_document_id,stable_code,label,created_by,mutation_id,request_sha256,canonical_problem_id,description)
        VALUES($1::uuid,$2,$3,$3,$4,$5,$6,$7,'')`,[problem,drawing,stable,person,randomUUID(),'e'.repeat(64),problem]);
      // Like production: the import that drew the line holds its import line.
      const operation=randomUUID();
      await owner.query(`INSERT INTO rockdev.source_topo_import_lines(import_id,operation_id,batch_id,source_problem_id,source_label,markup,line_id)
        VALUES($1,$2,$3,$4,'1','{}'::jsonb,$5::uuid)`,[importId,operation,randomUUID(),problem,problem]);
      lines.push(problem);
    }
    return {photo,drawing,importId,lines,submission};
  };
  const inbox=async(sequence:number,image:Buffer,subjects:string[],provisional=false)=>owner.query(`INSERT INTO rockdev.source_topo_inbox(sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes,provisional)
    VALUES($1,$2,$3,$4,120,90,7,'Guide p7',$5,$6,$7)`,[sequence,sourceId,randomUUID(),sha(image),
    JSON.stringify(subjects.map((subject,index)=>({sourceSubjectId:subject,label:String(index+1),points:[{x:.2+index/10,y:.9},{x:.3+index/10,y:.1}]}))),image,provisional]);
  return {sourceId,boulder,problems,crop,inbox};
}

const decided=async(owner:PoolClient)=>(await owner.query("SELECT source_subject_id,outcome FROM rockdev.source_topo_inbox_lines ORDER BY source_subject_id")).rows;

describe.skipIf(!file)("source topo replacement across crops",()=>{
  it('does not mistake a pending replacement digest for the bytes of its source photo',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await boulderWithCrops(owner),image=Buffer.from('accepted cleaned photo');
      await f.crop(Buffer.from('original with printed routes'),[f.problems[0]!],{provisional:true});
      const feed=new SourceTopoFeed(pool,'https://fixture.invalid','fixture');
      await f.inbox(1,image,['s1']);await feed.admit();
      await f.inbox(2,image,['s1']);await feed.admit();
      expect((await owner.query('SELECT 1 FROM rockdev.source_topo_restyles')).rowCount).toBe(1);
      expect((await owner.query('SELECT 1 FROM rockdev.source_topo_inbox_lines WHERE sequence=2')).rowCount).toBe(0);
    });
  });

  async function movedDraft(owner:PoolClient,pool:DatabasePool){
    const f=await boulderWithCrops(owner,'ROUTE');
    const original=await f.crop(Buffer.from('source original'),[f.problems[0]!],{provisional:true});
    await f.inbox(1,Buffer.from('accepted cleaned image'),['s1']);
    await new SourceTopoFeed(pool,'https://fixture.invalid','fixture').admit();
    const restyle=(await owner.query('SELECT * FROM rockdev.source_topo_restyles')).rows[0];
    const createUploadIntent=vi.fn(async()=>({uploadId:randomUUID()}));
    const photos={createUploadIntent} as never;
    const replacements=new RockdevPhotoReplacementService(pool,{check:async()=>({allowed:true})} as never,photos);
    const started=await replacements.begin(SOURCE_IMPORT_ACTOR,original.photo,{mutationId:restyle.replacement_mutation_id});
    await owner.query('UPDATE rockdev.source_topo_restyles SET replacement_id=$2 WHERE import_id=$1',[restyle.import_id,started.replacementId]);
    const snapshot=(await owner.query('SELECT source_snapshot FROM rockdev.photo_replacements WHERE id=$1',[started.replacementId])).rows[0].source_snapshot;
    const newOwner=randomUUID();
    await owner.query('UPDATE rockdev.photo_submissions SET boulder_id=$2 WHERE id=$1',[original.submission,newOwner]);
    await owner.query('UPDATE rockdev.source_topo_imports SET boulder_id=$2 WHERE photo_id=$1',[original.photo,newOwner]);
    return {f,original,restyle,photos,replacements,started,snapshot,newOwner,createUploadIntent};
  }

  it('restarts a relocated empty source draft without changing its old snapshot, and resumes a crash before recording its identity',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await movedDraft(owner,pool);
      const importer=new SourceTopoImporter(pool,f.photos,{} as never,{controlOrigin:'https://fixture.invalid',rockdevOrigin:'https://fixture.invalid'},f.replacements);
      await importer.tick();
      const updated=(await owner.query('SELECT replacement_id,replacement_mutation_id,upload_mutation_id FROM rockdev.source_topo_restyles WHERE import_id=$1',[f.restyle.import_id])).rows[0];
      expect(updated.replacement_id).not.toBe(f.started.replacementId);
      expect(updated.upload_mutation_id).not.toBe(f.restyle.upload_mutation_id);
      const old=(await owner.query('SELECT state,source_snapshot FROM rockdev.photo_replacements WHERE id=$1',[f.started.replacementId])).rows[0];
      expect(old).toEqual({state:'CANCELLED',source_snapshot:f.snapshot});
      const current=(await owner.query('SELECT source_snapshot FROM rockdev.photo_replacements WHERE id=$1',[updated.replacement_id])).rows[0].source_snapshot;
      expect(current).toEqual({...f.snapshot,boulderId:f.newOwner});
      // Restore only the importer's progress pointer, as if it crashed after the
      // atomic native restart committed. Replaying must adopt the same draft.
      await owner.query('UPDATE rockdev.source_topo_restyles SET replacement_id=$2 WHERE import_id=$1',[f.restyle.import_id,f.started.replacementId]);
      await importer.tick();
      expect((await owner.query('SELECT replacement_id FROM rockdev.source_topo_restyles WHERE import_id=$1',[f.restyle.import_id])).rows[0].replacement_id).toBe(updated.replacement_id);
      expect((await owner.query('SELECT 1 FROM rockdev.photo_replacements')).rowCount).toBe(2);
      await f.replacements.uploadIntent(SOURCE_IMPORT_ACTOR,updated.replacement_id,{mutationId:updated.upload_mutation_id,
        fileName:'clean.jpg',byteSize:2048,mimeType:'image/jpeg',sha256:'a'.repeat(64),width:100,height:80,capturedAt:new Date().toISOString()});
      expect(f.createUploadIntent).toHaveBeenCalledWith(SOURCE_IMPORT_ACTOR,f.newOwner,expect.anything(),updated.replacement_id);
    });
  });

  it.each(['metadata','human ink'] as const)('keeps the original draft when %s changes as well as its owner',async(change)=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await movedDraft(owner,pool),line=f.original.lines[0]!;
      if(change==='metadata')await owner.query("UPDATE rockdev.topo_lines SET description='An editor changed this' WHERE id=$1",[line]);
      else await owner.query(`INSERT INTO rockdev.topo_line_contributions(id,line_id,actor_user_id,device_id,base_session_ulid,base_reset_start_id,base_history_position,
        background_pixel_sha256,recording_sha256,source_import) VALUES($1,$2,$3,$4,'01j5a7b8c9d0e1f2g3h4jkmnpq',1,1,$5,$5,false)`,
        [randomUUID(),line,randomUUID(),randomUUID(),'f'.repeat(64)]);
      await expect(f.replacements.restartRelocatedSource(SOURCE_IMPORT_ACTOR,f.started.replacementId,randomUUID())).rejects.toBeInstanceOf(RockdevPhotoPolicyError);
      expect((await owner.query('SELECT state,source_snapshot FROM rockdev.photo_replacements WHERE id=$1',[f.started.replacementId])).rows[0])
        .toEqual({state:'AWAITING_UPLOAD',source_snapshot:f.snapshot});
      expect((await owner.query('SELECT 1 FROM rockdev.photo_replacements')).rowCount).toBe(1);
    });
  });

  it('withdraws an archived photo retained in an old presentation while preserving its history and notifying only the affected owner',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await boulderWithCrops(owner),old=await f.crop(Buffer.from('retired source photo'),[]),current=await f.crop(Buffer.from('clean source photo'),[]);
      const formerOwner=randomUUID(),presentation=randomUUID();
      await owner.query("INSERT INTO rockdev.climbing_render_generations(place_id,revision,manifest) VALUES($1,1,'{}')",[formerOwner]);
      await owner.query(`INSERT INTO rockdev.climbing_render_presentations(id,place_id,revision,photo_ids,drawing_revisions,numbers)
        VALUES($1,$2,1,$3,'{}','{}')`,[presentation,formerOwner,[old.photo]]);
      await owner.query('INSERT INTO rockdev.climbing_render_states(place_id,revision,presentation_id) VALUES($1,1,$2)',[formerOwner,presentation]);
      await owner.query('INSERT INTO rockdev.climbing_media_places(place_id,revision) VALUES($1,nextval(\'rockdev.climbing_media_sequence\'))',[f.boulder]);
      const before=(await owner.query('SELECT revision FROM rockdev.climbing_media_places WHERE place_id=$1',[f.boulder])).rows[0].revision;
      await owner.query(`UPDATE rockdev.climbing_cache SET record=jsonb_set(record,'{media}',$2) WHERE id=$1`,
        [f.boulder,JSON.stringify([{id:old.photo,provider:'ROCKDEV'}])]);
      await owner.query(`UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,
        archive_reason='Superseded synthetic source photo' WHERE id=$1`,[old.submission,SOURCE_IMPORT_ACTOR]);
      await owner.query(await readFile(new URL('../../../db/migrations/416_current_presented_media.sql',import.meta.url),'utf8'));
      expect(BigInt((await owner.query('SELECT revision FROM rockdev.climbing_media_places WHERE place_id=$1',[f.boulder])).rows[0].revision)).toBeGreaterThan(BigInt(before));
      expect((await owner.query('SELECT 1 FROM rockdev.climbing_presented_photos WHERE photo_id=$1',[old.photo])).rowCount).toBe(0);
      expect((await owner.query('SELECT photo_ids FROM rockdev.climbing_render_presentations WHERE id=$1',[presentation])).rows[0].photo_ids).toEqual([old.photo]);
      const server=Fastify();registerClimbingMediaProvider({server,pool},async()=>{});
      try{
        const response=await server.inject({method:'POST',url:'/v1/providers/rockdb-explorer/climbing-media-snapshot',payload:{requestId:randomUUID(),placeId:f.boulder}});
        expect(response.statusCode,response.body).toBe(200);const content=MediaSnapshotProofSchema.parse(response.json()).content;
        expect(content.assetIds).toContain(old.photo);
        expect(content.media.map(media=>media.assetId)).toEqual([current.photo]);
      }finally{await server.close();}
    });
  });

  it('groups individually accepted canonical routes on one clean photo, without replaying unchanged input',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await boulderWithCrops(owner,'ROUTE');
      const original=await f.crop(Buffer.from('guide photo with three printed lines'),f.problems,{provisional:true});
      const image=await sharp({create:{width:120,height:90,channels:3,background:'#555'}}).jpeg().toBuffer(),digest=sha(image),document=randomUUID();
      const preparation:NonNullable<ClimbingRecord['media'][number]['preparation']>={schemaVersion:1,owner:'ROCKINGEST',recipe:'topo-cleanup-v1',sourceId:f.sourceId,
        sourceDocumentId:document,sourcePages:[7],originalSha256:'a'.repeat(64),outputSha256:digest,
        cleanupId:randomUUID(),verificationId:randomUUID(),outcome:'CLEANED',reason:'Synthetic verified cleanup',lineMatchingSha256:'b'.repeat(64)};
      const prepare=async(index:number)=>{
        const record=ClimbingRecordSchema.parse((await owner.query('SELECT record FROM rockdev.climbing_cache WHERE id=$1',[f.problems[index]])).rows[0].record);
        record.printedLabel=String(index+1);
        record.media=[{id:'prepared-photo',assetId:'prepared-asset',kind:'PHOTO',provider:'CATALOG',status:'READY',sha256:digest,
          byteSize:image.length,mimeType:'image/jpeg',revision:1,problemIds:[],preparation}];
        record.climb={schemaVersion:1,ownership:'ROCK',rockId:f.boulder,routeId:null,sectorId:null,areaId:null,regionId:null,omissions:[],
          drawings:[{photoId:'prepared-photo',photoSha256:digest,points:[{x:.2+index/10,y:.9},{x:.3+index/10,y:.1}]}]};
        await owner.query('UPDATE rockdev.climbing_cache SET record=$2 WHERE id=$1',[record.id,JSON.stringify(record)]);
      };
      const download=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response(image));
      try{
        const feed=new SourceTopoFeed(pool,'https://fixture.invalid','fixture');
        await prepare(0);expect(await feed.receive()).toBe(1);await feed.admit();
        expect((await owner.query('SELECT 1 FROM rockdev.source_topo_restyles')).rowCount).toBe(0);
        await prepare(1);await prepare(2);expect(await feed.receive()).toBe(1);await feed.admit();
        // Canonical deliveries share the same source view. They never restyle the archived input in place.
        const imports=(await owner.query(`SELECT i.id,array_agg(l.source_problem_id ORDER BY l.source_problem_id) problems
          FROM rockdev.source_topo_imports i JOIN rockdev.source_topo_import_lines l ON l.import_id=i.id
          WHERE i.image_sha256=$1 GROUP BY i.id`,[digest])).rows;
        expect(imports).toEqual([{id:expect.any(String),problems:[...f.problems].sort()}]);
        expect(imports[0].id).not.toBe(original.importId);
        expect((await owner.query('SELECT 1 FROM rockdev.source_topo_restyles')).rowCount).toBe(0);
        expect(await feed.receive()).toBe(0);expect(download).toHaveBeenCalledTimes(2);
        await owner.query(`UPDATE rockdev.climbing_cache SET record=jsonb_set(record,'{description}','"Unrelated description edit"') WHERE id=$1`,[f.problems[0]]);
        expect(await feed.receive()).toBe(0);expect(download).toHaveBeenCalledTimes(2);
      }finally{download.mockRestore();}
    });
  });
  it("replaces the fullest crop and draws the other crop's problems on the new photo",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const fixture=await boulderWithCrops(owner),[p1,p2,p3]=fixture.problems as [string,string,string];
      // Two cuts of the same page left one problem each; the older cut also holds p3's neighbour p1.
      const older=await fixture.crop(Buffer.from('older cut'),[p1],{createdMinutesAgo:30});
      const newer=await fixture.crop(Buffer.from('newer cut'),[p2],{createdMinutesAgo:20});
      const image=Buffer.from('cleaned page photo');
      await fixture.inbox(1,image,['s1','s2','s3']);
      await new SourceTopoFeed(pool,'https://fixture.invalid','fixture').admit();
      const imports=(await owner.query("SELECT id,photo_id,state FROM rockdev.source_topo_imports WHERE image_sha256=$1",[sha(image)])).rows;
      expect(imports).toEqual([{id:expect.any(String),photo_id:newer.photo,state:'APPLIED'}]);
      expect((await owner.query("SELECT state FROM rockdev.source_topo_restyles WHERE import_id=$1",[imports[0].id])).rows).toEqual([{state:'PENDING'}]);
      expect((await owner.query("SELECT source_line_id FROM rockdev.source_topo_restyle_lines WHERE import_id=$1",[imports[0].id])).rows).toEqual([{source_line_id:p2}]);
      expect((await owner.query("SELECT source_problem_id FROM rockdev.source_topo_import_lines WHERE import_id=$1 ORDER BY source_problem_id",[imports[0].id])).rows.map(r=>r.source_problem_id))
        .toEqual([p1,p3].sort());
      expect(await decided(owner)).toEqual([{source_subject_id:'s1',outcome:'IMPORTED'},{source_subject_id:'s2',outcome:'IMPORTED'},{source_subject_id:'s3',outcome:'IMPORTED'}]);
      expect((await owner.query("SELECT detail->'retiredPhotoIds' retired FROM rockdev.audit_events WHERE action='source_topo_import.replace'")).rows).toEqual([{retired:[older.photo]}]);
    });
  });

  it("leaves a crop someone has drawn on as it is",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const fixture=await boulderWithCrops(owner),[p1,p2]=fixture.problems as [string,string,string];
      const touched=await fixture.crop(Buffer.from('older cut'),[p1]);
      await fixture.crop(Buffer.from('newer cut'),[p2]);
      await owner.query(`INSERT INTO rockdev.topo_line_contributions(id,line_id,actor_user_id,device_id,base_session_ulid,base_reset_start_id,base_history_position,
          background_pixel_sha256,recording_sha256,source_import) VALUES($1,$2,$3,$4,'01j5a7b8c9d0e1f2g3h4jkmnpq',1,1,$5,$5,false)`,
        [randomUUID(),touched.lines[0],randomUUID(),randomUUID(),'f'.repeat(64)]);
      await fixture.inbox(1,Buffer.from('cleaned page photo'),['s1','s2','s3']);
      await new SourceTopoFeed(pool,'https://fixture.invalid','fixture').admit();
      expect((await owner.query("SELECT 1 FROM rockdev.source_topo_restyles")).rowCount).toBe(0);
      expect(await decided(owner)).toEqual([{source_subject_id:'s1',outcome:'ALREADY_DRAWN'},{source_subject_id:'s2',outcome:'ALREADY_DRAWN'},{source_subject_id:'s3',outcome:'IMPORTED'}]);
    });
  });

  it("retires an earlier partial delivery of the same photo, and counts a failed import's own lines",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const fixture=await boulderWithCrops(owner),[p1,p2,p3]=fixture.problems as [string,string,string];
      const image=Buffer.from('cleaned page photo');
      // The old cut came from an import that failed after its lines landed.
      const old=await fixture.crop(Buffer.from('older cut'),[p1,p2],{state:'FAILED',createdMinutesAgo:30});
      // A first delivery of this photo drew only p3 beside it, and decided s3.
      const partial=await fixture.crop(image,[p3],{createdMinutesAgo:5});
      await fixture.inbox(1,image,['s1','s2','s3']);
      await owner.query("INSERT INTO rockdev.source_topo_inbox_lines(sequence,source_subject_id,outcome) VALUES(1,'s3','IMPORTED')");
      await new SourceTopoFeed(pool,'https://fixture.invalid','fixture').admit();
      const replacing=(await owner.query("SELECT i.id,i.photo_id FROM rockdev.source_topo_imports i JOIN rockdev.source_topo_restyles r ON r.import_id=i.id")).rows;
      expect(replacing).toEqual([{id:expect.any(String),photo_id:old.photo}]);
      expect((await owner.query("SELECT source_problem_id FROM rockdev.source_topo_import_lines WHERE import_id=$1",[replacing[0].id])).rows).toEqual([{source_problem_id:p3}]);
      expect(await decided(owner)).toEqual([{source_subject_id:'s1',outcome:'IMPORTED'},{source_subject_id:'s2',outcome:'IMPORTED'},{source_subject_id:'s3',outcome:'IMPORTED'}]);
      expect((await owner.query("SELECT detail->'retiredPhotoIds' retired FROM rockdev.audit_events WHERE action='source_topo_import.replace'")).rows).toEqual([{retired:[partial.photo]}]);
    });
  });

  it("archives retired crops before drawing their problems, and stops if one changed",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const fixture=await boulderWithCrops(owner),[p1,p2]=fixture.problems as [string,string,string];
      const older=await fixture.crop(Buffer.from('older cut'),[p1],{createdMinutesAgo:30});
      const newer=await fixture.crop(Buffer.from('newer cut'),[p2],{createdMinutesAgo:20});
      await fixture.inbox(1,Buffer.from('cleaned page photo'),['s1','s2']);
      await new SourceTopoFeed(pool,'https://fixture.invalid','fixture').admit();
      const importId=(await owner.query("SELECT import_id FROM rockdev.source_topo_restyles")).rows[0].import_id;
      const archiveTopo=vi.fn(async()=>({}));
      const importer=new SourceTopoImporter(pool,{} as never,{archiveTopo} as never,{controlOrigin:'https://media.example',rockdevOrigin:'https://rockdev.example'});
      const retire=(lines:{source_problem_id:string;line_id:string|null}[])=>(importer as unknown as {retireCrops:(id:string,drawing:string,lines:unknown[])=>Promise<boolean>})
        .retireCrops(importId,newer.drawing,lines);
      expect(await retire([{source_problem_id:p1,line_id:null}])).toBe(true);
      expect(archiveTopo).toHaveBeenCalledWith(expect.any(String),older.drawing,expect.objectContaining({reason:expect.any(String)}));
      // The photo goes with its topo, so it is not listed without a drawing.
      expect((await owner.query("SELECT archive_reason FROM rockdev.photo_submissions WHERE id=$1",[older.submission])).rows)
        .toEqual([{archive_reason:'Replaced by a newer photo from the same source'}]);
      expect((await owner.query("SELECT archived_at FROM rockdev.photo_submissions WHERE id=$1",[newer.submission])).rows).toEqual([{archived_at:null}]);
      // An editor still has it open: wait, nothing fails.
      archiveTopo.mockRejectedValueOnce(new RockdevPhotoPolicyError('archive_conflict','editor open'));
      expect(await retire([{source_problem_id:p1,line_id:null}])).toBe(false);
      expect((await owner.query("SELECT state FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows).toEqual([{state:'APPLIED'}]);
      // Someone drew on the crop since: the import stops and their work stands.
      await owner.query(`INSERT INTO rockdev.topo_line_contributions(id,line_id,actor_user_id,device_id,base_session_ulid,base_reset_start_id,base_history_position,
          background_pixel_sha256,recording_sha256,source_import) VALUES($1,$2,$3,$4,'01j5a7b8c9d0e1f2g3h4jkmnpq',1,1,$5,$5,false)`,
        [randomUUID(),older.lines[0],randomUUID(),randomUUID(),'f'.repeat(64)]);
      archiveTopo.mockClear();
      expect(await retire([{source_problem_id:p1,line_id:null}])).toBe(false);
      expect(archiveTopo).not.toHaveBeenCalled();
      expect((await owner.query("SELECT state,failure_code FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows).toEqual([{state:'FAILED',failure_code:'retired_photo_changed'}]);
    });
  });

  it("lists no local copies of owner problems as undrawn",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const fixture=await boulderWithCrops(owner),[p1]=fixture.problems as [string,string,string];
      const local=randomUUID();
      // The local table still holds a copy of each owner problem, never marked drawn, and older local-only ones.
      for(const [id,name] of [[p1,'Owner copy'],[local,'Local only']])
        await owner.query("INSERT INTO rockdev.undrawn_problems(id,boulder_id,name,description,grade,created_by) VALUES($1,$2,$3,'',NULL,$4)",[id,fixture.boulder,name,randomUUID()]);
      const names=async(ownerShadows:boolean)=>(await undrawnProblems(pool,[fixture.boulder],undefined,{ownerShadows})).map(p=>p.name).sort();
      expect(await names(true)).toEqual(['Local only','Owner copy']);
      expect(await names(false)).toEqual(['Local only']);
    });
  });

  it("draws the lines a later delivery adds on the photo the boulder already has",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const fixture=await boulderWithCrops(owner),[p1,p2]=fixture.problems as [string,string,string];
      // The same photo was delivered before with only p1's line.
      const image=Buffer.from('cleaned page photo');
      const kept=await fixture.crop(image,[p1]);
      await fixture.inbox(2,image,['s1','s2']);
      await new SourceTopoFeed(pool,'https://fixture.invalid','fixture').admit();
      expect(await decided(owner)).toEqual([{source_subject_id:'s1',outcome:'ALREADY_DRAWN'},{source_subject_id:'s2',outcome:'IMPORTED'}]);
      const adding=(await owner.query("SELECT i.photo_id FROM rockdev.source_topo_imports i JOIN rockdev.source_topo_import_lines l ON l.import_id=i.id WHERE l.source_problem_id=$1",[p2])).rows;
      expect(adding).toEqual([{photo_id:kept.photo}]);
      expect((await owner.query("SELECT 1 FROM rockdev.source_topo_restyles")).rowCount).toBe(0);
    });
  });

  it("admits a later version of a photo while the earlier one is still being drawn",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const fixture=await boulderWithCrops(owner),[p1,p2]=fixture.problems as [string,string,string];
      const image=Buffer.from('cleaned page photo, two versions');
      const feed=new SourceTopoFeed(pool,'https://fixture.invalid','fixture');
      await fixture.inbox(1,image,['s1']);
      await feed.admit();
      // Not drawn yet: the second version repeats s1's line and adds s2's.
      await fixture.inbox(2,image,['s1','s2']);
      await feed.admit();
      expect((await owner.query("SELECT sequence::int,source_subject_id,outcome FROM rockdev.source_topo_inbox_lines ORDER BY 1,2")).rows).toEqual([
        {sequence:1,source_subject_id:'s1',outcome:'IMPORTED'},{sequence:2,source_subject_id:'s1',outcome:'IMPORTED'},
        {sequence:2,source_subject_id:'s2',outcome:'IMPORTED'}]);
      const lines=(await owner.query("SELECT source_problem_id FROM rockdev.source_topo_import_lines ORDER BY 1")).rows.map(row=>row.source_problem_id);
      expect(lines).toEqual([p1,p2].sort());
      expect((await owner.query("SELECT count(DISTINCT import_id)::int n FROM rockdev.source_topo_import_lines")).rows[0].n).toBe(1);
    });
  });

  it("never lets a provisional original replace a photo: it only shows problems that have none, read-only",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const fixture=await boulderWithCrops(owner),[p1,p2]=fixture.problems as [string,string,string];
      await fixture.crop(Buffer.from('older cut'),[p1]);
      await fixture.inbox(1,Buffer.from('original page photo'),['s1','s2'],true);
      await new SourceTopoFeed(pool,'https://fixture.invalid','fixture').admit();
      expect((await owner.query("SELECT 1 FROM rockdev.source_topo_restyles")).rowCount).toBe(0);
      expect(await decided(owner)).toEqual([{source_subject_id:'s1',outcome:'ALREADY_DRAWN'},{source_subject_id:'s2',outcome:'IMPORTED'}]);
      expect((await owner.query("SELECT i.provisional FROM rockdev.source_topo_imports i JOIN rockdev.source_topo_import_lines l ON l.import_id=i.id WHERE l.source_problem_id=$1",[p2])).rows)
        .toEqual([{provisional:true}]);
    });
  });

  it("replaces a provisional original with its cleaned photo",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const fixture=await boulderWithCrops(owner),[p1]=fixture.problems as [string,string,string];
      const original=await fixture.crop(Buffer.from('original page photo'),[p1],{provisional:true});
      await fixture.inbox(1,Buffer.from('cleaned page photo'),['s1']);
      await new SourceTopoFeed(pool,'https://fixture.invalid','fixture').admit();
      expect((await owner.query("SELECT i.photo_id,i.provisional FROM rockdev.source_topo_imports i JOIN rockdev.source_topo_restyles r ON r.import_id=i.id")).rows)
        .toEqual([{photo_id:original.photo,provisional:false}]);
    });
  });
});
