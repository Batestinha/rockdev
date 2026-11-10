import {describe,it,expect} from 'vitest';
import {choose3DProvider,choosePreferred3DProvider,googleUnsupportedReason} from '../src/map-renderer-policy.js';
import type {Map3DConfiguration} from '@topomare/rockdev-contracts';
const configuration=(cesium=true,google=true):Map3DConfiguration=>({schemaVersion:2,providers:(['cesium-ion','google-maps'] as const).map(provider=>({
  provider,available:true,selectionRevision:1,accounts:[],budget:{provider,verified:true,allowed:provider==='cesium-ion'?cesium:google,
    monthlyLimit:1000,monthlyUsed:0,monthlyRemaining:1000,todayRelease:32,carriedBalance:0,availableToday:32,developmentUsed:0},
}))});
describe('retained renderer and bounded fallback policy',()=>{
  it('starts Cesium first, then Google, then 2D when new budgets are exhausted',()=>{
    expect(choose3DProvider(configuration(),{})).toBe('cesium-ion');
    expect(choose3DProvider(configuration(false),{})).toBe('google-maps');
    expect(choose3DProvider(configuration(false,false),{})).toBeUndefined();
  });
  it('retains Google even when Cesium replenishes; quota zero never evicts an admitted map',()=>{
    expect(choose3DProvider(configuration(),{'google-maps':true},'google-maps')).toBe('google-maps');
    expect(choose3DProvider(configuration(false,false),{'cesium-ion':true})).toBe('cesium-ion');
    expect(choose3DProvider(undefined,{'google-maps':true},'google-maps')).toBe('google-maps');
  });
  it('excludes the failed provider from a bounded fallback',()=>{
    expect(choose3DProvider(configuration(),{},'google-maps','cesium-ion')).toBe('google-maps');
    expect(choose3DProvider(configuration(true,false),{},'google-maps','cesium-ion')).toBeUndefined();
  });
  it('permits verified development at zero daily balance, but never zero monthly balance or an invalid grant',()=>{
    const config=configuration(false,false);config.development={active:true,remainingStarts:1};
    expect(choose3DProvider(config,{})).toBe('cesium-ion');
    config.providers[0]!.budget.monthlyRemaining=0;
    expect(choose3DProvider(config,{})).toBe('google-maps');
    config.providers[1]!.budget.monthlyRemaining=0;
    expect(choose3DProvider(config,{})).toBeUndefined();
    const invalid=configuration(false,false);invalid.development={active:false,remainingStarts:0};
    expect(choose3DProvider(invalid,{})).toBeUndefined();
  });
  it('explains the actual unavailable Google features',()=>{
    expect(googleUnsupportedReason({rasterStates:[{id:'ortofotos',visible:true,opacity:1}]})).toContain('cannot drape');
    expect(googleUnsupportedReason({selectingScanCells:true})).toContain('Drag-box');
    expect(googleUnsupportedReason({rasterStates:[{id:'ortofotos',visible:false,opacity:1}]})).toBeUndefined();
  });
  it('uses the existing capability fallback only for an approach view over its rendering budget',()=>{
    const coordinates:[number,number][]=Array.from({length:259},(_,i)=>[-9+i*.001,38]);
    const line={lineId:'a',coordinates,connectorRanges:[[0,1]] as [number,number][],preferred:false,choices:[]};
    const accessOverlay={sectorId:'s',parkings:[],lines:[line],onParking:()=>{},onPaths:()=>{}};
    expect(googleUnsupportedReason({accessOverlay})).toBeUndefined();
    line.connectorRanges=Array.from({length:129},(_,i)=>[i*2,i*2+1]);
    expect(googleUnsupportedReason({accessOverlay})).toContain('Continue in 2D or choose Cesium');
  });
  it('opens a pinned Google provider with an untouched Cesium bank and no development grant',()=>{
    expect(choosePreferred3DProvider(configuration(),{},'google-maps')).toBe('google-maps');
    expect(choosePreferred3DProvider(configuration(),{'cesium-ion':true},'google-maps')).toBe('google-maps');
    expect(choosePreferred3DProvider(configuration(),{'google-maps':true},'cesium-ion','google-maps')).toBe('cesium-ion');
  });
  it('never substitutes the other provider for an unavailable, exhausted or failed manual choice',()=>{
    expect(choosePreferred3DProvider(configuration(true,false),{},'google-maps')).toBeUndefined();
    expect(choosePreferred3DProvider(configuration(false,true),{},'cesium-ion')).toBeUndefined();
    expect(choosePreferred3DProvider(configuration(),{},'cesium-ion','cesium-ion','cesium-ion')).toBeUndefined();
    expect(choosePreferred3DProvider(undefined,{'cesium-ion':true},'google-maps')).toBeUndefined();
    const config=configuration();config.providers[1]!.budget.verified=false;
    expect(choosePreferred3DProvider(config,{},'google-maps')).toBeUndefined();
  });
  it('reuses either pinned map at zero budget and preserves ordinary automatic policy',()=>{
    for(const provider of ['cesium-ion','google-maps'] as const){
      expect(choosePreferred3DProvider(configuration(false,false),{[provider]:true},provider)).toBe(provider);
      expect(choosePreferred3DProvider(undefined,{[provider]:true},provider)).toBe(provider);
    }
    expect(choosePreferred3DProvider(configuration(),{},'automatic')).toBe('cesium-ion');
    expect(choosePreferred3DProvider(configuration(false,true),{},'automatic')).toBe('google-maps');
    expect(choosePreferred3DProvider(configuration(),{'google-maps':true},'automatic','google-maps')).toBe('google-maps');
  });
});
