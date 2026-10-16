import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {validateOverlayDisplayGeometry,DISPLAY_VALIDATION_SQL} from '../../services/api/src/rockdev/overlay-display-builder.js';
const url=process.env.ROCKDEV_DISPLAY_FIXTURE_DATABASE_URL;
assert(url&&new URL(url).hostname==='127.0.0.1'&&new URL(url).port==='55491','Dedicated local fixture required');
const db=new pg.Client({connectionString:url});await db.connect();
try{
  await db.query('BEGIN');
  await db.query(`CREATE SCHEMA IF NOT EXISTS rockdev;CREATE OR REPLACE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$;`);
  await db.query(await readFile(new URL('../../db/migrations/313_vector_overlay_display.sql',import.meta.url),'utf8'));
  const valid='00000000-0000-5000-8000-000000000001',invalid='00000000-0000-5000-8000-000000000002',empty='00000000-0000-5000-8000-000000000003';
  for(const [i,id] of [valid,invalid,empty].entries())await db.query("INSERT INTO rockdev.overlay_display_releases VALUES($1,$1,repeat($2,64),1,'{}','[]',clock_timestamp())",[id,String(i+1)]);
  await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry)
    SELECT $1,band,'DEFAULT','fill',ST_MakeEnvelope(n,n,n+0.75,n+0.75,3857)
    FROM generate_series(1,9000) n CROSS JOIN unnest(ARRAY[0,18]) band`,[valid]);
  // Sparse identity values and another release between batches must neither
  // skip a valid part nor let that release's invalid geometry reject this one.
  await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry)
    VALUES($1,18,'DEFAULT','fill',ST_GeomFromText('POLYGON((0 0,2 2,0 2,2 0,0 0))',3857))`,[invalid]);
  await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry)
    VALUES($1,18,'DEFAULT','fill',ST_MakeEnvelope(10000,10000,10001,10001,3857))`,[valid]);
  assert.equal(await validateOverlayDisplayGeometry(db,valid),18001,'Every part across all bands is checked');
  const first=(await db.query(DISPLAY_VALIDATION_SQL,[valid,18,'0'])).rows[0];assert.equal(first.count,4096);
  const next=(await db.query(DISPLAY_VALIDATION_SQL,[valid,18,first.last])).rows[0];assert.equal(next.count,4096);
  assert(BigInt(next.last)>BigInt(first.last),'The indexed cursor advances across sparse identity values');
  await assert.rejects(validateOverlayDisplayGeometry(db,invalid),/invalid or empty geometry/);
  await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry)
    VALUES($1,0,'DEFAULT','fill',ST_GeomFromText('POLYGON EMPTY',3857))`,[empty]);
  await assert.rejects(validateOverlayDisplayGeometry(db,empty),/invalid or empty geometry/);
  await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry)
    VALUES($1,18,'DEFAULT','fill',ST_GeomFromText('POLYGON((0 0,2 2,0 2,2 0,0 0))',3857))`,[valid]);
  await assert.rejects(validateOverlayDisplayGeometry(db,valid),/invalid or empty geometry/,'Invalid geometry after multiple batches is rejected');
  const abort=new AbortController();abort.abort();await assert.rejects(validateOverlayDisplayGeometry(db,valid,abort.signal),{name:'AbortError'});
  console.log(JSON.stringify({passed:true,checks:['18001 parts across bands','bounded indexed batches','sparse identities','other release isolation','invalid final batch','empty geometry','cancellation']}));
}finally{await db.query('ROLLBACK');await db.end();}
