import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PMTiles} from 'pmtiles';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {osmRoadArchiveFixture} from '../tests/osm-road-archive-fixture.mjs';
test('owned road archive uses real PMTiles ranges and real MVT coordinates',async()=>{
  const {bytes,entries}=osmRoadArchiveFixture();
  const archive=new PMTiles({getKey:()=>'/owned-roads-fixture',getBytes:async(offset,length)=>({data:Uint8Array.from(bytes.subarray(offset,offset+length)).buffer})});
  assert.equal((await archive.getHeader()).numAddressedTiles,10);
  assert.equal((await archive.getMetadata()).vector_layers[0].id,'roads');
  for(const {z,x,y} of entries){
    const result=await archive.getZxy(z,x,y),tile=new VectorTile(new Pbf(result.data));
    const feature=tile.layers.roads.feature(0);assert.equal(feature.properties.kind,'major_road');
    assert.equal(tile.layers.trails.feature(0).properties.name,'Owned independent trail');
    const geometry=feature.toGeoJSON(x,y,z).geometry;assert.equal(geometry.type,'LineString');
    assert(geometry.coordinates[0][0]<-9.15&&geometry.coordinates[1][0]>-9.15);
  }
});
