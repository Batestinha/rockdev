import {describe,expect,it} from 'vitest';
import {buildMapNodesV1,mapHierarchyExpansion,type RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {preferMarkerHits,markerHit,osmMapHit,type MapHit} from '../src/map-hits.js';
import {placeAncestry} from '../src/PlaceHierarchyNavigation.js';
import {mapPointsGeoJson} from '../src/PlaceMap.js';

const hit=(id:string,kind:MapHit['kind']='PLACE'):MapHit=>({key:`${kind}:${id}`,kind,id,name:id,objectType:'SECTOR',geometry:{type:'Point',coordinates:[0,0]}});
const container=(placeId:string,kind:RockdevPlaceV4['kind'],parentPlaceId:string|null,point:[number,number]=[-9,38])=>({
  placeId,kind,parentPlaceId,name:placeId,lifecycle:'DEVELOPMENT_STARTED',labelPoint:{type:'Point',coordinates:point},
} as RockdevPlaceV4);
const boulder=(placeId:string,parentPlaceId:string,point:[number,number])=>({
  placeId,kind:'BOULDER',parentPlaceId,name:placeId,featureKind:'BOULDER',lifecycle:'DEVELOPMENT_STARTED',location:{type:'Point',coordinates:point},
} as RockdevPlaceV4);

describe('container drill-down',()=>{
  it('lets a tapped marker win over the road and footprint beneath it',()=>{
    const road=osmMapHit('ROAD','r',{type:'LineString',coordinates:[[0,0],[1,1]]},{osmWayId:'1'});
    const collection={hits:[markerHit(hit('sector')),hit('area'),road],truncated:false};
    expect(preferMarkerHits(collection).hits.map(item=>item.id)).toEqual(['sector']);
  });
  it('still offers every hit when no marker was tapped, and every marker when several were',()=>{
    const road=osmMapHit('ROAD','r',{type:'LineString',coordinates:[[0,0],[1,1]]},{osmWayId:'1'});
    expect(preferMarkerHits({hits:[hit('area'),road],truncated:false}).hits).toHaveLength(2);
    expect(preferMarkerHits({hits:[markerHit(hit('a')),markerHit(hit('b')),road],truncated:false}).hits.map(item=>item.id)).toEqual(['a','b']);
  });
  it('derives the ancestry trail from loaded places and stops at missing parents or cycles',()=>{
    const places=[container('r','REGION',null),container('a','AREA','r'),container('s','SECTOR','a')];
    expect(placeAncestry(boulder('b','s',[-9,38]),places).map(item=>item.placeId)).toEqual(['r','a','s']);
    expect(placeAncestry(boulder('b','missing',[-9,38]),places)).toEqual([]);
    const cycle=[container('x','AREA','y'),container('y','AREA','x')];
    expect(placeAncestry(container('z','SECTOR','x'),cycle).map(item=>item.placeId)).toEqual(['y','x']);
  });
  // Core 227fc4a (2026-11-06, stable display geography): a container keeps its own label point while any descendant is visible.
  it('keeps an off-screen container at its own label point while a descendant is visible',()=>{
    const places=[container('s','SECTOR',null,[-9.0,38.0]),boulder('far','s',[-8.80,38.0]),boulder('near','s',[-8.90,38.0]),boulder('zfar','s',[-8.85,38.0])];
    const node=buildMapNodesV1(places,10,{west:-8.95,south:37.9,east:-8.7,north:38.1}).find(item=>item.key==='place:s');
    expect(node?.point).toEqual([-9.0,38.0]);
  });
  it('dims markers outside the selected branch but not its ancestors or contents',()=>{
    const places=[container('r','REGION',null),container('a','AREA','r'),container('other','AREA','r',[-8.9,38.1]),container('s','SECTOR','a',[-9.01,38.01])];
    const features=mapPointsGeoJson(places,'a',22,undefined,undefined,[],mapHierarchyExpansion(places,'a')).features;
    const dimmed=Object.fromEntries(features.map(feature=>[feature.properties?.id,feature.properties?.dimmed]));
    expect(dimmed).toMatchObject({other:true,s:false});
  });
});
