// Invoked by a real browser against the task-owned unpublished PostGIS fixture.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {readMigrationFiles} from '../migration-files.ts';
import {RockdevPlaceService} from '../../services/api/src/rockdev/place-service.ts';
import {RockdevPhotoService} from '../../services/api/src/rockdev/photo-service.ts';
import {CollaborationService} from '../../services/api/src/rockdev/collaboration-service.ts';


import {discoveryDigest as hash} from '../../services/api/src/rockdev/discovery-support.ts';
const db=new pg.Client({host:'127.0.0.1',user:'rockdev_owner',database:'rockdev',connectionTimeoutMillis:5000});
let transaction=0;
const pool={query:(...a)=>db.query(...a),connect:async()=>{const name='browser_'+(++transaction);return {query:(sql,p)=>db.query(sql.startsWith('BEGIN')?'SAVEPOINT '+name:sql==='COMMIT'?'RELEASE SAVEPOINT '+name:sql==='ROLLBACK'?'ROLLBACK TO SAVEPOINT '+name:sql,p),release(){}};}};
const checks=[],check=(name,value)=>{checks.push({name,passed:Boolean(value)});assert(value,name);};
await db.connect();
try{
 if(!(await db.query("SELECT to_regclass('rockdev.schema_migrations') present")).rows[0].present){
  for(const role of ['rockdev_api','rockdev_operator','rockdev_map_pack_worker','rockdev_mergin_worker','rockdev_mergin_attachment_worker','rockdev_drawpile_worker','rockdev_drawpile_export_worker','rockdev_media_retention_worker','rockdev_recording_provider'])await db.query(`CREATE ROLE ${role} NOINHERIT NOSUPERUSER`);
 }
 for(const file of await readMigrationFiles()){
  if((await db.query("SELECT to_regclass('rockdev.schema_migrations') present")).rows[0].present&&(await db.query('SELECT 1 FROM rockdev.schema_migrations WHERE version=$1',[file.version])).rowCount)continue;
  await db.query('BEGIN');
  if(file.version.startsWith('236_'))await db.query(await readFile(new URL('./migration-boundary-fixture.sql',import.meta.url),'utf8'));
  await db.query(file.sql);await db.query('INSERT INTO rockdev.schema_migrations(version,sha256) VALUES($1,$2)',[file.version,file.sha256]);await db.query('COMMIT');
 }
 await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='20s'");
 const actor=randomUUID(),other=randomUUID();
 await db.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-problem-colors',$2::uuid)
   WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actor]);
 const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})};
 const place=(await new RockdevPlaceService(pool,access).createBoulder(actor,{mutationId:randomUUID(),name:'Problem color fixture',parentPlaceId:null,
   expectedParentAggregateRevision:null,featureKind:'BOULDER',location:{type:'Point',coordinates:[-8.5,40]},positionSource:'MANUAL'})).place;
 const gateway={authorizeUpload:async()=>({uploadUrl:'https://media.example/upload',uploadMethod:'PUT',requiredHeaders:{}}),
   finalizeUpload:async()=>({objectKey:`sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:2048,mimeType:'image/jpeg',width:100,height:100,
     canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
   authorizeRead:async()=>({url:'https://media.example/photo',expiresAt:new Date(Date.now()+60000).toISOString()})};
 const photos=new RockdevPhotoService(pool,access,gateway);
 await db.query('SET LOCAL ROLE rockdev_api');
 const upload=await photos.createUploadIntent(actor,place.placeId,{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,mimeType:'image/jpeg',
   sha256:'a'.repeat(64),width:100,height:100,capturedAt:new Date().toISOString()});
 const saved=await photos.completeUpload(actor,upload.uploadId,{});
 const drawing=await photos.startTopo(actor,saved.photoId,{expectedBackgroundPixelSha256:'b'.repeat(64)});
 const problem=await photos.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:'Fixture line',description:'Original',observedAt:new Date().toISOString(),characteristics:[]});
 const photoBefore=hash((await db.query('SELECT to_jsonb(p) photo FROM rockdev.protected_photos p WHERE id=$1',[saved.photoId])).rows);
 const service=new CollaborationService(pool),target={recordKind:'PROBLEM',recordId:problem.lineId,fieldKey:'LINE_COLOR'};
 check('new-problem-defaults-to-pink',(await service.read(target)).value==='#ff00e3');
 const lease=await service.acquire(actor,target,{});let revision=lease.fieldRevision;
 await assert.rejects(()=>service.acquire(other,target,{}),e=>e.code==='field_locked');check('color-uses-existing-contributor-field-lease',true);
 for(const color of ['#2204ff','#bb0000','#fab500','#ff00e3']){
   const input={mutationId:randomUUID(),leaseId:lease.leaseId,expectedFieldRevision:revision,value:color};
   const result=await service.mutate(actor,target,input);revision=result.fieldRevision;
   check('saved-color-'+color,(await service.read(target)).value===color);
   check('color-retry-is-idempotent-'+color,(await service.mutate(actor,target,input)).replayed);
 }
 await assert.rejects(()=>service.mutate(actor,target,{mutationId:randomUUID(),leaseId:lease.leaseId,expectedFieldRevision:revision,value:'#ffffff'}));
 check('other-colors-are-rejected',true);
 check('color-change-queues-preview-regeneration',(await db.query("SELECT 1 FROM rockdev.outbox WHERE topic='drawing.revision.reconcile' AND aggregate_id=$1",[drawing.drawingDocumentId])).rowCount>0);
 check('protected-photo-evidence-is-unchanged',photoBefore===hash((await db.query('SELECT to_jsonb(p) photo FROM rockdev.protected_photos p WHERE id=$1',[saved.photoId])).rows));
 await service.release(actor,target,lease.leaseId);
 await assert.rejects(()=>service.mutateOffline(other,{...target,mutationId:randomUUID(),expectedFieldRevision:lease.fieldRevision,value:'#bb0000'}),e=>e.code==='field_stale');
 check('stale-offline-color-does-not-overwrite-current-color',true);
 // Supply only the native bindings in this disposable database; the actual
 // export request and its snapshot trigger then run with the application role.
 await db.query('RESET ROLE');
 await db.query("SET LOCAL session_replication_role='replica'");
 await db.query("UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),drawpile_session_ulid='01m4v4qw6tjnsq94k1hs0sphgt',drawpile_photo_layer_id=1 WHERE id=$1",[drawing.drawingDocumentId]);
 await db.query('UPDATE rockdev.topo_lines SET drawpile_layer_id=257 WHERE id=$1',[problem.lineId]);
 await db.query("SET LOCAL session_replication_role='origin'");
 await db.query('SET LOCAL ROLE rockdev_api');
 const exported=(await db.query('SELECT * FROM rockdev.request_drawpile_export($1,$2)',[drawing.drawingDocumentId,actor])).rows[0];
 check('new-export-freezes-current-pink-color',(await db.query('SELECT line_color FROM rockdev.drawing_export_job_lines WHERE export_job_id=$1',[exported.export_job_id])).rows[0]?.line_color==='#ff00e3');
 console.log(JSON.stringify({passed:true,checks}));
}finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
