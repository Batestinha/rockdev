import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {geologyContains,LAND_OVERLAYS} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {landSnapshotFixture,rectangle} from './land-snapshot-fixture.js';
import {LAND_TILE_SQL,landOverlayCatalog,LandOverlayService} from '../src/rockdev/land-overlay-service.js';
import {LandContextService,LandOverlayDetailError,OWNERSHIP_SOURCE_VALUES} from '../src/rockdev/land-context-service.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const z=12,x=1944,y=1573,scale=2**z;
const lng=(f:number)=>(x+f)/scale*360-180,lat=(f:number)=>Math.atan(Math.sinh(Math.PI*(1-2*(y+f)/scale)))*180/Math.PI;
const shape=(left:number,bottom:number,right:number,top:number)=>rectangle(lng(left),lat(bottom),lng(right),lat(top));
function decode(tile:Buffer){const objects=new VectorTile(new Pbf(tile)).layers.objects!;return Array.from({length:objects.length},(_,i)=>objects.feature(i).toGeoJSON(x,y,z));}
describe.skipIf(!file)('bounded land classification and ownership tiles',()=>{
  it('unions duplicate evidence, preserves holes, marks conflicts and never infers private ownership',async()=>{
    await discoveryDatabaseFixture(file!,async(db)=>{
      await db.query('SET LOCAL ROLE rockdev_api');
      const communal=shape(.1,.9,.6,.1),state=shape(.4,.9,.8,.1);
      communal.coordinates.push(shape(.2,.7,.3,.6).coordinates[0]!);
      const parts=[{category:'COMMUNAL',geometry:communal},{category:'COMMUNAL',geometry:communal},{category:'STATE',geometry:state},{category:'UNKNOWN',geometry:shape(.05,.95,.95,.05)}];
      const row=(await db.query(LAND_TILE_SQL,[z,x,y,JSON.stringify(parts),[],JSON.stringify(OWNERSHIP_SOURCE_VALUES),true])).rows[0];
      const decoded=decode(row.tile);expect(decoded.map(f=>f.properties.category).sort()).toEqual(['COMMUNAL','CONFLICTING','STATE','UNKNOWN']);
      const memberships=(a:number,b:number)=>decoded.filter(f=>geologyContains([lng(a),lat(b)],f.geometry as never)).map(f=>f.properties.category);
      expect(memberships(.15,.5)).toEqual(['COMMUNAL']);expect(memberships(.5,.5)).toEqual(['CONFLICTING']);
      expect(memberships(.7,.5)).toEqual(['STATE']);expect(memberships(.9,.5)).toEqual(['UNKNOWN']);expect(memberships(.25,.65)).toEqual(['UNKNOWN']);
      // One category must also work without a conflict geometry (empty SRID).
      const single=(await db.query(LAND_TILE_SQL,[z,x,y,JSON.stringify(parts.slice(0,2)),[],JSON.stringify(OWNERSHIP_SOURCE_VALUES),true])).rows[0];
      expect(decode(single.tile).map(f=>f.properties.category)).toEqual(['COMMUNAL']);
    });
  });
  it('serves the retained COS edition, includes surface water in classification, enforces zoom and revocation even after a cache hit',async()=>{
    await discoveryDatabaseFixture(file!,async(db,pool)=>{
      const fixture=await landSnapshotFixture(db,'cos2025',[{geometry:shape(.1,.8,.5,.2),properties:{cos25v1_n1_c:'6'}},{geometry:shape(.5,.8,.9,.2),properties:{cos25v1_n1_c:'9'}}]);
      try{
        await db.query('SET LOCAL ROLE rockdev_api');const catalog=await landOverlayCatalog(db);expect(catalog).toHaveLength(1);
        const layer=catalog[0]!;expect(layer.id).toBe(LAND_OVERLAYS.classification.id);expect(layer.status).toBe('READY');
        const service=new LandOverlayService(new LandContextService(pool)),params={sourceId:layer.id,snapshotId:layer.snapshotId,z,x,y};
        const tile=await service.tile(db,params);expect(decode(tile).map(f=>f.properties.category).sort()).toEqual(['6','9']);
        expect(await service.tile(db,params)).toBe(tile);
        await expect(service.tile(db,{...params,z:8,x:120,y:98})).rejects.toBeInstanceOf(LandOverlayDetailError);
        await expect(service.tile(db,{...params,snapshotId:randomUUID()})).rejects.toMatchObject({code:'overlay_object_unavailable'});
        await db.query("UPDATE rockdev.land_data_sources SET enabled=false WHERE key='cos2025'");
        expect(await landOverlayCatalog(db)).toEqual([]);await expect(service.tile(db,params)).rejects.toMatchObject({code:'overlay_object_unavailable'});
      }finally{await fixture.cleanup();}
    });
  });
});
