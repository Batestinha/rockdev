/** Bounded PostGIS regression: natural boundaries, shared seams and national fallback. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {buildNaturalLandOverviews,deriveNaturalLandBand,LAND_PARTITION_SQL} from '../../services/api/src/rockdev/land-display-generalization.js';
import {overlayDisplayTile} from '../../services/api/src/rockdev/overlay-display-service.js';
import {seedClassificationDetail} from '../../services/api/src/rockdev/overlay-display-builder.js';
const url=process.env.ROCKDEV_DISPLAY_FIXTURE_DATABASE_URL;
assert(url&&new URL(url).hostname==='127.0.0.1'&&new URL(url).port==='55491','Dedicated local fixture required');
const db=new pg.Client({connectionString:url});await db.connect();
const id=randomUUID(),checks:string[]=[];
try{
  await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='60s';SET LOCAL work_mem='8MB';SET LOCAL jit=off;SET LOCAL max_parallel_workers_per_gather=0");
  await db.query(`CREATE SCHEMA IF NOT EXISTS rockdev;CREATE OR REPLACE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$;`);
  await db.query(await readFile(new URL('../../db/migrations/313_vector_overlay_display.sql',import.meta.url),'utf8'));
  await db.query(await readFile(new URL('../../db/migrations/315_vector_overlay_build_statistics.sql',import.meta.url),'utf8'));
  await db.query("INSERT INTO rockdev.overlay_display_releases VALUES($1,$1,$2,1,'{}','[]',clock_timestamp())",[id,id.replaceAll('-','').repeat(2)]);
  const fixture=JSON.parse(await readFile(new URL('fixtures/overlay-display-collapsed-holes.json',import.meta.url),'utf8')) as {bounds:number[];features:{category:string;geometry:string}[]};
  for(const feature of fixture.features)await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry)
    SELECT $1,11,$2,'fill',g FROM ST_Subdivide(ST_SetSRID($3::geometry,3857),256) p(g)`,[id,feature.category,feature.geometry]);
  const [west,south,east,north]=fixture.bounds as [number,number,number,number],mid=(west+east)/2;
  await deriveNaturalLandBand(db,id,11,8,[{west,south,east:mid,north,depth:1},{west:mid,south,east,north,depth:1}]);
  await deriveNaturalLandBand(db,id,8,5,[{west,south,east:mid,north,depth:1},{west:mid,south,east,north,depth:1}]);
  await deriveNaturalLandBand(db,id,5,0,[{west:west-100,south:south-100,east:east+100,north:north+100,depth:0}]);
  const rows=(await db.query(`SELECT zoom_band,count(*)::int parts,sum(ST_NPoints(geometry))::int vertices,bool_and(ST_IsValid(geometry)) valid,
    sum(ST_Area(geometry))-ST_Area(ST_UnaryUnion(ST_Collect(geometry))) overlap
    FROM rockdev.overlay_display_parts WHERE release_id=$1 GROUP BY zoom_band ORDER BY zoom_band`,[id])).rows;
  assert(rows.every(r=>r.valid&&Math.abs(r.overlap)<0.001));
  assert.equal((await db.query(`SELECT count(*)::int n FROM(SELECT ST_CoverageInvalidEdges(geometry) OVER(PARTITION BY zoom_band) g
    FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band IN(5,8)) p WHERE g IS NOT NULL AND NOT ST_IsEmpty(g)`,[id])).rows[0].n,0);
  checks.push('real collapsed-hole fixture remains valid at each scale','neighbouring cells remain edge matched with no overlaps');
  const gridVertices=(await db.query(`SELECT count(*)::int total,count(*) FILTER(WHERE
    abs(ST_X(p.geom)/(40075016.686/power(2,5)/4096*4)-round(ST_X(p.geom)/(40075016.686/power(2,5)/4096*4)))<0.000001
    AND abs(ST_Y(p.geom)/(40075016.686/power(2,5)/4096*4)-round(ST_Y(p.geom)/(40075016.686/power(2,5)/4096*4)))<0.000001)::int grid
    FROM rockdev.overlay_display_parts d CROSS JOIN LATERAL ST_DumpPoints(geometry) p WHERE release_id=$1 AND zoom_band=5`,[id])).rows[0];
  assert(gridVertices.total>0&&gridVertices.grid/gridVertices.total<0.1);checks.push('overview boundaries are not snapped to the old kilometre grid');
  // The real regression window is smaller than a world-tile pixel. Exercise
  // visible national coverage separately rather than inflating that window to
  // an artificial display-grid square merely to keep it visible at zoom zero.
  const nation=randomUUID();
  await db.query("INSERT INTO rockdev.overlay_display_releases VALUES($1,$1,$2,1,'{}','[]',clock_timestamp())",[nation,nation.replaceAll('-','').repeat(2)]);
  await db.query(`WITH land AS(SELECT ST_Scale(ST_Buffer(ST_SetSRID(ST_Point(0,0),3857),200000,64),1,2) g),
    halves AS(SELECT i,ST_Translate(ST_Intersection(g,ST_MakeEnvelope(CASE i WHEN 0 THEN -300000 ELSE 0 END,-500000,
      CASE i WHEN 0 THEN 0 ELSE 300000 END,500000,3857)),-1000000,4500000) g FROM land,generate_series(0,1) i)
    INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry)
      SELECT $1,11,(i+1)::text,'fill',p.g FROM halves CROSS JOIN LATERAL ST_Subdivide(g,256) p(g)`,[nation]);
  await buildNaturalLandOverviews(db,nation);
  const tile=await overlayDisplayTile(db,{sourceId:nation,releaseId:nation,z:0,x:0,y:0},{budget:100000},false);
  assert(tile.bytes.length>0&&tile.detail===0);checks.push('hierarchical national fallback remains available');
  assert.equal((await db.query('SELECT count(DISTINCT zoom_band)::int n FROM rockdev.overlay_display_parts WHERE release_id=$1',[nation])).rows[0].n,4);
  assert((await db.query('SELECT 1 FROM rockdev.overlay_display_build_input WHERE scale=2 LIMIT 1')).rowCount);
  checks.push('national intermediate stays in transaction staging, outside published bands');
  const copy=randomUUID();
  await db.query("INSERT INTO rockdev.overlay_display_releases VALUES($1,$2,$3,1,'{}','[]',clock_timestamp())",[copy,nation,copy.replaceAll('-','').repeat(2)]);
  await db.query('INSERT INTO rockdev.overlay_display_activation(layer_id,release_id) VALUES($1,$1)',[nation]);
  assert.equal(await seedClassificationDetail(db,copy,{layer:{id:nation},bindings:[]}),false);
  await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,rock_type_ids,mixed,kind,geometry)
    SELECT release_id,band,category,rock_type_ids,mixed,kind,geometry FROM rockdev.overlay_display_parts CROSS JOIN unnest(ARRAY[14,18]) band
    WHERE release_id=$1 AND zoom_band=11`,[nation]);
  assert.equal(await seedClassificationDetail(db,copy,{layer:{id:nation},bindings:[{kind:'LAND',key:'cos2025',releaseId:randomUUID()}]}),false);
  assert.equal(await seedClassificationDetail(db,copy,{layer:{id:nation},bindings:[]}),true);
  assert.equal((await db.query(`SELECT count(*)::int n FROM(
    (SELECT zoom_band,category,ST_AsEWKB(geometry) FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band IN(11,14,18)
    EXCEPT ALL SELECT zoom_band,category,ST_AsEWKB(geometry) FROM rockdev.overlay_display_parts WHERE release_id=$2)
    UNION ALL (SELECT zoom_band,category,ST_AsEWKB(geometry) FROM rockdev.overlay_display_parts WHERE release_id=$2
    EXCEPT ALL SELECT zoom_band,category,ST_AsEWKB(geometry) FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band IN(11,14,18))) difference`,[nation,copy])).rows[0].n,0);
  checks.push('fine geometry reuse rejects incomplete bands and different source bindings','fine bands copy exactly without changing geometry');
  const zero=randomUUID(),collinear=JSON.parse(await readFile(new URL('fixtures/land-display-zero-area.json',import.meta.url),'utf8'));
  await db.query("INSERT INTO rockdev.overlay_display_releases VALUES($1,$1,$2,1,'{}','[]',clock_timestamp())",[zero,zero.replaceAll('-','').repeat(2)]);
  for(const feature of collinear.features)await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry)
    VALUES($1,11,$2,'fill',ST_SetSRID(ST_GeomFromGeoJSON($3),3857))`,[zero,feature.category,JSON.stringify(feature.geometry)]);
  const raw=(await db.query(LAND_PARTITION_SQL.replace('WHERE ST_Area(p.geom)>0',''),[zero,11,...collinear.bounds])).rows;
  assert(raw.some(f=>f.area===0),'The retained source fixture must reproduce the degenerate partition');
  const [zw,zs,ze,zn]=collinear.bounds;
  await deriveNaturalLandBand(db,zero,11,8,[{west:zw,south:zs,east:ze,north:zn,depth:0}]);
  const clean=(await db.query(`SELECT count(*)::int n,bool_and(ST_IsValid(geometry) AND ST_Area(geometry)>0) valid
    FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band=8`,[zero])).rows[0];
  assert(clean.n>0&&clean.valid);checks.push('zero-area polygonization debris is discarded while the complete coverage remains valid');
  console.log(JSON.stringify({passed:true,checks,rows,gridVertices}));
}finally{await db.query('ROLLBACK');await db.end();}
