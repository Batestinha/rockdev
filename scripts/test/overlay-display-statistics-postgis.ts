import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {DISPLAY_GRID_SQL} from '../../services/api/src/rockdev/overlay-display-builder.js';
import {DISPLAY_TILE_SQL} from '../../services/api/src/rockdev/overlay-display-service.js';

const url=process.env.ROCKDEV_DISPLAY_FIXTURE_DATABASE_URL;
assert(url&&new URL(url).hostname==='127.0.0.1'&&new URL(url).port==='55491','Dedicated local fixture required');
const db=new pg.Client({connectionString:url});await db.connect();
try{
  await db.query('BEGIN');
  await db.query("SET LOCAL statement_timeout='10s'; SET LOCAL max_parallel_workers_per_gather=0");
  await db.query(`CREATE SCHEMA rockdev; CREATE ROLE rockdev_api; CREATE ROLE rockdev_operator;
    GRANT USAGE ON SCHEMA rockdev TO rockdev_api,rockdev_operator;
    CREATE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$`);
  for(const migration of ['313_vector_overlay_display.sql','315_vector_overlay_build_statistics.sql'])
    await db.query(await readFile(new URL('../../db/migrations/'+migration,import.meta.url),'utf8'));
  const id='00000000-0000-4000-8000-000000000001';
  await db.query(`INSERT INTO rockdev.overlay_display_releases(id,layer_id,fingerprint,processing_version,descriptor,source_bindings)
    VALUES($1,$1,repeat('1',64),1,'{}','[]')`,[id]);
  await db.query("SELECT set_config('rockdev.display_build',$1,true)",[id]);
  // Autovacuum sees an empty staging table while the uncommitted national load
  // grows. Reproduce that skew, then exercise the API's restricted operation.
  await db.query('ANALYZE rockdev.overlay_display_staging');
  await db.query(`INSERT INTO rockdev.overlay_display_build_input(category,rock_type_ids,scale,kind,geometry)
    SELECT '1','{}',0,'fill',ST_MakeEnvelope(x*1000,y*1000,x*1000+100,y*1000+100,3857)
    FROM generate_series(0,499) x CROSS JOIN generate_series(0,99) y`);
  await db.query('SET LOCAL ROLE rockdev_api');
  assert.equal((await db.query("SELECT has_table_privilege(current_user,'rockdev.overlay_display_staging','MAINTAIN') allowed")).rows[0].allowed,false);
  await db.query('SELECT rockdev.analyze_overlay_display(true)');
  const grid=(await db.query(DISPLAY_GRID_SQL)).rows;
  assert.equal(grid.length,20,'Every occupied national build cell is present');
  const plan=(await db.query(`EXPLAIN(FORMAT JSON,ANALYZE,BUFFERS) SELECT geometry FROM rockdev.overlay_display_build_input
    WHERE geometry&&ST_MakeEnvelope(10000,10000,10100,10100,3857)`)).rows[0]['QUERY PLAN'][0].Plan;
  const nodes=(p:Record<string,unknown>):Record<string,unknown>[]=>[p,...((p.Plans??[]) as Record<string,unknown>[]).flatMap(nodes)];
  assert(nodes(plan).some(p=>p['Index Name']==='overlay_display_staging_spatial'),'Selective cells use the spatial index after the bulk load');
  assert.equal(plan['Actual Rows'],1);
  assert((await db.query("SELECT reltuples FROM pg_class WHERE oid='rockdev.overlay_display_staging'::regclass")).rows[0].reltuples>=45000);
  await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry)
    SELECT $1,18,category,kind,geometry FROM rockdev.overlay_display_build_input`,[id]);
  await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry)
    VALUES($1,0,'1','fill',ST_MakeEnvelope(0,0,500000,100000,3857))`,[id]);
  await db.query('SELECT rockdev.analyze_overlay_display(false)');
  assert((await db.query("SELECT reltuples FROM pg_class WHERE oid='rockdev.overlay_display_parts'::regclass")).rows[0].reltuples>=45000);
  const overview=(await db.query('EXPLAIN(FORMAT JSON,ANALYZE,BUFFERS) '+DISPLAY_TILE_SQL,[id,0,0,0,0,100000])).rows[0]['QUERY PLAN'][0].Plan;
  assert(nodes(overview).some(p=>p['Index Name']==='overlay_display_parts_pkey'),'World tiles select the requested release and detail level');
  assert(!nodes(overview).some(p=>p['Index Name']==='overlay_display_parts_spatial'),'World tiles do not scan spatial entries for every detail level');
  const tile=(await db.query<{parts:number;vertices:number;tile:Buffer}>(DISPLAY_TILE_SQL,[id,0,0,0,0,100000])).rows[0]!;
  assert.equal(tile.parts,1);assert(tile.tile.length>0);assert(tile.vertices<=100000);
  const detailArgs=[id,18,131137,131006,18,100000];
  const detailPlan=(await db.query('EXPLAIN(FORMAT JSON,ANALYZE,BUFFERS) '+DISPLAY_TILE_SQL,detailArgs)).rows[0]['QUERY PLAN'][0].Plan;
  assert(nodes(detailPlan).some(p=>p['Index Name']==='overlay_display_parts_spatial'),'Detailed tiles retain the selective spatial index');
  const detail=(await db.query<{parts:number;vertices:number;tile:Buffer}>(DISPLAY_TILE_SQL,detailArgs)).rows[0]!;
  assert.equal(detail.parts,1);assert(detail.tile.length>0);assert(detail.vertices<=100000);
  console.log(JSON.stringify({passed:true,features:50000,cells:grid.length,checks:['complete grid after bulk load','selective spatial index','restricted API statistics operation','output statistics before validation','world overview uses release/detail index','complete nonempty overview','detailed tile uses spatial index']}));
}finally{await db.query('ROLLBACK');await db.end();}
