import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {afterAll,describe,expect,it} from 'vitest';
import {DrawingRenderedPresentationSchema} from '@topomare/rockdev-contracts';
import {BoulderPhotoOrderService} from '../src/rockdev/photo-order-service.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import type {AccessService} from '../src/access-service.js';

const url=process.env.ROCKDEV_TEST_DATABASE_URL;
const owner=new pg.Pool({connectionString:url});
const runtime=new pg.Pool({connectionString:url,options:'-c role=rockdev_api'});
afterAll(async()=>{await runtime.end();await owner.end();});

describe.skipIf(!url)('boulder photo order and saved numbering',()=>{
 it('keeps a complete saved set through reorder, movement and photo withdrawal',async()=>{
  const actor=randomUUID(),boulder=randomUUID();let allowed=true;
  const access={check:async()=>({allowed,reason:allowed?'allowed':'denied'}),currentActor:()=>({topomareUserId:actor})} as unknown as AccessService;
  const gateway:RockdevMediaGateway={
   authorizeUpload:async()=>({uploadUrl:'https://fixture.invalid/upload',uploadMethod:'PUT',requiredHeaders:{}}),
   finalizeUpload:async()=>({objectKey:`sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:2048,mimeType:'image/jpeg',
    width:100,height:100,canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
   authorizeRead:async()=>({url:'https://fixture.invalid/photo',expiresAt:new Date(Date.now()+60000).toISOString()}),
  };
  const photos=new RockdevPhotoService(runtime,access,gateway),orders=new BoulderPhotoOrderService(runtime,access);
  await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'numbering-owner-fixture',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
  await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,position_source,creation_origin,standalone_lifecycle,feature_kind,membership_mode)
   VALUES($1,NULL,'Numbering fixture','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER','AUTOMATIC')`,[boulder,actor]);
  const upload=async(capturedAt:string)=>{
   const intent=await photos.createUploadIntent(actor,boulder,{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,
    mimeType:'image/jpeg',sha256:'a'.repeat(64),width:100,height:100,capturedAt});
   return (await photos.completeUpload(actor,intent.uploadId,{})).photoId;
  };
  const a=await upload('2026-01-01T00:00:00.000Z'),b=await upload('2026-01-02T00:00:00.000Z');
  expect((await orders.read(actor,boulder)).photoIds).toEqual([b,a]);
  expect((await owner.query('SELECT standalone_lifecycle FROM rockdev.boulders WHERE id=$1',[boulder])).rows[0].standalone_lifecycle).toBe('DEVELOPMENT_STARTED');
  const drawing=async(photoId:string)=>{
   const {drawingDocumentId:id}=await photos.startTopo(actor,photoId,{expectedBackgroundPixelSha256:'b'.repeat(64)});
   await owner.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),
    drawpile_session_ulid=$2,drawpile_photo_layer_id=1 WHERE id=$1`,[id,photoId===a?'01j5a7b8c9d0e1f2g3h4jkmnpq':'01j5a7b8c9d0e1f2g3h4jkmnpr']);return id;
  };
  const da=await drawing(a),db=await drawing(b);
  const line=async(id:string)=>(await photos.createLine(actor,id,{mutationId:randomUUID(),problemName:null,description:'',observedAt:new Date().toISOString(),characteristics:[]},{draft:true})).lineId;
  const left=await line(da),right=await line(da),other=await line(db);
  const render=async(id:string,ordered:string[])=>{
   const context=(await owner.query('SELECT boulder_id,revision,number_offset FROM rockdev.working_photo_numbering WHERE drawing_document_id=$1',[id])).rows[0]!;
   const presentation=DrawingRenderedPresentationSchema.parse({schemaVersion:5,policy:'BOULDER_PHOTO_ORDER_V1',
    numbering:{boulderId:boulder,revision:Number(context.revision),offset:context.number_offset},palette:['#ff00e3'],defaultColor:'#ff00e3',
    routes:ordered.map((lineId,i)=>({lineId,number:context.number_offset+i+1,labelColor:'#ff00e3',labelDrawn:true,startPosition:[10+30*i,90]}))});
   const revision=randomUUID(),mapping=[];
   for(const [i,lineId] of ordered.entries()){
    await owner.query('UPDATE rockdev.topo_lines SET drawpile_layer_id=$2 WHERE id=$1 AND drawpile_layer_id IS NULL',[lineId,257+i]);
    const l=(await owner.query('SELECT stable_code,semantic_layer_id,metadata_revision,drawpile_layer_id FROM rockdev.topo_lines WHERE id=$1',[lineId])).rows[0];
    mapping.push({problemId:lineId,stableCode:l.stable_code,semanticLayerId:l.semantic_layer_id,drawpileLayerId:String(l.drawpile_layer_id),metadataRevision:Number(l.metadata_revision)});
   }
   await owner.query(`INSERT INTO rockdev.drawing_revisions(id,drawing_document_id,revision_number,cut_session_ulid,cut_reset_start_id,cut_history_position,
    recording_prefix_sha256,snapshot_sha256,active_line_mapping,metadata_revision,rendered_object_key,rendered_png_sha256,rendered_png_byte_size,verification_result,verified,requested_at,verified_at)
    SELECT $1,$2,coalesce(max(revision_number),0)+1,'01j5a7b8c9d0e1f2g3h4jkmnpq',0,coalesce(max(revision_number),0)+1,$3,$3,$4::jsonb,1,$5,$3,2048,$6::jsonb,true,clock_timestamp(),clock_timestamp()
    FROM rockdev.drawing_revisions WHERE drawing_document_id=$2`,[revision,id,'a'.repeat(64),JSON.stringify(mapping),`sha256/aa/${'a'.repeat(64)}`,
    JSON.stringify({activeLinePixelCounts:Object.fromEntries(ordered.map(l=>[l,42])),presentation})]);
   await owner.query('UPDATE rockdev.drawing_documents SET latest_verified_revision_id=$2 WHERE id=$1',[id,revision]);
   await runtime.query('SELECT rockdev.promote_boulder_presentation($1)',[boulder]);return revision;
  };
  const numbers=async()=>Object.fromEntries((await runtime.query('SELECT problem_id,number FROM rockdev.current_problem_numbers WHERE problem_id=ANY($1::uuid[])',[[left,right,other]])).rows.map(r=>[r.problem_id,r.number]));
  const saved=async()=>(await owner.query(`SELECT s.* FROM rockdev.boulder_numbering_state n JOIN rockdev.boulder_presentation_snapshots s ON s.id=n.presentation_id WHERE n.boulder_id=$1`,[boulder])).rows[0];
  await render(da,[left,right]);expect((await orders.read(actor,boulder)).numberingPending).toBe(true);
  await render(db,[other]);expect(await numbers()).toEqual({[other]:1,[left]:2,[right]:3});
  const previous=await saved(),order=await orders.read(actor,boulder);
  const change={mutationId:randomUUID(),expectedRevision:order.revision,photoIds:[a,b]};
  const changed=await orders.reorder(actor,boulder,change);expect(changed.numberingPending).toBe(true);
  expect(await orders.reorder(actor,boulder,change)).toEqual(changed);
  await expect(orders.reorder(actor,boulder,{...change,mutationId:randomUUID()})).rejects.toThrow('photos changed');
  expect((await saved()).id).toBe(previous.id);
  await render(da,[left,right]);expect((await saved()).id).toBe(previous.id);
  const rb=await render(db,[other]);expect(await numbers()).toEqual({[left]:1,[right]:2,[other]:3});
  expect((await saved()).photo_ids).toEqual([a,b]);expect((await orders.read(actor,boulder)).numberingPending).toBe(false);
  await render(da,[right,left]);expect(await numbers()).toEqual({[right]:1,[left]:2,[other]:3});
  expect((await saved()).drawing_revisions[db]).toBe(rb);
  allowed=false;expect((await orders.read(actor,boulder)).canReorder).toBe(false);
  await expect(orders.reorder(actor,boulder,{mutationId:randomUUID(),expectedRevision:changed.revision,photoIds:[b,a]})).rejects.toThrow('permission');allowed=true;
  // Enabling the owner cannot change labels on an image which still presents
  // the previous immutable numbering. Switch only with its promoted generation.
  const transition=await owner.connect();
  try{
    await transition.query('BEGIN');
    const current=await numbers(),shown=async()=>Object.fromEntries((await transition.query(
      'SELECT problem_id,number FROM rockdev.current_problem_numbers WHERE problem_id=ANY($1::uuid[])',[[left,right,other]])).rows.map(r=>[r.problem_id,r.number]));
    await transition.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
    expect(await shown()).toEqual(current);
    await transition.query('UPDATE rockdev.climbing_media_bindings SET canonical_id=$1::text WHERE id=$1::uuid',[boulder]);
    await transition.query("INSERT INTO rockdev.climbing_render_generations(place_id,revision,manifest) VALUES($1,1,'{}')",[boulder]);
    await transition.query("INSERT INTO rockdev.climbing_render_states(place_id,revision,manifest) VALUES($1,1,'{}')",[boulder]);
    expect(await shown()).toEqual(current);
    const promoted=randomUUID(),next={[left]:10,[right]:11,[other]:12};
    await transition.query(`INSERT INTO rockdev.climbing_render_presentations(id,place_id,revision,photo_ids,drawing_revisions,numbers)
      VALUES($1,$2,1,$3,'{}',$4)`,[promoted,boulder,[a,b],JSON.stringify(next)]);
    await transition.query('UPDATE rockdev.climbing_render_states SET presentation_id=$2 WHERE place_id=$1',[boulder,promoted]);
    expect(await shown()).toEqual(next);
  }finally{await transition.query('ROLLBACK');transition.release();}
  const newest=await upload('2025-01-01T00:00:00.000Z');expect((await orders.read(actor,boulder)).photoIds).toEqual([newest,a,b]);
  await owner.query(`UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,archive_reason='Fixture withdrawal' WHERE boulder_id=$1`,[boulder,actor]);
  expect((await orders.read(actor,boulder)).photoIds).toEqual([]);
  expect((await owner.query('SELECT standalone_lifecycle FROM rockdev.boulders WHERE id=$1',[boulder])).rows[0].standalone_lifecycle).toBe('POTENTIAL_UNVISITED');
 },30000);
});
