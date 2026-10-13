// Invoked by a real browser against the task-owned unpublished PostGIS fixture.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {readMigrationFiles} from '../migration-files.ts';
import {DrawingRevisionResultSchema} from '@topomare/rockdev-contracts';
import {DrawingRevisionWorker} from '../../services/api/src/rockdev/drawing-revision-worker.ts';
import {RockdevPhotoService} from '../../services/api/src/rockdev/photo-service.ts';
import {RockdevTopoWorkflowService} from '../../services/api/src/rockdev/topo-workflow-service.ts';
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

 const actor=randomUUID(),boulder=randomUUID(),sha='a'.repeat(64),pixels='b'.repeat(64);
 await db.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-archived-layer-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,actor]);
 await db.query(`INSERT INTO rockdev.boulders(id,name,source_kind,created_by,place_epoch,location,position_source,creation_origin,standalone_lifecycle,feature_kind)
 VALUES($1,'Archived layer fixture','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,[boulder,actor]);
 const gateway={authorizeUpload:async()=>({uploadUrl:'https://fixture.invalid/upload',uploadMethod:'PUT',requiredHeaders:{}}),
  finalizeUpload:async()=>({objectKey:`sha256/aa/${sha}`,sha256:sha,byteSize:2048,mimeType:'image/jpeg',width:100,height:100,canonicalPixelSha256:pixels,pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
  authorizeRead:async()=>({url:'https://fixture.invalid/photo',expiresAt:new Date(Date.now()+60000).toISOString()})};
 const photos=new RockdevPhotoService(pool,{check:async()=>({allowed:true})},gateway),workflow=new RockdevTopoWorkflowService(pool,photos,gateway,'https://rockdevdraw.topomare.de');
 const intent=await photos.createUploadIntent(actor,boulder,{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,mimeType:'image/jpeg',sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()});
 const photo=await photos.completeUpload(actor,intent.uploadId,{}),drawing=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:pixels});
 const create=()=>workflow.createProblem(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),description:'',problemName:null,observedAt:new Date().toISOString(),characteristics:[]},true);
 const good=await create(),pending=await create();
 await db.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),drawpile_session_ulid='01j5a7b8c9d0e1f2g3h4jkmnpq',drawpile_photo_layer_id=1 WHERE id=$1`,[drawing.drawingDocumentId]);
 await db.query('UPDATE rockdev.topo_lines SET drawpile_layer_id=257 WHERE id=$1',[good.problemId]);
 let renders=0;const requests=[];
 const worker=new DrawingRevisionWorker(pool,{reconcile:async request=>{
  requests.push(request);const png=hash('synthetic archived layer revision '+(++renders));
  return DrawingRevisionResultSchema.parse({...request,cutResetStartId:0,cutHistoryPosition:renders,recordingPrefixSha256:'d'.repeat(64),renderedObjectKey:`sha256/${png.slice(0,2)}/${png}`,renderedPngSha256:png,renderedPngByteSize:2048,verificationResult:{exactPrefixVerified:true,routeBrushPolicyVerified:true},verifiedAt:new Date().toISOString()});
 }});
 const enqueue=()=>db.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload) VALUES('drawing.revision.reconcile',$1,jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,'reason','PRESENTATION_UPGRADED','idempotencyKey',$3::text))`,[drawing.drawingDocumentId,actor,'archived-fixture:'+randomUUID()]);
 await enqueue();check('active unprovisioned problem still blocks publication',(await worker.processNext()).status==='IDLE'&&renders===0);
 await workflow.archiveProblem(actor,pending.problemId,{mutationId:randomUUID(),reason:'Archive problem with no native layer'});
 const pendingBefore=(await db.query('SELECT to_jsonb(l) value FROM rockdev.topo_lines l WHERE id=$1',[pending.problemId])).rows[0].value;
 const drain=async()=>{for(let n=0;n<12;n++){const result=await worker.processNext();if(result.status==='IDLE')return;assert.equal(result.status,'SUCCEEDED');}throw Error('Preview queue failed to settle');};
 await drain();check('archived unprovisioned problem does not block existing ink',renders>0&&requests.every(r=>r.activeLines.length===1&&r.activeLines[0].problemId===good.problemId));
 check('native requests retain only layers which exist',requests.every(r=>r.retainedLines.length===1&&r.retainedLines[0].problemId===good.problemId));
 check('archived problem and failed layer evidence preserved',JSON.stringify((await db.query('SELECT to_jsonb(l) value FROM rockdev.topo_lines l WHERE id=$1',[pending.problemId])).rows[0].value)===JSON.stringify(pendingBefore));
 const revisions=(await db.query('SELECT id,md5(row_to_json(r)::text) hash FROM rockdev.drawing_revisions r WHERE drawing_document_id=$1 ORDER BY id',[drawing.drawingDocumentId])).rows;
 await workflow.archiveProblem(actor,good.problemId,{mutationId:randomUUID(),reason:'Archive existing ink'});await enqueue();await drain();
 const final=requests.at(-1);check('archiving all problems clears visible ink without discarding retained layers',final.activeLines.length===0&&final.retainedLines.length===1&&final.retainedLines[0].active===false);
 const after=new Map((await db.query('SELECT id,md5(row_to_json(r)::text) hash FROM rockdev.drawing_revisions r WHERE drawing_document_id=$1',[drawing.drawingDocumentId])).rows.map(r=>[r.id,r.hash]));
 check('previous verified revisions stay byte-identical',revisions.every(r=>after.get(r.id)===r.hash));
 check('no repeated phantom followup for nonexistent archived layer',(await worker.processNext()).status==='IDLE');
 await workflow.restoreProblem(actor,pending.problemId,{mutationId:randomUUID(),reason:'Verify unresolved active layer still blocks'});await enqueue();const beforeRestore=renders;
 check('restoring missing layer reinstates publication guard',(await worker.processNext()).status==='IDLE'&&renders===beforeRestore);
 console.log(JSON.stringify({passed:true,checks}));
}catch(error){console.log(JSON.stringify({passed:false,checks,error:String(error.stack)}));process.exitCode=1;}
finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
process.exit(process.exitCode??0);
