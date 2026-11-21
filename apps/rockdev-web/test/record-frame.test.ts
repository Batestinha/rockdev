import {describe,expect,it} from 'vitest';
import {ownerFrameGeometry} from '../src/record-frame.js';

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
