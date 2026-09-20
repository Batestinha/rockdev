import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {discoveryDatabaseFixture} from '../../services/api/test/discovery-database-fixture.js';
import {pendingDiscoveryContextRefresh} from '../../services/api/src/rockdev/discovery-context-service.js';
import {pendingMapPublications} from '../../services/api/src/rockdev/discovery-map-publication.js';

// Development only: synthetic immutable evidence and all index DDL roll back.
// Migration 183 also measures the baseline; current schemas verify the indexes.
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
assert(file,'Set the isolated PostgreSQL URL file');
await discoveryDatabaseFixture(file,async(c,pool)=>{
  await c.query(`CREATE TEMP TABLE admission_fixture ON COMMIT DROP AS
    SELECT n,md5('admission-object:'||n)::uuid object_id,md5('admission-candidate:'||n)::uuid id,
      md5('admission-job:'||((n-1)/50))::uuid job_id,'admission-source-'||((n-1)/50) source_id,
      ST_SetSRID(ST_Point(-9+(n%200)*0.00001,38+(n/200)*0.00001),4326) location
    FROM generate_series(1,50000) n`);
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
    SELECT DISTINCT job_id,md5(job_id::text)||md5(job_id::text),'SCAN',
      jsonb_build_object('terrain',jsonb_build_object('source',jsonb_build_object('sourceId',source_id,'nativeCrs','EPSG:3763'),
        'cell',jsonb_build_object('bounds',jsonb_build_array(0,0,512,512)))),
      md5(job_id::text)||md5(job_id::text),'MAINLAND','COMPLETED',transaction_timestamp() FROM admission_fixture`);
  await c.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed)
    SELECT gen_random_uuid(),j.id,md5(j.id::text)||md5(j.id::text),jsonb_build_object('status','COMPLETED','artifacts','[]'::jsonb,
      'retainedEvidence',(SELECT string_agg(md5(j.id::text||':'||k),'') FROM generate_series(1,1024) k)),true
    FROM rockdev.discovery_jobs j WHERE j.id IN(SELECT job_id FROM admission_fixture)`);
  await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
    SELECT object_id,'BOULDER',location,ST_Buffer(location,0.00001) FROM admission_fixture`);
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
    SELECT id,object_id,job_id,n::text,'BOULDER','LIDAR','GEOMETRY',source_id,repeat('a',64),location,ST_Buffer(location,0.00001),0.5,
      jsonb_build_object('retainedEvidence',repeat(md5(n::text),16)),false FROM admission_fixture`);
  await c.query(`INSERT INTO rockdev.discovery_context_assessments(id,object_id,candidate_id,context_epoch,kind,geology,geological_gate,exclusion_reasons,excluded,score_adjustment,source_state)
    SELECT gen_random_uuid(),object_id,id,(SELECT max(epoch) FROM rockdev.discovery_context_epochs),'BOULDER','{}',
      '{"decision":"NO_VETO","scoreContribution":0}','{}',false,0,
      jsonb_build_object('retainedEvidence',(SELECT string_agg(md5(f.n||':'||k),'') FROM generate_series(1,48) k)) FROM admission_fixture f`);
  for(const table of ['discovery_jobs','discovery_receipts','discovery_objects','discovery_candidates','discovery_context_assessments'])await c.query(`ANALYZE rockdev.${table}`);
  const timed=async(name:string,work:()=>Promise<boolean>,expected:boolean,bounded=false)=>{
    const start=performance.now();assert.equal(await work(),expected,name);
    const elapsedMs=Math.round(performance.now()-start);console.log(JSON.stringify({name,elapsedMs}));
    if(bounded)assert(elapsedMs<2000,name+' exceeds the host wall deadline');
  };
  const installed=(await c.query(`SELECT count(*)::int n FROM pg_indexes WHERE schemaname='rockdev' AND indexname=ANY($1)`,[
    ['discovery_receipt_no_data_admission','discovery_candidate_identity_admission','discovery_candidate_scan_admission','discovery_context_identity_admission'],
  ])).rows[0]!.n as number;
  assert(installed===0||installed===4,'Maintenance index migration is partially installed');
  if(installed===0){
    await timed('assessed context before indexes',()=>pendingDiscoveryContextRefresh(c),false);
    await timed('publication absence before indexes',()=>pendingMapPublications(pool),false);
    await c.query(await readFile(new URL('../../db/migrations/184_discovery_maintenance_admission_indexes.sql',import.meta.url),'utf8'));
  }
  await c.query("SET LOCAL statement_timeout='1500ms'");
  await timed('50,000 assessed contexts with indexes',()=>pendingDiscoveryContextRefresh(c),false,true);
  await timed('1,000 large receipts with indexes',()=>pendingMapPublications(pool),false,true);
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded,created_at)
    SELECT gen_random_uuid(),object_id,job_id,'newer-admission-evidence',kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded,created_at+interval '1 second'
    FROM rockdev.discovery_candidates WHERE id=(SELECT id FROM admission_fixture WHERE n=1)`);
  await timed('new evidence remains pending with indexes',()=>pendingDiscoveryContextRefresh(c),true,true);
});
