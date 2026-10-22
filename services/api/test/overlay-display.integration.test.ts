import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {describe,expect,it} from 'vitest';
import {OVERLAY_DETAIL_LEVELS} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {DISPLAY_CELL_SQL} from '../src/rockdev/overlay-display-builder.js';
import {overlayDisplayTile} from '../src/rockdev/overlay-display-service.js';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function release(db:PoolClient){
  const id=randomUUID();
  await db.query(`INSERT INTO rockdev.overlay_display_releases(id,layer_id,fingerprint,processing_version,descriptor,source_bindings)
    VALUES($1,$2,$3,1,'{}','[]')`,[id,randomUUID(),id.replaceAll('-','').repeat(2)]);
  await db.query("SELECT set_config('rockdev.display_build',$1,true)",[id]);return id;
}
describe.skipIf(!file)('complete progressive vector display geometry',()=>{
  it('encodes multipart coverage, holes, source lines and points without exposing subdivision outlines',async()=>{
    await discoveryDatabaseFixture(file!,async db=>{
      const id=await release(db);
      await db.query(`INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,kind,geometry) VALUES
        ($1,8,'TEST','fill',ST_Difference(ST_MakeEnvelope(0,0,40000,40000,3857),ST_MakeEnvelope(10000,10000,20000,20000,3857))),
        ($1,8,'TEST','fill',ST_Multi(ST_MakeEnvelope(40000,0,60000,40000,3857))),
        ($1,8,'TEST','boundary',ST_GeomFromText('LINESTRING(0 0,60000 0)',3857)),
        ($1,8,'TEST','point',ST_SetSRID(ST_Point(30000,20000),3857))`,[id]);
      const tile=await overlayDisplayTile(db,{sourceId:randomUUID(),releaseId:id,z:9,x:256,y:255},{budget:500000},false);
      expect(tile.detail).toBe(8);
      const objects=new VectorTile(new Pbf(tile.bytes)).layers.objects!;
      const items=Array.from({length:objects.length},(_,i)=>objects.feature(i));
      expect(new Set(items.map(f=>f.properties.kind))).toEqual(new Set(['fill','boundary','point']));
      const fill=items.find(f=>f.properties.kind==='fill')!.toGeoJSON(256,255,9);
      const shape=(await db.query(`WITH g AS(SELECT ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1),4326),3857) geometry)
        SELECT ST_IsValid(geometry) valid,ST_Covers(geometry,ST_SetSRID(ST_Point(15000,15000),3857)) fills_hole,
          ST_Covers(geometry,ST_SetSRID(ST_Point(50000,20000),3857)) includes_second,
          ST_Area(geometry) area FROM g`,[JSON.stringify(fill.geometry)])).rows[0];
      expect(shape.fills_hole).toBe(false);expect(shape.includes_second).toBe(true);
      // Adjacent immutable parts share a boundary; the union is the complete
      // source coverage to within the tile's 19 m quantization precision.
      expect(Math.abs(shape.area-2_300_000_000)).toBeLessThan(4_000_000);
    });
  });
  it('reduces subpixel patches, keeps detailed coverage and joins independently built cells without gaps or overlaps',async()=>{
    await discoveryDatabaseFixture(file!,async db=>{
      const id=await release(db);
      await db.query(`INSERT INTO rockdev.overlay_display_build_input SELECT (1+(x+y)%2)::text,'{}',0,'fill',
        ST_MakeEnvelope(x*1250,y*1250,(x+1)*1250,(y+1)*1250,3857) FROM generate_series(0,39) x,generate_series(0,39) y`);
      for(const [west,east] of [[0,25000],[25000,50000]])await db.query(DISPLAY_CELL_SQL,[id,west,0,east,50000,'land.classification',OVERLAY_DETAIL_LEVELS]);
      const rows=(await db.query(`SELECT zoom_band,count(*)::int parts FROM rockdev.overlay_display_parts WHERE release_id=$1 GROUP BY zoom_band ORDER BY zoom_band`,[id])).rows;
      expect(rows[0].parts).toBeLessThan(16);expect(rows.at(-1).parts).toBeGreaterThanOrEqual(1600);
      expect((await db.query(`SELECT count(*)::int n FROM(SELECT ST_CoverageInvalidEdges(geometry) OVER(PARTITION BY zoom_band) g
        FROM rockdev.overlay_display_parts WHERE release_id=$1) p WHERE g IS NOT NULL AND NOT ST_IsEmpty(g)`,[id])).rows[0].n).toBe(0);
      const coverage=(await db.query(`SELECT ST_Equals(ST_UnaryUnion(ST_Collect(geometry)),
        ST_ReducePrecision(ST_MakeEnvelope(0,0,50000,50000,3857),40075016.686/4096*4)) equal
        FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band=0`,[id])).rows[0];
      expect(coverage.equal).toBe(true);
      const tile=await overlayDisplayTile(db,{sourceId:randomUUID(),releaseId:id,z:0,x:0,y:0},{budget:128},false);
      expect(tile.bytes.length).toBeGreaterThan(0);expect(tile.detail).toBe(0);
    });
  },30000);
  it('resolves finer geology and same-scale mixtures before generalization, retaining a hole in the finer coverage',async()=>{
    await discoveryDatabaseFixture(file!,async db=>{
      const id=await release(db);
      await db.query(`INSERT INTO rockdev.overlay_display_build_input VALUES
        ('SEDIMENTARY','{SEDIMENTARY}',1000000,'fill',ST_MakeEnvelope(0,0,100000,100000,3857)),
        ('METAMORPHIC','{METAMORPHIC}',50000,'fill',ST_Difference(ST_MakeEnvelope(0,0,50000,100000,3857),ST_MakeEnvelope(10000,10000,15000,15000,3857))),
        ('IGNEOUS','{IGNEOUS}',50000,'fill',ST_MakeEnvelope(20000,20000,30000,30000,3857))`);
      await db.query(DISPLAY_CELL_SQL,[id,0,0,100000,100000,'geology.rock-types',OVERLAY_DETAIL_LEVELS]);
      const at=async(x:number,y:number)=>(await db.query(`SELECT rock_type_ids,mixed FROM rockdev.overlay_display_parts
        WHERE release_id=$1 AND zoom_band=18 AND ST_Covers(geometry,ST_SetSRID(ST_Point($2,$3),3857))`,[id,x,y])).rows;
      expect(await at(75000,50000)).toEqual([{rock_type_ids:['SEDIMENTARY'],mixed:false}]);
      expect(await at(5000,50000)).toEqual([{rock_type_ids:['METAMORPHIC'],mixed:false}]);
      expect(await at(12500,12500)).toEqual([{rock_type_ids:['SEDIMENTARY'],mixed:false}]);
      expect(await at(25000,25000)).toEqual([{rock_type_ids:['IGNEOUS','METAMORPHIC'],mixed:true}]);
    });
  });
  it('keeps ownership conflicts explicit without turning unknown coverage into private ownership',async()=>{
    await discoveryDatabaseFixture(file!,async db=>{
      const id=await release(db);
      await db.query(`INSERT INTO rockdev.overlay_display_build_input VALUES
        ('UNKNOWN','{}',0,'fill',ST_MakeEnvelope(0,0,100000,100000,3857)),
        ('COMMUNAL','{}',0,'fill',ST_MakeEnvelope(0,0,60000,100000,3857)),
        ('STATE','{}',0,'fill',ST_MakeEnvelope(40000,0,80000,100000,3857))`);
      await db.query(DISPLAY_CELL_SQL,[id,0,0,100000,100000,'land.ownership',OVERLAY_DETAIL_LEVELS]);
      const at=async(x:number)=>(await db.query(`SELECT category FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band=18
        AND ST_Covers(geometry,ST_SetSRID(ST_Point($2,50000),3857))`,[id,x])).rows.map(r=>r.category);
      expect(await at(10000)).toEqual(['COMMUNAL']);expect(await at(50000)).toEqual(['CONFLICTING']);
      expect(await at(70000)).toEqual(['STATE']);expect(await at(90000)).toEqual(['UNKNOWN']);
    });
  });
});
