import {describe,it,expect} from 'vitest';
import {offlineRockVectors} from '../src/offline-rock-vectors-core.js';
import {authorityRouteProperties,authorityRouteSources,routeTiles} from '../src/authority-routes.js';
import {authorityRouteHit,osmMapHit,collectMapHits} from '../src/map-hits.js';
import {authorityRouteFixture} from '../../../scripts/tests/authority-route-fixture.js';
import {filterThematicFeatures,readThematicStates} from '../src/thematic-preferences.js';
import {ROCK_TYPES_OVERLAY_ID,type OfflineLnegRegion,type OverlayLayer} from '@topomare/rockdev-contracts';
const rect=(w:number,s:number,e:number,n:number):[number,number][][]=>[[[w,s],[e,s],[e,n],[w,n],[w,s]]];
const feature=(name:string,scale:50000|1000000,coordinates:[number,number][][])=>({unit:{collectionId:'lneg-'+scale,featureId:name,scale,name,lithology:name,age:null},geometry:{type:'Polygon' as const,coordinates}});
const region:OfflineLnegRegion={schemaVersion:2,contract:'topomare.rockdev.offline-geology.v2',releaseId:'10000000-0000-4000-8000-000000000001',revision:'9',manifestSha256:'a'.repeat(64),observedAt:'2026-10-15T12:00:00Z',bounds:{west:-9,south:39,east:-7,north:41},maps:[],
  features:[feature('sandstone',1000000,rect(-10,38,-6,42)),feature('limestone',50000,[...rect(-8.8,39.2,-7.2,40.8),...rect(-8.2,39.8,-7.8,40.2)]),feature('schist',50000,rect(-7.6,40.4,-7.1,40.9))]};
const contains=(geometry:GeoJSON.Geometry,x:number,y:number)=>{
 const ring=(r:GeoJSON.Position[])=>{let inside=false;for(let i=0,j=r.length-1;i<r.length;j=i++){
   const a=r[i]!,b=r[j]!;if((a[1]!>y)!==(b[1]!>y)&&x<(b[0]!-a[0]!)*(y-a[1]!)/(b[1]!-a[1]!)+a[0]!)inside=!inside;}return inside;};
 return geometry.type==='MultiPolygon'&&geometry.coordinates.some(p=>ring(p[0]!)&&!p.slice(1).some(ring));
};
describe('vector map updates',()=>{
 it('keeps precise scale precedence, holes, mixed rocks and saved-area clipping before filters',()=>{
  const features=offlineRockVectors(region,{...region.bounds,zoom:8});
  const types=(x:number,y:number)=>features.filter(f=>contains(f.geometry,x,y)).flatMap(f=>f.rockTypeIds??[]);
  expect(types(-8.5,39.5)).toEqual(['limestone']);expect(types(-8,40)).toEqual(['sandstone']);expect(types(-7.4,40.6)).toEqual(['limestone','schist']);
  expect(types(-9.5,39.5)).toEqual([]);
  const layer={id:ROCK_TYPES_OVERLAY_ID,key:'geology.rock-types'} as OverlayLayer;
  const filtered=filterThematicFeatures(features,[layer],{},['sandstone']);expect(filtered.filter(f=>contains(f.geometry,-8.5,39.5))).toEqual([]);
  expect(filterThematicFeatures(features,[layer],{},[])).toEqual([]);
 });
 it('does not infer official status from OSM tags, names, or overlap',()=>{
  const {source,properties}=authorityRouteFixture(),geometry:GeoJSON.LineString={type:'LineString',coordinates:[[-8,40],[-8.1,40.1]]};
  expect(authorityRouteProperties(JSON.stringify(properties),source)).toEqual(properties);
  expect(()=>authorityRouteProperties(JSON.stringify({...properties,sourceId:'authority-routes-other'}),source)).toThrow();
  expect(()=>authorityRouteProperties(JSON.stringify({...properties,checkedAt:'2020-01-01T00:00:00Z'}),source)).toThrow();
  const ordinary=osmMapHit('TRAIL','1',geometry,{foot:'official',name:properties.name,route:'hiking'});
  expect(ordinary.kind).toBe('TRAIL');expect(ordinary.properties?.authorityRoute).toBeUndefined();
  const second=authorityRouteFixture('mirandela');expect(collectMapHits([authorityRouteHit(properties,geometry),authorityRouteHit(second.properties,geometry),ordinary]).hits).toHaveLength(3);
  expect(routeTiles(source,{west:-180,east:180,south:-85,north:85,zoom:0}).length).toBeGreaterThan(0);
  expect(authorityRouteSources({sources:[source]} as never,false)).toEqual([]);
 });
 it('migrates legacy rock opacity and visibility without erasing original preferences',()=>{
  const data=new Map([['rockdev-map-underlays-v3',JSON.stringify([{id:'lneg-rock-types',visible:true,opacity:.3}])]]);
  const storage={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>data.set(k,v)};
  const states=readThematicStates(storage,false);expect(data.has('rockdev-map-underlays-v3')).toBe(true);
  expect(states.find(s=>s.id===ROCK_TYPES_OVERLAY_ID)).toEqual({id:ROCK_TYPES_OVERLAY_ID,visible:true,opacity:.3});
 });
});
