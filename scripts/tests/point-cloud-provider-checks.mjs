import assert from 'node:assert/strict';
import {normalizeFeature} from '../../services/dgt-acquisition-agent/src/provider.ts';

// Runs behind the browser acceptance HTTP boundary against retained official
// metadata. No provider credentials, network downloads or production writes.
export function pointCloudProviderChecks(document) {
  const feature=document.features[0],checks=[];
  assert.equal(feature.collection,'LAZ');
  const policy={collectionKey:'LIDAR_LAZ',collectionId:'LAZ',allowedAssetKeys:['data'],
    allowedOrigins:['https://cdd.dgterritorio.gov.pt'],allowedPathPrefixes:['/dgt-be/v1/download/']};
  const check=(name,fn)=>{fn();checks.push({name,passed:true});};
  let result;
  check('official-laz-item-accepted',()=>{result=normalizeFeature(feature,policy);assert.equal(result.mediaType,'application/vnd.laszip');
    assert.equal(result.inventory.itemId,feature.id);assert.equal(result.inventory.estimatedBytes,feature.properties['file:size']);});
  check('horizontal-footprint-keeps-source-precision',()=>assert.deepEqual(result.inventory.footprint.coordinates,
    [feature.geometry.coordinates[0].map(point=>point.slice(0,2))]));
  check('raster-cannot-substitute-for-laz',()=>{const changed=structuredClone(feature);changed.assets.data.type='image/tiff';
    assert.throws(()=>normalizeFeature(changed,policy),/not reviewed LAZ/u);});
  check('laz-cannot-substitute-for-raster',()=>assert.throws(()=>normalizeFeature(feature,{...policy,collectionKey:'MDT_50CM'}),/not a GeoTIFF/u));
  check('altitude-change-invalidates-source-identity',()=>{const changed=structuredClone(feature);changed.geometry.coordinates[0][1][2]+=.001;
    assert.notEqual(normalizeFeature(changed,policy).inventory.stableMetadataSha256,result.inventory.stableMetadataSha256);});
  check('point-dimensions-bound-to-source-identity',()=>{const changed=structuredClone(feature);changed.properties['pc:schemas'][0].size+=1;
    assert.notEqual(normalizeFeature(changed,policy).inventory.stableMetadataSha256,result.inventory.stableMetadataSha256);});
  check('malformed-4d-footprint-rejected',()=>{const changed=structuredClone(feature);changed.geometry.coordinates[0][1].push(5);
    assert.throws(()=>normalizeFeature(changed,policy));});
  check('unclosed-footprint-rejected',()=>{const changed=structuredClone(feature);changed.geometry.coordinates[0].at(-1)[0]+=.001;
    assert.throws(()=>normalizeFeature(changed,policy));});
  check('mixed-dimensions-rejected',()=>{const changed=structuredClone(feature);changed.geometry.coordinates[0][1].pop();
    assert.throws(()=>normalizeFeature(changed,policy));});
  check('legacy-2d-raster-remains-readable',()=>{const changed=structuredClone(feature);changed.assets.data.type='image/tiff';
    changed.geometry.coordinates=changed.geometry.coordinates.map(ring=>ring.map(point=>point.slice(0,2)));
    const legacy=normalizeFeature(changed,{...policy,collectionKey:'MDT_50CM'});assert.deepEqual(legacy.inventory.footprint,changed.geometry);});
  return {passed:true,checks,sourceItemId:feature.id,scope:'Retained official provider metadata; no field accuracy claim'};
}
