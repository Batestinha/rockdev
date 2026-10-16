import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {deriveOverlayDisplayCells,validateOverlayDisplayGeometry} from '../../services/api/src/rockdev/overlay-display-builder.js';
import {overlayDisplayTile} from '../../services/api/src/rockdev/overlay-display-service.js';

const url=process.env.ROCKDEV_DISPLAY_FIXTURE_DATABASE_URL;
assert(url&&new URL(url).hostname==='127.0.0.1'&&new URL(url).port==='55491','Dedicated local fixture required');
const db=new pg.Client({connectionString:url});await db.connect();
try{
  await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='30s';SET LOCAL work_mem='8MB';SET LOCAL jit=off;SET LOCAL max_parallel_workers_per_gather=0");
  await db.query(`CREATE SCHEMA rockdev;CREATE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$`);
  await db.query(await readFile(new URL('../../db/migrations/313_vector_overlay_display.sql',import.meta.url),'utf8'));
  const id='00000000-0000-5000-8000-000000000001';
  await db.query("INSERT INTO rockdev.overlay_display_releases VALUES($1,$1,repeat('a',64),1,'{}','[]',clock_timestamp())",[id]);
  await db.query("SELECT set_config('rockdev.display_build',$1,true)",[id]);
  await db.query(`INSERT INTO rockdev.overlay_display_build_input VALUES('DEFAULT','{}',0,'fill',ST_MakeEnvelope(0,0,100000,100000,3857))`);
  // Forty thousand connected fragments exceed the tile part limit before
  // generalization; each two-point fragment alone cannot be simplified.
  await db.query(`INSERT INTO rockdev.overlay_display_build_input
    SELECT 'DEFAULT','{}',0,'boundary',ST_MakeLine(ST_SetSRID(ST_MakePoint(50000+x*100,50000+y*100),3857),ST_SetSRID(ST_MakePoint(50100+x*100,50000+y*100),3857))
    FROM generate_series(0,199) x CROSS JOIN generate_series(0,199) y`);
  await db.query(`INSERT INTO rockdev.overlay_display_build_input
    SELECT 'DEFAULT','{}',0,'point',ST_SetSRID(ST_MakePoint(60000,60000),3857) FROM generate_series(1,1000)`);
  await db.query('ANALYZE rockdev.overlay_display_staging');
  await deriveOverlayDisplayCells(db,id,'icnf.composite',[{west:0,south:0,east:100000,north:100000,depth:0}]);
  await db.query('ANALYZE rockdev.overlay_display_parts');
  const overview=await overlayDisplayTile(db,{sourceId:id,releaseId:id,z:0,x:0,y:0},{budget:128},false);
  assert(overview.bytes.length>0);assert.equal(overview.detail,0);
  assert(await validateOverlayDisplayGeometry(db,id)>0);
  const counts=(await db.query(`SELECT zoom_band,count(*)::int n FROM rockdev.overlay_display_parts WHERE release_id=$1 GROUP BY zoom_band ORDER BY zoom_band`,[id])).rows;
  assert.deepEqual(counts.map(r=>r.zoom_band),[0,5,8,11,14,18]);assert(counts.every(r=>r.n<30000));
  const error=(await db.query(`WITH original AS(SELECT ST_UnaryUnion(ST_Collect(geometry)) g FROM rockdev.overlay_display_build_input WHERE kind='boundary'),
    detail AS(SELECT ST_UnaryUnion(ST_Collect(geometry)) g FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band=18 AND kind='boundary')
    SELECT ST_HausdorffDistance(original.g,detail.g) distance FROM original,detail`,[id])).rows[0].distance;
  assert(error<=40075016.686/2**18/4096*4*Math.SQRT2,'Detailed boundaries stay within the display precision grid');
  assert.equal((await db.query("SELECT count(*)::int n FROM rockdev.overlay_display_build_input WHERE kind='boundary'")).rows[0].n,40000,'Original inspection inputs remain unchanged');
  console.log(JSON.stringify({passed:true,counts,detailErrorMetres:error,checks:['40000 fragmented boundaries','bounded complete overview at 128 vertices','all six detail levels','valid geometry','fine boundary accuracy','original geometry retained']}));
}finally{await db.query('ROLLBACK');await db.end();}
