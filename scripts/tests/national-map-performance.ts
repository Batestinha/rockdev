/** Development fixture only: compare the unindexed read with the indexed feed. */
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import pg from 'pg';
import {NationalDetectorService} from '../../services/api/src/rockdev/national-detector-service.js';
import {nationalCoverageStatus} from '../../services/api/src/rockdev/national-coverage-status.js';
import {readMigrationFiles} from '../migration-files.js';
import {sqlForRunnerTransaction} from '../migration-transaction.js';
const root=process.env.ROCKDEV_NATIONAL_SMOKE_ROOT??'/home/sidecar/rockdev-national-artifacts';
const url=new URL((await readFile(root+'/test-database-url','utf8')).trim());
assert(url.hostname==='127.0.0.1'&&url.port==='55437'&&url.pathname==='/rockdev','owned development fixture required');
const owner=new pg.Pool({connectionString:url.toString(),max:1});
const pool=new pg.Pool({connectionString:url.toString(),options:'-c role=rockdev_api',max:2});
const service=new NationalDetectorService(pool),q={west:-10,south:37,east:-7,north:40,limit:500,offset:0};
try {
  assert.equal((await owner.query("SELECT count(*)::int n FROM rockdev.national_detector_jobs WHERE lease_until>clock_timestamp()")).rows[0].n,0);
  const seed=(await owner.query(`SELECT c.id,j.cell_x,j.cell_y,j.crs FROM rockdev.national_detector_candidates c
    JOIN rockdev.national_detector_jobs j ON j.id=c.job_id WHERE j.stage='COMPLETED' LIMIT 1`)).rows[0];assert(seed);
  const insert=async(start:number,end:number)=>owner.query(`INSERT INTO rockdev.national_detector_candidates
    (id,job_id,stable_grid_key,evidence,location,feature_sha256,spatial_block)
    SELECT gen_random_uuid(),c.job_id,'map-performance-'||i,
      jsonb_set(c.evidence,'{location}',ST_AsGeoJSON(p.location)::jsonb),p.location,c.feature_sha256,c.spatial_block
    FROM rockdev.national_detector_candidates c,generate_series($2::int,$3::int) i,
    LATERAL(SELECT ST_Transform(ST_SetSRID(ST_Point($4::float8*2000+10+(i%64)*25,
      $5::float8*2000+10+floor(i/64.0)*25),$6),4326) location) p WHERE c.id=$1`,[seed.id,start,end,seed.cell_x,seed.cell_y,seed.crs]);
  await insert(0,4095);await owner.query('ANALYZE rockdev.national_detector_candidates');
  const baseline=new NationalDetectorService({query:(sql:string,values:unknown[])=>pool.query(
    sql.replaceAll('c.heuristic_score',"(c.evidence->>'weightedScore')::double precision"),values)} as unknown as pg.Pool);
  const beforeStart=performance.now(),before=await baseline.mapCandidates(q),beforeMs=performance.now()-beforeStart;
  const migrations=await readMigrationFiles();
  for(const migration of migrations.filter(m=>m.version>='082')) {
    if((await owner.query('SELECT 1 FROM rockdev.schema_migrations WHERE version=$1',[migration.version])).rowCount)continue;
    const client=await owner.connect();try{await client.query('BEGIN');await client.query(sqlForRunnerTransaction(migration.version,migration.sql));
      await client.query('INSERT INTO rockdev.schema_migrations(version,sha256) VALUES($1,$2)',[migration.version,migration.sha256]);await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
  const after=await service.mapCandidates(q);assert.deepEqual(after,before);
  const full=await service.candidates(q);assert.deepEqual(after.candidates,full.candidates.map(({candidateId,location,candidateKind,status,ensembleScore})=>({candidateId,location,candidateKind,status,ensembleScore})));
  assert.deepEqual(await service.candidate(full.candidates[0]!.candidateId),full.candidates[0]);
  const timings:number[]=[];
  for(let i=0;i<20;i++){const start=performance.now();await service.mapCandidates({...q,offset:(i%4)*500});timings.push(performance.now()-start);}
  timings.sort((a,b)=>a-b);const p95=timings[Math.ceil(timings.length*.95)-1]!;
  const status=await nationalCoverageStatus(pool,'fixture',q);assert.equal(status.contract,'topomare.rockdev.coverage-status.v4');assert(status.viewport);
  const count=Number((await owner.query('SELECT count(*) n FROM rockdev.national_detector_candidates')).rows[0].n);
  await insert(4096,19999);await owner.query('ANALYZE rockdev.national_detector_candidates');
  const largerStart=performance.now();await service.mapCandidates(q);const largerMs=performance.now()-largerStart;
  const report={passed:p95<500,beforeMs,p95WarmPageMs:p95,sampleCount:20,candidates:count,compactBytes:Buffer.byteLength(JSON.stringify(after)),
    fullBytes:Buffer.byteLength(JSON.stringify(full)),sameOrderingAndScores:true,detailMatches:true,largerFixtureCandidates:count+15904,largerPageMs:largerMs};
  await writeFile(root+'/map-fixes-query-performance.json',JSON.stringify(report,null,2)+'\n',{mode:0o600});console.log(JSON.stringify(report));
  assert(p95<500,'warm viewport page exceeds 500 ms');
}finally{await pool.end();await owner.end();}
