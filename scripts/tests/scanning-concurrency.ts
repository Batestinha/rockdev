import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {ScanningPlanSchema} from '@topomare/rockdev-contracts';
import {discoveryDigest} from '../../services/api/src/rockdev/discovery-support.js';
import {previewScanningPlan,advanceScanningPreview,applyScanningPlan,scanningPlanStatus} from '../../services/api/src/rockdev/scanning-plan-service.js';
import {skipScanningCells,reconcileScanningProgress,requestScanningManualBatch,scanningNotifications} from '../../services/api/src/rockdev/scanning-progress-service.js';
import {DiscoveryService} from '../../services/api/src/rockdev/discovery-service.js';
import type {DatabasePool} from '../../services/api/src/database.js';

// A disposable clone allows real commits, separate connection snapshots and
// competing claims. Only our explicitly isolated test server is accepted.
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;assert(file);
const url=new URL((await readFile(file,'utf8')).trim());
assert(url.hostname==='127.0.0.1'&&url.port==='55488'&&url.pathname==='/rockdev');
const name='rockdev_scanning_concurrency_'+randomUUID().replaceAll('-','');
const administratorUrl=new URL(url);administratorUrl.pathname='/postgres';
const administrator=new pg.Client({connectionString:administratorUrl.toString()});await administrator.connect();
let pool:pg.Pool|undefined;
const clients:pg.PoolClient[]=[];
try{
  await administrator.query(`CREATE DATABASE ${name} TEMPLATE rockdev`);
  url.pathname='/'+name;pool=new pg.Pool({connectionString:url.toString(),max:4});
  const db=pool as unknown as DatabasePool,c=await pool.connect(),actor=randomUUID(),boundary=randomUUID(),acquisition=randomUUID(),group=randomUUID(),first=randomUUID(),rest=randomUUID();
  clients.push(c);
  const geometry=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,1024,512,3763),4326))::jsonb g')).rows[0]!.g;
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,1024,512,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,discoveryDigest(geometry),actor]);
  await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
    VALUES($1,$2,$3,$4,'{"maximumQueuedCells":2,"maximumDownloadBytes":1073741824}')`,[acquisition,boundary,actor,discoveryDigest(acquisition)]);
  await c.query("INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y,state) VALUES($1,$2,0,0,'COMPLETED')",[randomUUID(),acquisition]);
  await c.query(`INSERT INTO rockdev.discovery_priority_grid(cell_x,cell_y,geometry)
    SELECT x,0,ST_Transform(ST_MakeEnvelope(x*512,0,(x+1)*512,512,3763),4326) FROM generate_series(0,1) x`);
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  const service=new DiscoveryService(db);
  await service.register({source:{sourceId:randomUUID(),sourceVersion:'concurrency-fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,analysisAllowed:true,
    license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:'a'.repeat(64),byteSize:100,metricBounds:[0,0,1024,512]}]},
    geography:geometry,modality:'LIDAR',territory:'MAINLAND',priority:0},actor);
  const firstArea=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(-1,-1,500,513,3763),4326))::jsonb g')).rows[0]!.g;
  const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Concurrent completion',origin:[-9,38.5],manual:{},requiredModalities:['LIDAR'],stages:[
    {id:group,parentId:null,name:'Group',kind:'GROUP',enabled:true},
    {id:first,parentId:group,name:'First',kind:'STAGE',enabled:true,selector:{kind:'CONDITIONS',match:'ALL',conditions:[{kind:'AREA',name:'First area',geometry:firstArea}]}},
    {id:rest,parentId:null,name:'Rest',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
  ]});
  const preview=await previewScanningPlan(db,actor,{requestId:randomUUID(),expectedRevision:0,plan});
  await c.query('BEGIN');await advanceScanningPreview(c,64);await c.query('COMMIT');
  const ready=await scanningPlanStatus(c,preview.revision);assert.equal(ready.preview?.state,'READY');
  const applied=await applyScanningPlan(db,actor,{requestId:randomUUID(),expectedRevision:0,previewRevision:preview.revision,previewSha256:ready.preview!.sha256}) as {executionId:string};
  await c.query('BEGIN');await reconcileScanningProgress(c);await c.query('COMMIT');
  assert.deepEqual((await c.query('SELECT cell_x,stage_id FROM rockdev.scanning_cell_progress ORDER BY cell_x')).rows,
    [{cell_x:0,stage_id:first},{cell_x:1,stage_id:rest}]);
  await c.query('BEGIN');await c.query('SELECT singleton FROM rockdev.scanning_control FOR UPDATE');
  // Hold completion open while another connection asks to lease the next stage.
  const competitor=await pool.connect();await competitor.query('BEGIN');
  clients.push(competitor);
  const nextJob=(await competitor.query("SELECT id FROM rockdev.discovery_jobs WHERE kind='SCAN' AND payload->'terrain'->'cell'->'bounds'->>0='512'")).rows[0]!.id;
  const competing=competitor.query(`UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes'
    WHERE id=$1 RETURNING id`,[nextJob,randomUUID()]);
  const scoped={query:c.query.bind(c),connect:async()=>({query:async(sql:string,values?:unknown[])=>c.query(sql==='BEGIN'?'SAVEPOINT completion':sql==='COMMIT'?'RELEASE SAVEPOINT completion':sql==='ROLLBACK'?'ROLLBACK TO SAVEPOINT completion':sql,values),release:()=>undefined})} as unknown as DatabasePool;
  await skipScanningCells(scoped,actor,{requestId:randomUUID(),executionId:applied.executionId,cells:[{x:0,y:0}],reason:'Explicit concurrent completion fixture'});
  const notices=await scanningNotifications(c,actor,{});assert.equal(notices.items.length,2);assert.equal(new Set(notices.items.map(n=>n.pauseGeneration)).size,1);
  await c.query('COMMIT');assert.equal((await competing).rowCount,0,'Next-stage lease must not cross the completion pause');await competitor.query('COMMIT');competitor.release();
  const batch=randomUUID();await requestScanningManualBatch(db,actor,{requestId:batch,cells:[{x:1,y:0}]});
  const claimed=await Promise.all([service.claim('foreground'),service.claim('foreground')]);
  assert.equal(claimed.filter(Boolean).length,1,'Concurrent workers must claim the finite manual batch once');
  assert.equal(claimed.find(Boolean)!.jobId,nextJob);
  assert.equal((await scanningPlanStatus(c)).paused,true,'Manual work must preserve the automatic pause');
  await c.query('BEGIN');await reconcileScanningProgress(c);await c.query('COMMIT');
  assert.equal((await scanningNotifications(c,actor,{})).items.length,2,'Retries must not duplicate child or parent completion');
  c.release();console.log(JSON.stringify({completionEvents:2,pauseActions:1,competingAutomaticClaims:0,concurrentManualClaims:1}));
}finally{
  for(const client of clients)try{client.release(true);}catch{/* A completed connection was already released. */}
  if(pool)await pool.end();await administrator.query(`DROP DATABASE IF EXISTS ${name}`);await administrator.end();
}
