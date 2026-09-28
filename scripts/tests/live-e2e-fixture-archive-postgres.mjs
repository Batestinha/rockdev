#!/usr/bin/env node
// Disposable PostGIS integration gate for the operator's protected E2E archive.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {RockdevPhotoService} from '../../services/api/src/rockdev/photo-service.ts';
import {reconcilePlaceGroups} from '../../services/api/src/rockdev/place-grouping.ts';

const file=process.env.ROCKDEV_TEST_DATABASE_URL_FILE;
if(!file)throw Error('A private isolated database URL file is required');
const url=new URL((await readFile(file,'utf8')).trim());
if(url.hostname!=='127.0.0.1'||url.port!=='55496'||url.pathname!=='/rockdev')
  throw Error('This archive gate requires its exact disposable PostGIS database');
const pool=new pg.Pool({connectionString:url.toString(),max:6});
const actor=randomUUID(),other=randomUUID(),cohort=randomUUID(),place=randomUUID();
const name='Rockdev E2E isolated boulder',sourceSha='a'.repeat(64),pixelSha='b'.repeat(64);
async function command(action,extra=[],who=actor,{placeId=place,label=name}={}){
  const args=['--cohort',cohort,'--place',placeId,'--actor',who,'--name',label];
  const child=spawn(process.execPath,['--import','tsx','scripts/archive-live-e2e-fixture.ts',action,...args,...extra],
    {env:{...process.env,ROCKDEV_DATABASE_URL_FILE:file},stdio:['ignore','pipe','pipe']});
  const chunks={stdout:[],stderr:[]};
  for(const key of ['stdout','stderr'])child[key].on('data',value=>chunks[key].push(value));
  const [code]=await once(child,'close');
  return {code,stdout:Buffer.concat(chunks.stdout).toString('utf8'),
    stderr:Buffer.concat(chunks.stderr).toString('utf8')};
}
try{
  await pool.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'archive-test',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",
    [sourceSha,actor]);
  await pool.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
    position_source,creation_origin,standalone_lifecycle,feature_kind)
    VALUES($1,NULL,$2,'DIRECT',$3,2,ST_SetSRID(ST_Point(-8.5,40),4326),
      'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,[place,name,actor]);
  const gateway={authorizeUpload:async()=>({uploadUrl:'https://media.example/upload',uploadMethod:'PUT',requiredHeaders:{}}),
    finalizeUpload:async()=>({objectKey:`sha256/aa/${sourceSha}`,sha256:sourceSha,byteSize:2048,mimeType:'image/jpeg',
      width:100,height:100,canonicalPixelSha256:pixelSha,pixelDecoderSha256:'c'.repeat(64),
      verifiedAt:new Date().toISOString()}),
    authorizeRead:async()=>({url:'https://media.example/photo',expiresAt:new Date(Date.now()+60000).toISOString()})};
  const photos=new RockdevPhotoService(pool,{check:async()=>({allowed:true})},gateway);
  const upload=await photos.createUploadIntent(actor,place,{mutationId:randomUUID(),fileName:'fixture.jpg',
    byteSize:2048,mimeType:'image/jpeg',sha256:sourceSha,width:100,height:100,capturedAt:new Date().toISOString()});
  const photo=await photos.completeUpload(actor,upload.uploadId,{});
  const drawing=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:pixelSha});
  const line=await photos.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),
    problemName:'E2E archived route',description:'Retained drawing test',observedAt:new Date().toISOString(),
    characteristics:[]});
  await pool.query(`UPDATE rockdev.topo_lines SET archived_at=clock_timestamp(),archived_by=$2,
    archive_reason='Completed isolated archive test',lifecycle_revision=lifecycle_revision+1 WHERE id=$1`,
  [line.lineId,actor]);
  const transition=await pool.connect();
  try{
    await transition.query('BEGIN');
    await transition.query(`UPDATE rockdev.boulders SET standalone_lifecycle='BUSTED',
      aggregate_revision=aggregate_revision+1 WHERE id=$1`,[place]);
    await reconcilePlaceGroups(transition,actor,randomUUID());
    await transition.query('COMMIT');
  }catch(error){await transition.query('ROLLBACK');throw error;}
  finally{transition.release();}
  const revision=Number((await pool.query('SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1',[place])).rows[0].aggregate_revision);
  const wrong=await command('plan',['--revision',String(revision)],other);
  assert.notEqual(wrong.code,0,'a different actor cannot plan the archive');
  const preview=await command('plan',['--revision',String(revision)]);
  assert.equal(preview.code,0,preview.stderr);
  const plan=JSON.parse(preview.stdout);
  assert.equal(plan.protectedPhotos,1);
  assert.equal(plan.archivedProblems,1);
  const incorrectKind=await command('plan',['--revision',String(revision),'--evidence-kind','PHOTO_WITHOUT_PROBLEMS']);
  assert.notEqual(incorrectKind.code,0,'even an archived problem excludes the photo without problems mode');
  const tampered=await command('apply',['--revision',String(revision),'--plan-sha256','f'.repeat(64)]);
  assert.notEqual(tampered.code,0,'a changed plan cannot archive the Boulder');
  assert.equal((await pool.query('SELECT archived_at FROM rockdev.boulders WHERE id=$1',[place])).rows[0].archived_at,null);
  const applied=await command('apply',['--revision',String(revision),'--plan-sha256',plan.planSha256]);
  assert.equal(applied.code,0,applied.stderr);
  const result=JSON.parse(applied.stdout);
  assert.equal(result.replayed,false);
  const replay=await command('apply',['--revision',String(revision),'--plan-sha256',plan.planSha256]);
  assert.equal(replay.code,0,replay.stderr);
  assert.equal(JSON.parse(replay.stdout).receiptSha256,result.receiptSha256);
  const retained=(await pool.query(`SELECT b.archived_at IS NOT NULL archived,
    (SELECT count(*)::int FROM rockdev.protected_photos p
      JOIN rockdev.photo_submissions s ON s.id=p.submission_id WHERE s.boulder_id=b.id) photos,
    (SELECT count(*)::int FROM rockdev.topo_lines WHERE id=$2 AND archived_at IS NOT NULL) problems,
    (SELECT count(*)::int FROM rockdev.live_e2e_fixture_archives WHERE place_id=b.id) receipts
    FROM rockdev.boulders b WHERE b.id=$1`,[place,line.lineId])).rows[0];
  assert.deepEqual(retained,{archived:true,photos:1,problems:1,receipts:1});
  await assert.rejects(pool.query(`UPDATE rockdev.live_e2e_fixture_archives SET recorded_at=clock_timestamp()
    WHERE place_id=$1`,[place]));
  const photoPlace=randomUUID(),photoLabel='Rockdev E2E isolated photo capture';
  await pool.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
    position_source,creation_origin,standalone_lifecycle,feature_kind)
    VALUES($1,NULL,$2,'DIRECT',$3,2,ST_SetSRID(ST_Point(-8.51,40),4326),
      'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,[photoPlace,photoLabel,actor]);
  const photoUpload=await photos.createUploadIntent(actor,photoPlace,{mutationId:randomUUID(),fileName:'capture.jpg',
    byteSize:2048,mimeType:'image/jpeg',sha256:sourceSha,width:100,height:100,capturedAt:new Date().toISOString()});
  await photos.completeUpload(actor,photoUpload.uploadId,{});
  const photoTransition=await pool.connect();
  try{await photoTransition.query('BEGIN');
    await photoTransition.query("UPDATE rockdev.boulders SET standalone_lifecycle='BUSTED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[photoPlace]);
    await reconcilePlaceGroups(photoTransition,actor,randomUUID());await photoTransition.query('COMMIT');
  }catch(error){await photoTransition.query('ROLLBACK');throw error;}
  finally{photoTransition.release();}
  const photoRevision=Number((await pool.query('SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1',[photoPlace])).rows[0].aggregate_revision);
  const fixture={placeId:photoPlace,label:photoLabel},revisionArgs=['--revision',String(photoRevision)];
  const missingKind=await command('plan',revisionArgs,actor,fixture);
  assert.notEqual(missingKind.code,0,'the default continues to require an archived problem');
  const photoArgs=[...revisionArgs,'--evidence-kind','PHOTO_WITHOUT_PROBLEMS'];
  const photoPreview=await command('plan',photoArgs,actor,fixture);assert.equal(photoPreview.code,0,photoPreview.stderr);
  const photoPlan=JSON.parse(photoPreview.stdout);assert.equal(photoPlan.totalProblems,0);assert.equal(photoPlan.protectedPhotos,1);
  const photoApply=await command('apply',[...photoArgs,'--plan-sha256',photoPlan.planSha256],actor,fixture);
  assert.equal(photoApply.code,0,photoApply.stderr);const photoReceipt=JSON.parse(photoApply.stdout);
  assert.equal(photoReceipt.receipt.evidenceKind,'PHOTO_WITHOUT_PROBLEMS');assert.equal(photoReceipt.receipt.totalProblems,0);
  const wrongReplay=await command('apply',[...revisionArgs,'--plan-sha256',photoPlan.planSha256],actor,fixture);
  assert.notEqual(wrongReplay.code,0,'receipt replay remains bound to the explicit evidence kind');
  const photoReplay=await command('apply',[...photoArgs,'--plan-sha256',photoPlan.planSha256],actor,fixture);
  assert.equal(photoReplay.code,0,photoReplay.stderr);assert.equal(JSON.parse(photoReplay.stdout).receiptSha256,photoReceipt.receiptSha256);
  const photoRetained=(await pool.query(`SELECT b.archived_at IS NOT NULL archived,
    (SELECT count(*)::int FROM rockdev.protected_photos p JOIN rockdev.photo_submissions s ON s.id=p.submission_id WHERE s.boulder_id=b.id) photos,
    (SELECT count(*)::int FROM rockdev.live_e2e_fixture_archives WHERE place_id=b.id) receipts
    FROM rockdev.boulders b WHERE b.id=$1`,[photoPlace])).rows[0];
  assert.deepEqual(photoRetained,{archived:true,photos:1,receipts:1});
  process.stdout.write('archive plan, exact actor, apply, replay, retention, immutable receipt, and explicit photo without problems mode passed\n');
}finally{await pool.end();}
