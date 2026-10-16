import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {ICNF_DISPLAY_STAGE_SQL,stageIcnfDisplayParts} from '../../services/api/src/rockdev/overlay-display-builder.js';

const url=process.env.ROCKDEV_DISPLAY_FIXTURE_DATABASE_URL;
assert(url&&new URL(url).hostname==='127.0.0.1'&&new URL(url).port==='55491','Dedicated local fixture required');
const db=new pg.Client({connectionString:url});await db.connect();
try{
  await db.query('BEGIN');
  await db.query("SET LOCAL statement_timeout='10s';SET LOCAL max_parallel_workers_per_gather=0");
  await db.query(`CREATE SCHEMA rockdev;CREATE ROLE rockdev_api;GRANT USAGE ON SCHEMA rockdev TO rockdev_api;
    CREATE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$`);
  for(const name of ['281_coordinate_context.sql','313_vector_overlay_display.sql'])
    await db.query(await readFile(new URL('../../db/migrations/'+name,import.meta.url),'utf8'));
  const source='00000000-0000-5000-8000-000000000001',other='00000000-0000-5000-8000-000000000002';
  for(const [i,id] of [source,other].entries())await db.query(`INSERT INTO rockdev.icnf_overlay_releases(id,fingerprint,processing_version,sources)
    VALUES($1,repeat($2,64),1,'[]')`,[id,String(i+1)]);
  await db.query(`INSERT INTO rockdev.overlay_display_releases(id,layer_id,fingerprint,processing_version,descriptor,source_bindings)
    VALUES($1,$1,repeat('3',64),1,'{}','[]')`,[source]);
  await db.query(`INSERT INTO rockdev.icnf_overlay_parts(release_id,kind,zoom_band,part,geometry)
    SELECT $1,kind,16,n*3,CASE kind WHEN 'fill' THEN g WHEN 'boundary' THEN ST_Boundary(g) ELSE ST_Centroid(g) END
    FROM generate_series(1,9000) n CROSS JOIN unnest(ARRAY['fill','boundary','point']) kind
    CROSS JOIN LATERAL(SELECT ST_MakeEnvelope(n,n,n+0.75,n+0.75,3857) g) shape`,[source]);
  await db.query(`INSERT INTO rockdev.icnf_overlay_parts VALUES
    ($1,'fill',16,-1,ST_MakeEnvelope(0,0,1,1,3857)),($1,'fill',16,0,ST_MakeEnvelope(1,1,2,2,3857)),
    ($1,'fill',5,1,ST_MakeEnvelope(2,2,3,3,3857)),($2,'fill',16,1,ST_MakeEnvelope(3,3,4,4,3857))`,[source,other]);
  await db.query("SELECT set_config('rockdev.display_build',$1,true)",[source]);
  await db.query('SET LOCAL ROLE rockdev_api');
  const first=(await db.query(ICNF_DISPLAY_STAGE_SQL,[source,'fill','-2147483649'])).rows[0];
  assert.equal(first.count,2048);assert(BigInt(first.last)>0n);
  await db.query('DELETE FROM rockdev.overlay_display_build_input');
  assert.equal(await stageIcnfDisplayParts(db,source),27002);
  const mismatches=(await db.query(`WITH original AS(SELECT kind,ST_AsEWKB(geometry) geometry FROM rockdev.icnf_overlay_parts WHERE release_id=$1 AND zoom_band=16),
    staged AS(SELECT kind,ST_AsEWKB(geometry) geometry FROM rockdev.overlay_display_build_input),
    differences AS((SELECT * FROM original EXCEPT ALL SELECT * FROM staged) UNION ALL(SELECT * FROM staged EXCEPT ALL SELECT * FROM original))
    SELECT count(*)::int n FROM differences`,[source])).rows[0].n;
  assert.equal(mismatches,0,'All geometry and multiplicity survive batching; other snapshots and detail levels are excluded');
  assert.equal((await db.query("SELECT count(*)::int n FROM rockdev.overlay_display_build_input WHERE category<>'DEFAULT' OR rock_type_ids<>'{}' OR scale<>0")).rows[0].n,0);
  const abort=new AbortController();abort.abort();await assert.rejects(stageIcnfDisplayParts(db,source,abort.signal),{name:'AbortError'});
  assert.equal((await db.query('SELECT count(*)::int n FROM rockdev.overlay_display_build_input')).rows[0].n,27002);
  console.log(JSON.stringify({passed:true,checks:['27002 parts across all kinds','bounded 2048-row batches','sparse and nonpositive IDs','exact geometry and multiplicity','snapshot and detail isolation','API privileges','cancellation']}));
}finally{await db.query('ROLLBACK');await db.end();}
