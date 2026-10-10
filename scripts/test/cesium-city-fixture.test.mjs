import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cesiumCityFixture} from '../tests/cesium-city-fixture.mjs';
test('owned city fixture exercises hierarchical textured geometry at realistic cardinality',()=>{
  const city=cesiumCityFixture('https://fixture.invalid');
  assert(city.triangles>=170000);assert.equal(city.assets.size,33);assert.equal(city.tileset.root.children.length,16);
  for(const tile of city.tileset.root.children){assert.equal(tile.refine,'REPLACE');assert.equal(tile.children.length,1);}
  for(const glb of city.assets.values()){assert.equal(glb.readUInt32LE(0),0x46546c67);assert.equal(glb.readUInt32LE(8),glb.length);}
  for(const [name,glb] of city.assets){if(!name.includes('city-'))continue;
    const jsonLength=glb.readUInt32LE(12),gltf=JSON.parse(glb.subarray(20,20+jsonLength).toString()),binary=28+jsonLength;
    const read=(accessor,index,axis=0)=>{const view=gltf.bufferViews[gltf.accessors[accessor].bufferView];
      return glb.readFloatLE(binary+view.byteOffset+(index*3+axis)*4);};
    const indexView=gltf.bufferViews[3];
    for(let face=0;face<gltf.accessors[3].count;face+=3){
      const [a,b,c]=[0,1,2].map(n=>glb.readUInt32LE(binary+indexView.byteOffset+(face+n)*4));
      const u=[0,1,2].map(axis=>read(0,b,axis)-read(0,a,axis)),v=[0,1,2].map(axis=>read(0,c,axis)-read(0,a,axis));
      const cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
      assert(cross.reduce((sum,value,axis)=>sum+value*read(1,a,axis),0)>0,'Every triangle must face its declared outward normal');
    }
  }
  const high=cesiumCityFixture('https://fixture.invalid',{height:2000});assert.notDeepEqual(city.tileset.root.transform,high.tileset.root.transform);
});
