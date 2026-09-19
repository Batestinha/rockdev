import {expect,it} from 'vitest';
import {DiscoveryRasterPreparationSchema} from '../src/rockdev-discovery-learning.js';

it('binds an optional mapped settlement footprint to immutable scan preparation',()=>{
  const source={sourceId:'fixture',sourceVersion:'1',nativeCrs:'EPSG:3763',resolutionMetres:.5,
    license:'fixture',attribution:'fixture',analysisAllowed:true,assets:[{fileName:'source.tif',sha256:'a'.repeat(64),byteSize:1024,metricBounds:[0,0,512,512]}]};
  const prepared=DiscoveryRasterPreparationSchema.parse({source,cell:{bounds:[0,0,512,512],haloMetres:256},
    sourceManifestSha256:'b'.repeat(64),settlementMask:{type:'Polygon',coordinates:[[[0,0],[8,0],[8,16],[0,16],[0,0]]]}});
  expect(prepared.settlementMask?.type).toBe('Polygon');
});
