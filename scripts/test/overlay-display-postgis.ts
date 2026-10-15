/** Bounded synthetic geometry check; only a disposable fixture database. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {DISPLAY_CELL_SQL,OVERLAY_DISPLAY_BUILD_LOCK} from '../../services/api/src/rockdev/overlay-display-builder.js';
import {overlayDisplayTile} from '../../services/api/src/rockdev/overlay-display-service.js';
const url=process.env.ROCKDEV_DISPLAY_FIXTURE_DATABASE_URL;
assert(url&&new URL(url).hostname==='127.0.0.1'&&new URL(url).port==='55491','Dedicated local fixture required');
const db=new pg.Client({connectionString:url});await db.connect();
try{
  const acquisition=new pg.Client({connectionString:url}),secondDisplay=new pg.Client({connectionString:url});
  await acquisition.connect();await secondDisplay.connect();
  try{
    await acquisition.query("SELECT pg_advisory_lock(hashtextextended('rockdev.land-data-acquisition',0))");
    assert.equal((await db.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) locked',[OVERLAY_DISPLAY_BUILD_LOCK])).rows[0].locked,true,'Local display preparation can proceed during network acquisition');
    assert.equal((await secondDisplay.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) locked',[OVERLAY_DISPLAY_BUILD_LOCK])).rows[0].locked,false,'A second display builder remains excluded');
  }finally{
    await db.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[OVERLAY_DISPLAY_BUILD_LOCK]);
    await acquisition.end();await secondDisplay.end();
  }
  await db.query('BEGIN');
  await db.query(`CREATE SCHEMA IF NOT EXISTS rockdev;CREATE OR REPLACE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$;`);
  await db.query(await readFile(new URL('../../db/migrations/313_vector_overlay_display.sql',import.meta.url),'utf8'));
  const id='00000000-0000-5000-8000-000000000001';
  await db.query("INSERT INTO rockdev.overlay_display_releases VALUES($1,$1,repeat('a',64),1,'{}','[]',clock_timestamp())",[id]);
  await db.query("SELECT set_config('rockdev.display_build',$1,true)",[id]);
  // Coarse sandstone covers everything; a detailed limestone unit has a hole.
  await db.query(`INSERT INTO rockdev.overlay_display_build_input VALUES
    ('sandstone',ARRAY['sandstone'],1000000,'fill',ST_MakeEnvelope(-100000,-100000,100000,100000,3857)),
    ('limestone',ARRAY['limestone'],50000,'fill',ST_GeomFromText('POLYGON((-50000 -50000,50000 -50000,50000 50000,-50000 50000,-50000 -50000),(-10000 -10000,-10000 10000,10000 10000,10000 -10000,-10000 -10000))',3857)),
    ('schist',ARRAY['schist'],50000,'fill',ST_MakeEnvelope(20000,20000,80000,80000,3857))`);
  await db.query(DISPLAY_CELL_SQL,[id,-100000,-100000,100000,100000,'geology.rock-types',[0,5,8,11,14,18]]);
  const at=async(x:number,y:number)=>db.query(`SELECT DISTINCT category,rock_type_ids,mixed FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band=18 AND kind='fill' AND ST_Covers(geometry,ST_SetSRID(ST_MakePoint($2,$3),3857))`,[id,x,y]);
  assert.deepEqual((await at(-20000,-20000)).rows.map(r=>r.rock_type_ids),[['limestone']]);
  assert.deepEqual((await at(0,0)).rows.map(r=>r.rock_type_ids),[['sandstone']]);
  assert.deepEqual((await at(30000,30000)).rows.map(r=>r.rock_type_ids),[['limestone','schist']]);
  assert.equal((await at(30000,30000)).rows[0].mixed,true);
  const world=await overlayDisplayTile(db,{sourceId:id,releaseId:id,z:0,x:0,y:0},{},false);assert(world.bytes.length>0);
  await db.query('DELETE FROM rockdev.overlay_display_build_input');
  const ownership='00000000-0000-5000-8000-000000000002';
  await db.query("INSERT INTO rockdev.overlay_display_releases VALUES($1,$1,repeat('b',64),1,'{}','[]',clock_timestamp())",[ownership]);
  await db.query("SELECT set_config('rockdev.display_build',$1,true)",[ownership]);
  await db.query(`INSERT INTO rockdev.overlay_display_build_input VALUES
    ('UNKNOWN','{}',0,'fill',ST_MakeEnvelope(-100000,-100000,100000,100000,3857)),
    ('STATE','{}',0,'fill',ST_MakeEnvelope(-50000,-50000,50000,50000,3857)),
    ('COMMUNAL','{}',0,'fill',ST_MakeEnvelope(0,0,80000,80000,3857))`);
  await db.query(DISPLAY_CELL_SQL,[ownership,-100000,-100000,100000,100000,'land.ownership',[0,5,8,11,14,18]]);
  assert.deepEqual((await db.query(`SELECT category FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band=18 AND kind='fill' AND ST_Covers(geometry,ST_SetSRID(ST_MakePoint(20000,20000),3857))`,[ownership])).rows.map(r=>r.category),['CONFLICTING']);
  assert.equal((await db.query('SELECT count(*)::int n FROM rockdev.overlay_display_parts WHERE NOT ST_IsValid(geometry)')).rows[0].n,0);
  console.log(JSON.stringify({passed:true,checks:['independent acquisition and display work','exclusive display builder','rock scale precedence','holes','same-scale mixed rocks','ownership conflict precedence','all detail levels','world overview','valid geometry']}));
}finally{await db.query('ROLLBACK');await db.end();}
