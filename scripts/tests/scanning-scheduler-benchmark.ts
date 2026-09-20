import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {discoveryDatabaseFixture} from '../../services/api/test/discovery-database-fixture.js';
import {NationalAcquisitionService} from '../../services/api/src/rockdev/national-acquisition-service.js';
import {DiscoveryService} from '../../services/api/src/rockdev/discovery-service.js';
import {discoveryDigest} from '../../services/api/src/rockdev/discovery-support.js';
import {captureScanningInputs,scanningPlanStatus} from '../../services/api/src/rockdev/scanning-plan-service.js';
import {ScanningPlanSchema} from '@topomare/rockdev-contracts';

// Explicit development benchmark; never connects to production. The large
// compiled fixture rolls back and does not alter retained source evidence.
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
assert(file,'Set ROCKDEV_DISCOVERY_TEST_DATABASE_FILE to the isolated PostgreSQL URL file');
await discoveryDatabaseFixture(file,async(c,pool)=>{
  const actor=randomUUID(),boundary=randomUUID(),acquisition=randomUUID(),stage=randomUUID(),later=randomUUID(),execution=randomUUID();
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(-153600,-153600,153600,153600,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,discoveryDigest(boundary),actor]);
  await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
    VALUES($1,$2,$3,$4,'{"maximumQueuedCells":2,"maximumDownloadBytes":1073741824}')`,[acquisition,boundary,actor,discoveryDigest(acquisition)]);
  await c.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y)
    SELECT gen_random_uuid(),$1,x,y FROM generate_series(-20,19) x,generate_series(-20,19) y`,[acquisition]);
  const inputs={...await captureScanningInputs(c,['LIDAR']),sourceManifestSha256s:['a'.repeat(64)]};
  const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Mainland scheduling benchmark',origin:[-9,38],manual:{},requiredModalities:['LIDAR'],stages:[
    {id:stage,parentId:null,name:'Current',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
    {id:later,parentId:null,name:'Later',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
  ]});
  const revision=(await c.query(`INSERT INTO rockdev.scanning_plan_revisions(request_id,request_sha256,expected_revision,plan,inputs,actor_user_id)
    VALUES($1,$2,0,$3,$4,$5) RETURNING revision`,[randomUUID(),discoveryDigest(plan),plan,inputs,actor])).rows[0]!.revision;
  await c.query(`INSERT INTO rockdev.scanning_plan_builds(revision,total) VALUES($1,360000)`,[revision]);
  for(const [ordinal,id] of [stage,later].entries())await c.query(`INSERT INTO rockdev.scanning_plan_stages
    (revision,id,parent_id,name,kind,ordinal,enabled,pause_after_completion,outward,ancestors,selector,rules)
    VALUES($1,$2,NULL,$3,'STAGE',$4,true,true,true,'{}','{"kind":"REMAINING"}','[]')`,[revision,id,ordinal===0?'Current':'Later',ordinal]);
  console.log('Building 360,000 frozen assignments and 1,600 acquisition areas');
  await c.query(`INSERT INTO rockdev.scanning_plan_cells(revision,cell_x,cell_y,stage_id,band,distance_metres,score,matches,unknown_conditions,decision,mask)
    SELECT $1,x,y,CASE WHEN x<150 THEN $2::uuid ELSE $3::uuid END,abs(x)/16,abs(x)*512,0,'{}','[]','{}',
      '{"geometry":null,"fullyExcluded":false}' FROM generate_series(-300,299) x,generate_series(-300,299) y`,[revision,stage,later]);
  await c.query(`INSERT INTO rockdev.scanning_acquisition_frontier(revision,stage_id,cell_x,cell_y,band,score,distance_metres)
    SELECT $1,CASE WHEN x<10 THEN $2::uuid ELSE $3::uuid END,x,y,abs(x),0,abs(x)*8000
    FROM generate_series(-20,19) x,generate_series(-20,19) y`,[revision,stage,later]);
  await c.query(`INSERT INTO rockdev.scanning_executions(id,revision,applied_by) VALUES($1,$2,$3)`,[execution,revision,actor]);
  await c.query(`INSERT INTO rockdev.scanning_stage_progress(execution_id,stage_id,state,total)
    SELECT $1,stage_id,CASE WHEN stage_id=$2 THEN 'ACTIVE' ELSE 'WAITING' END,count(*) FROM rockdev.scanning_plan_cells WHERE revision=$3 GROUP BY stage_id`,[execution,stage,revision]);
  await c.query(`INSERT INTO rockdev.scanning_cell_progress(execution_id,cell_x,cell_y,stage_id)
    SELECT $1,cell_x,cell_y,stage_id FROM rockdev.scanning_plan_cells WHERE revision=$2`,[execution,revision]);
  await c.query(`UPDATE rockdev.scanning_plan_builds SET state='READY',evaluated=360000,assigned=360000,sha256=$2 WHERE revision=$1`,[revision,'b'.repeat(64)]);
  // Retain an older publication backlog before activation. These completed
  // scans belong to the later stage, so every publication candidate must fail
  // the indexed membership check within the same host deadline.
  await c.query(`WITH parents AS (
    INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority,state,completed_at)
    SELECT gen_random_uuid(),md5('publication-parent:'||n)||md5('publication-parent:'||n),'SCAN',
      jsonb_build_object('configuration',$1::jsonb,'models','{}'::jsonb,'terrain',jsonb_build_object(
        'sourceManifestSha256',$2::text,'source',jsonb_build_object('nativeCrs','EPSG:3763'),
        'cell',jsonb_build_object('bounds',jsonb_build_array(200*512,n*512,201*512,(n+1)*512)))),
      md5('publication-parent:'||n)||md5('publication-parent:'||n),'MAINLAND',0,'COMPLETED',clock_timestamp()
    FROM generate_series(0,247) n RETURNING id
  ) INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
    SELECT gen_random_uuid(),md5(id::text)||md5(id::text),'PUBLISH_MAP_LAYERS',jsonb_build_object('scanJobId',id),
      md5(id::text)||md5(id::text),'MAINLAND',0 FROM parents`,[inputs.configuration,'a'.repeat(64)]);
  await c.query('UPDATE rockdev.scanning_control SET execution_id=$1,revision=$2',[execution,revision]);
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
    SELECT gen_random_uuid(),md5(x||':'||y)||md5(x||':'||y),'SCAN',jsonb_build_object('configuration',$1::jsonb,'models','{}'::jsonb,
      'terrain',jsonb_build_object('sourceManifestSha256',$2::text,'source',jsonb_build_object('nativeCrs','EPSG:3763'),
      'cell',jsonb_build_object('bounds',jsonb_build_array(x*512,y*512,(x+1)*512,(y+1)*512)))),md5(x||':'||y)||md5(x||':'||y),'MAINLAND',0
    FROM generate_series(0,99) x,generate_series(0,9) y`,[inputs.configuration,'a'.repeat(64)]);
  for(const table of ['scanning_plan_cells','scanning_cell_progress','scanning_acquisition_frontier','national_acquisition_cells','discovery_jobs'])await c.query(`ANALYZE rockdev.${table}`);
  await c.query("SET LOCAL statement_timeout='1500ms'");
  const acquisitionService=new NationalAcquisitionService(pool),discovery=new DiscoveryService(pool);
  const timed=async(name:string,work:()=>Promise<unknown>,expected?:unknown)=>{
    const start=performance.now(),value=await work(),elapsedMs=Math.round(performance.now()-start);
    if(expected!==undefined)assert.deepEqual(value,expected,name);
    console.log(JSON.stringify({name,elapsedMs}));assert(elapsedMs<2000,name+' exceeds host scheduling probe deadline');
  };
  await timed('acquisition with runnable backlog',()=>acquisitionService.pending(),false);
  await timed('detector with runnable backlog',()=>discovery.pending(),true);
  await timed('indexed progress',()=>scanningPlanStatus(c));
  await timed('incomplete legacy preparation is rejected',async()=>
    (await c.query('SELECT rockdev.scanning_scan_selected($1::jsonb) allowed',[
      {configuration:inputs.configuration,models:{},terrain:{cell:{bounds:[0,0,512,512]}}},
    ])).rows[0]!.allowed,false);
  await c.query("UPDATE rockdev.discovery_jobs SET retry_after=clock_timestamp()+interval '1 hour' WHERE kind='SCAN' AND state='QUEUED'");
  await timed('acquisition during scan retries',()=>acquisitionService.pending(),true);
  await timed('registration without receipts',()=>acquisitionService.pending(true),false);
  await c.query('UPDATE rockdev.scanning_control SET paused=true');
  await timed('automatic pause acquisition',()=>acquisitionService.pending(),false);
  await timed('automatic pause detector',()=>discovery.pending(),false);
  await c.query('UPDATE rockdev.scanning_control SET paused=false');
  await c.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");
  await timed('global stop with 248 later-stage publications',()=>discovery.pending(),false);
  console.log('Mainland scheduling benchmark passed; rolling back fixture');
});
