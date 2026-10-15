/** Local, bounded regression for overview holes and cell-level recovery. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {OVERLAY_DETAIL_LEVELS} from '@topomare/rockdev-contracts';
import {DISPLAY_CELL_SQL,deriveOverlayDisplayCells} from '../../services/api/src/rockdev/overlay-display-builder.js';
import type {DiscoveryDatabase} from '../../services/api/src/rockdev/discovery-support.js';
import {overlayDisplayTile} from '../../services/api/src/rockdev/overlay-display-service.js';

const url=process.env.ROCKDEV_DISPLAY_FIXTURE_DATABASE_URL;
assert(url&&new URL(url).hostname==='127.0.0.1'&&new URL(url).port==='55491','Dedicated local fixture required');
const db=new pg.Client({connectionString:url});await db.connect();
const checks:string[]=[];
try{
  await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='60s';SET LOCAL work_mem='8MB';SET LOCAL max_parallel_workers_per_gather=0;SET LOCAL jit=off");
  await db.query(`CREATE SCHEMA IF NOT EXISTS rockdev;CREATE OR REPLACE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$;`);
  await db.query(await readFile(new URL('../../db/migrations/313_vector_overlay_display.sql',import.meta.url),'utf8'));
  let current:string|undefined;
  const release=async()=>{
    if(current)await db.query('DELETE FROM rockdev.overlay_display_build_input');
    const id=randomUUID();await db.query("INSERT INTO rockdev.overlay_display_releases VALUES($1,$1,$2,1,'{}','[]',clock_timestamp())",[id,id.replaceAll('-','').repeat(2)]);
    await db.query("SELECT set_config('rockdev.display_build',$1,true)",[id]);current=id;return id;
  };
  const partition=async(id:string)=>{
    const rows=(await db.query(`SELECT zoom_band,bool_and(ST_IsValid(geometry)) valid,
      sum(ST_Area(geometry))-ST_Area(ST_UnaryUnion(ST_Collect(geometry))) overlap
      FROM rockdev.overlay_display_parts WHERE release_id=$1 AND kind='fill' GROUP BY zoom_band ORDER BY zoom_band`,[id])).rows;
    assert.deepEqual(rows.map(r=>r.zoom_band),OVERLAY_DETAIL_LEVELS);
    assert(rows.every(r=>r.valid&&Math.abs(r.overlap)<0.001));
  };
  const fixture=JSON.parse(await readFile(new URL('fixtures/overlay-display-collapsed-holes.json',import.meta.url),'utf8')) as {
    bounds:[number,number,number,number];features:{category:string;geometry:string}[]};
  const real=await release();
  for(const feature of fixture.features)await db.query(`INSERT INTO rockdev.overlay_display_build_input
    SELECT $1,'{}',0,'fill',g FROM ST_Subdivide(ST_SetSRID($2::geometry,3857),256) p(g)`,[feature.category,feature.geometry]);
  const [west,south,east,north]=fixture.bounds;
  await deriveOverlayDisplayCells(db,real,'land.classification',[{west,south,east,north,depth:3}]);
  await partition(real);checks.push('valid collapsed-hole overview at all six detail levels without category overlaps');

  const dense=await release();
  await db.query(`INSERT INTO rockdev.overlay_display_build_input SELECT (1+(x+y)%2)::text,'{}',0,'fill',
    ST_MakeEnvelope(x*1250,y*1250,(x+1)*1250,(y+1)*1250,3857) FROM generate_series(0,39) x,generate_series(0,39) y`);
  let calls=0,retainedBeforeFailure=0;
  const recovering:DiscoveryDatabase={query:(async(text:string,values?:unknown[])=>{
    if(text===DISPLAY_CELL_SQL&&++calls===2){
      retainedBeforeFailure=Number((await db.query('SELECT count(*) FROM rockdev.overlay_display_parts WHERE release_id=$1',[dense])).rows[0].count);
      return db.query("DO $$ BEGIN RAISE EXCEPTION USING ERRCODE='XX000',MESSAGE='GEOS TopologyException: injected cell regression'; END $$");
    }
    return db.query(text,values);
  }) as DiscoveryDatabase['query']};
  await deriveOverlayDisplayCells(recovering,dense,'land.classification',[
    {west:0,south:0,east:25000,north:50000,depth:1},{west:25000,south:0,east:50000,north:50000,depth:1}]);
  assert(retainedBeforeFailure>0);assert(calls>2);await partition(dense);
  const rows=(await db.query('SELECT zoom_band,count(*)::int parts FROM rockdev.overlay_display_parts WHERE release_id=$1 GROUP BY zoom_band ORDER BY zoom_band',[dense])).rows;
  assert(rows[0]!.parts<16&&rows.at(-1)!.parts>=1600);
  assert.equal((await db.query(`SELECT count(*)::int n FROM(SELECT ST_CoverageInvalidEdges(geometry) OVER(PARTITION BY zoom_band) g
    FROM rockdev.overlay_display_parts WHERE release_id=$1) p WHERE g IS NOT NULL AND NOT ST_IsEmpty(g)`,[dense])).rows[0].n,0);
  assert.equal((await db.query(`SELECT ST_Equals(ST_UnaryUnion(ST_Collect(geometry)),
    ST_ReducePrecision(ST_MakeEnvelope(0,0,50000,50000,3857),40075016.686/4096*4)) equal
    FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band=0`,[dense])).rows[0].equal,true);
  const tile=await overlayDisplayTile(db,{sourceId:dense,releaseId:dense,z:0,x:0,y:0},{budget:128},false);
  assert(tile.bytes.length>0&&tile.detail===0);
  checks.push('geometry failure refines one cell and retains completed cells','neighbouring cells have complete edge-matched coverage','subpixel reduction and bounded world fallback');

  const denied=Object.assign(new Error('permission denied'),{code:'42501'});
  const nonGeometry:DiscoveryDatabase={query:(async(text:string,values?:unknown[])=>{
    if(text===DISPLAY_CELL_SQL)throw denied;return db.query(text,values);
  }) as DiscoveryDatabase['query']};
  await assert.rejects(deriveOverlayDisplayCells(nonGeometry,dense,'land.classification',[{west:0,south:0,east:1250,north:1250,depth:10}]),error=>error===denied);
  await db.query('ROLLBACK TO SAVEPOINT overlay_display_cell');await db.query('RELEASE SAVEPOINT overlay_display_cell');
  const failing:DiscoveryDatabase={query:(async(text:string,values?:unknown[])=>{
    if(text===DISPLAY_CELL_SQL)return db.query("DO $$ BEGIN RAISE EXCEPTION USING ERRCODE='XX000',MESSAGE='GEOS TopologyException: irreducible fixture'; END $$");
    return db.query(text,values);
  }) as DiscoveryDatabase['query']};
  await assert.rejects(deriveOverlayDisplayCells(failing,dense,'land.classification',[{west:0,south:0,east:1250,north:1250,depth:10}]),/maximum cell depth/);
  checks.push('permission errors are not retried','geometry retries retain the depth bound');
  console.log(JSON.stringify({passed:true,checks,retainedBeforeFailure}));
}finally{await db.query('ROLLBACK');await db.end();}
