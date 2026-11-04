import {describe,expect,it} from 'vitest';
import type {OverlayLayer} from '@topomare/rockdev-contracts';
import {availableMapOverlays,placeNameOnMap} from '../src/map-overlay-policy.js';
describe('available map overlays',()=>{
  it('keeps usable retained editions and hides unavailable, empty or rights-gated datasets',()=>{
    const layer={status:'READY',tiles:'/tiles/{z}/{x}/{y}.mvt',snapshotId:'retained',featureCount:1} as OverlayLayer;
    const available=[layer,{...layer,status:'STALE' as const}];
    const hidden=[...(['PENDING','UNAVAILABLE','RIGHTS_REVIEW'] as const).map(status=>({...layer,status})),
      {...layer,tiles:null},{...layer,snapshotId:null},{...layer,featureCount:0}];
    expect(availableMapOverlays([...available,...hidden])).toEqual(available);
  });
});
describe('place names on the map',()=>{
  it('names boulders only when close, and respects the names switch',()=>{
    for(const kind of ['REGION','AREA','SECTOR'])expect(placeNameOnMap(kind,10)).toBe(true);
    expect(placeNameOnMap('BOULDER',17.9)).toBe(false);expect(placeNameOnMap('BOULDER',18)).toBe(true);
    expect(placeNameOnMap('SECTOR',18,false)).toBe(false);expect(placeNameOnMap('BOULDER',18,false)).toBe(false);
  });
});
