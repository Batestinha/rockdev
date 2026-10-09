import {describe,expect,it} from 'vitest';
import {rasterMapLayers} from '../../../scripts/tests/map-layer-fixture.js';
import {shareMapLayerIdentity} from '../src/map-layer-identity.js';

describe('fresh map catalog with stable unchanged descriptors',()=>{
  it('retains descriptor identity without retaining stale catalog metadata',()=>{
    const next={...structuredClone(rasterMapLayers),revision:'8',generatedAt:'2026-10-09T12:00:00.000Z'};
    const shared=shareMapLayerIdentity(rasterMapLayers,next);
    expect(shared).toEqual(next);expect(shared.layers).toBe(rasterMapLayers.layers);
    expect(shared.revision).toBe('8');expect(shared.generatedAt).toBe(next.generatedAt);
  });
  it('keeps source versions, coverage, availability and rights changes',()=>{
    for(const change of [{revision:'8'},{availability:'UNAVAILABLE' as const},{offlineAllowed:false},
      {footprint:null},{sources:[]},{tiles:'/new/{z}/{x}/{y}.png'}]){
      const next=structuredClone(rasterMapLayers);Object.assign(next.layers[0]!,change);
      const shared=shareMapLayerIdentity(rasterMapLayers,next);
      expect(shared).toEqual(next);expect(shared.layers[0]).toBe(next.layers[0]);
      expect(shared.layers[1]).toBe(rasterMapLayers.layers[1]);
    }
  });
  it('preserves fresh ordering and removals',()=>{
    const next=structuredClone(rasterMapLayers);next.layers.reverse();
    const shared=shareMapLayerIdentity(rasterMapLayers,next);
    expect(shared).toEqual(next);expect(shared.layers[0]).toBe(rasterMapLayers.layers[1]);
    next.layers.pop();expect(shareMapLayerIdentity(rasterMapLayers,next)).toEqual(next);
    expect(shareMapLayerIdentity(rasterMapLayers,{...next,layers:[]}).layers).toEqual([]);
  });
  it('does not retain prior provider attribution or notes',()=>{
    const next=structuredClone(rasterMapLayers);next.layers[1]!.provider!.attribution='Updated credit';
    const shared=shareMapLayerIdentity(rasterMapLayers,next);
    expect(shared.layers[1]).toBe(next.layers[1]);expect(shared).toEqual(next);
  });
  it('uses a first response as-is',()=>expect(shareMapLayerIdentity(undefined,rasterMapLayers)).toBe(rasterMapLayers));
});
