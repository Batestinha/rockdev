import {describe,expect,it} from 'vitest';
import {OWNER_FRAMED_KINDS,ancestorFrame,ownerFrameGeometry,ownerPlacesItself,selectedParkingMarker} from '../src/record-frame.js';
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

// Core 2.9.0 "Por localizar" (e7 for the user, 2026-11-21): a record nothing places opens on its nearest LOCATED ancestor,
// never at world zoom and with no pin, as RockDB's ancestorFrames.
describe('the ancestor that frames a record nothing places',()=>{
  const item=(kind:string,over:Record<string,unknown>={})=>({id:'00000000-0000-4000-8000-000000000001',kind,name:kind,parentId:null,
    lifecycle:'DEVELOPMENT_STARTED',geometry:null,extent:null,details:{},...over}) as never;
  it('a rock frames by its geometry, exactly as a climb\'s rock since 2.8.2',()=>{
    expect(ancestorFrame(item('BOULDER',{geometry:point}))).toEqual({geometry:point});
    expect(ancestorFrame(item('CLIFF',{geometry:point,extent}))).toEqual({geometry:extent});
    expect(ancestorFrame(item('BOULDER'))).toBeUndefined();
    expect(ancestorFrame(item('BOULDER',{geometry:point,lifecycle:'ARCHIVED'}))).toBeUndefined();
  });
  it('a container frames by its own opening rule; a sketch or missing point never counts as located',()=>{
    const outlined=ancestorFrame(item('SECTOR',{extent}));
    expect(outlined&&'node' in outlined?outlined.node.node.bounds:undefined).toEqual([[-9.1,38.44],[-9.09,38.45]]);
    expect(ancestorFrame(item('AREA',{details:{openingBounds:[[-8.2,40.6],[-8.0,40.8]]}}))).toMatchObject({node:{node:{kind:'PLACE'}}});
    expect(ancestorFrame(item('AREA',{geometry:point}))).toMatchObject({node:{node:{point:point.coordinates}}});
    expect(ancestorFrame(item('SECTOR',{geometry:point,details:{sketch:true}}))).toBeUndefined();
    expect(ancestorFrame(item('SECTOR'))).toBeUndefined();
    for(const kind of ['PARKING','APPROACH','PROBLEM','ROUTE'])expect(ancestorFrame(item(kind,{geometry:point}))).toBeUndefined();
  });
  it('only a record the owner does not place walks up (Bosque Encantado: no point, outline or opening box)',()=>{
    expect(ownerPlacesItself(item('SECTOR'))).toBe(false);
    expect(ownerPlacesItself(item('SECTOR',{extent}))).toBe(true);
    expect(ownerPlacesItself(item('AREA',{details:{openingBounds:[[-8.2,40.6],[-8.0,40.8]]}}))).toBe(true);
    expect(ownerPlacesItself(item('BOULDER',{geometry:point}))).toBe(true);
    expect(ownerPlacesItself(item('BOULDER',{geometry:point,lifecycle:'ARCHIVED'}))).toBe(false);
  });
});
