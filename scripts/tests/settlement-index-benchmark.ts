/** Isolated regression for the production urban-mask lookup, with dense unrelated building rows. */
import {readFile} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import pg from 'pg';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
if(!file)throw Error('Dedicated discovery test database file required');
const url=new URL((await readFile(file,'utf8')).trim());
if(url.hostname!=='127.0.0.1'||url.port!=='55488'||url.pathname!=='/rockdev')throw Error('Only the isolated port-55488 fixture is allowed');
const pool=new pg.Pool({connectionString:url.toString(),max:1,idleTimeoutMillis:0}),client=await pool.connect();
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
try{
 await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='45s'");
 // This disposable transaction restores any already-installed indexes on rollback.
 await client.query('DROP INDEX IF EXISTS rockdev.discovery_verified_settlement_location,rockdev.discovery_verified_settlement_snapshot');
 const source=randomUUID(),other=randomUUID(),boundary=randomUUID(),actor=randomUUID();
 await client.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
  VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(-512,-512,1024,1024,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,hash(boundary),actor]);
 for(const snapshot of [source,other])await client.query(`INSERT INTO rockdev.geographic_search_snapshots
  (snapshot_id,source_sha256,source_url,snapshot_at,license,attribution,coverage,entry_count)
  VALUES($1,$2,'https://example.test/settlement-index','2026-09-20','Fixture','Fixture','{}',0)`,[snapshot,hash(snapshot)]);
 await client.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
  SELECT $1,'building-'||n,'BUILDING',ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,512,512,3763),4326)),
    '{"verifiedFootprint":true}' FROM generate_series(1,100000) n`,[source]);
 await client.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties) VALUES
  ($1,'verified','SETTLEMENT',ST_Multi(ST_Transform(ST_Difference(ST_MakeEnvelope(-100,-100,400,612,3763),
    ST_MakeEnvelope(100,100,200,300,3763)),4326)),'{"verifiedFootprint":true}'),
  ($1,'unverified','SETTLEMENT',ST_Multi(ST_Transform(ST_MakeEnvelope(-100,-100,1000,1000,3763),4326)),'{"verifiedFootprint":false}'),
  ($2,'another-snapshot','SETTLEMENT',ST_Multi(ST_Transform(ST_MakeEnvelope(-100,-100,1000,1000,3763),4326)),'{"verifiedFootprint":true}')`,[source,other]);
 await client.query('ANALYZE rockdev.discovery_exclusion_features');
 const arguments_=['[0,0,512,512]',3763,256,[],source,boundary];
 const measure=async()=>{const start=performance.now();const result=await client.query('SELECT rockdev.discovery_policy_mask($1,$2,$3,$4,$5,$6) mask',arguments_);
  return {milliseconds:performance.now()-start,mask:result.rows[0]!.mask};};
 const before=await measure();
 assert.equal(before.mask.fullyExcluded,false);
 assert.ok(Math.abs(before.mask.excludedCoreSquareMetres-(400*512-100*200))<0.01);
 await client.query(await readFile('db/migrations/181_verified_settlement_lookup_indexes.sql','utf8'));
 const after=await measure();assert.deepEqual(after.mask,before.mask);
 const filterPlan=await client.query(`EXPLAIN (FORMAT JSON) SELECT feature_id FROM rockdev.discovery_exclusion_features
  WHERE snapshot_id=$1 AND kind='SETTLEMENT' AND properties->>'verifiedFootprint'='true'
    AND geometry && ST_Transform(ST_MakeEnvelope(-256,-256,768,768,3763),4326)`,[source]);
 assert.match(JSON.stringify(filterPlan.rows),/discovery_verified_settlement_(location|snapshot)/u);
 const timings=[];
 for(let i=0;i<25;i++)timings.push((await measure()).milliseconds);
 assert.ok(Math.max(...timings)<1500,'Native mask lookup exceeded the host probe budget');
 await client.query('SET LOCAL ROLE rockdev_api');
 assert.deepEqual((await measure()).mask,before.mask);await client.query('RESET ROLE');
 console.log(JSON.stringify({buildings:100000,identicalMask:true,partialArea:after.mask.excludedCoreSquareMetres,
  beforeMilliseconds:before.milliseconds,afterMilliseconds:after.milliseconds,
  repeatedMaximumMilliseconds:Math.max(...timings),repeatedMeanMilliseconds:timings.reduce((a,b)=>a+b,0)/timings.length,
  partialIndexUsed:true,apiRoleVerified:true}));
}finally{
 try{await client.query('ROLLBACK');await client.query('ANALYZE rockdev.discovery_exclusion_features');}
 finally{client.release();await pool.end();}
}
