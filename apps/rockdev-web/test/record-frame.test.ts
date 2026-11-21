import {describe,expect,it} from 'vitest';
import {OWNER_FRAMED_KINDS,ownerFrameGeometry,selectedParkingMarker} from '../src/record-frame.js';
import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';

// 2026-11-21 browser check: Rockdev opened Telpark Praia da Califórnia and the route Diedrito at country zoom, RockDB at 16.
// A parking (or a cliff, an approach) is not a Rockdev place, so only the owner's record places it; a climb frames its rock.
const point={type:'Point' as const,coordinates:[-9.09529,38.44282] as [number,number]};
const extent={type:'Polygon' as const,coordinates:[[[-9.1,38.44],[-9.09,38.44],[-9.09,38.45],[-9.1,38.44]]] as [number,number][][]};
describe('where the map frames an owner record (2.8.2, as RockDB)',()=>{
  it('a parking frames its point',()=>{expect(ownerFrameGeometry({kind:'PARKING',lifecycle:'DEVELOPMENT_ADVANCED',geometry:point,extent:null})).toEqual(point);});
  it('a cliff or a sector frames its extent before its point',()=>{
    expect(ownerFrameGeometry({kind:'CLIFF',lifecycle:'DEVELOPMENT_ADVANCED',geometry:point,extent})).toEqual(extent);});
  it('a climb, an archived record or no record frames nothing',()=>{
    for(const kind of ['PROBLEM','ROUTE','PITCH'])expect(ownerFrameGeometry({kind,lifecycle:'DEVELOPMENT_ADVANCED',geometry:point,extent:null})).toBeUndefined();
    expect(ownerFrameGeometry({kind:'PARKING',lifecycle:'ARCHIVED',geometry:point,extent:null})).toBeUndefined();
    expect(ownerFrameGeometry({kind:'PARKING',lifecycle:'DEVELOPMENT_ADVANCED',geometry:null,extent:null})).toBeUndefined();
    expect(ownerFrameGeometry(undefined)).toBeUndefined();
  });
});

// e7, 11-21: Rockdev frames Telpark but drew no marker (its sectors are archived, so no live sector's access lists it); RockDB draws one.
const parkingView=(record:Record<string,unknown>)=>({record:{id:'p1',kind:'PARKING',name:'Telpark Praia da Califórnia',stage:'DEVELOPMENT_ADVANCED',
  spatial:{point,precision:'PRECISE'},...record}}) as unknown as RecordViewV2;
describe('the selected parking marker (as RockDB)',()=>{
  it('stands where the owner item places it, named as the record',()=>{
    expect(selectedParkingMarker(parkingView({}),{kind:'PARKING',lifecycle:'DEVELOPMENT_ADVANCED',geometry:point,extent:null}))
      .toEqual({parkingId:'p1',name:'Telpark Praia da Califórnia',estimated:false,obsolete:false,unverifiedName:false,coordinate:[-9.09529,38.44282]});
  });
  it('offline, at the saved record point; estimated and obsolete carried',()=>{
    const marker=selectedParkingMarker(parkingView({parkingEstimate:{basis:'NEARBY_ROAD'},obsolete:{reason:'LEGACY_PIPELINE'}}));
    expect(marker?.coordinate).toEqual([-9.09529,38.44282]);expect(marker?.estimated).toBe(true);expect(marker?.obsolete).toBe(true);
  });
  it('none for an archived parking, a parking without a point, or any other record',()=>{
    expect(selectedParkingMarker(parkingView({stage:'ARCHIVED'}))).toBeUndefined();
    expect(selectedParkingMarker(parkingView({}),{kind:'PARKING',lifecycle:'ARCHIVED',geometry:point,extent:null})).toBeUndefined();
    expect(selectedParkingMarker(parkingView({spatial:{point:null,precision:'UNKNOWN'}}))).toBeUndefined();
    expect(selectedParkingMarker(parkingView({kind:'SECTOR'}))).toBeUndefined();
  });
});

describe('which records take the owner geometry for framing',()=>{
  it('parkings and approaches do; boulders, cliffs and containers keep the hierarchy framing (RockDB zooms: 15.25 sector, 18 cliff)',()=>{
    for(const kind of ['PARKING','APPROACH'])expect(OWNER_FRAMED_KINDS.has(kind)).toBe(true);
    for(const kind of ['BOULDER','CLIFF','SECTOR','AREA','REGION','PROBLEM','ROUTE'])expect(OWNER_FRAMED_KINDS.has(kind)).toBe(false);
  });
});
