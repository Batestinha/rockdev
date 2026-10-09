import {describe,it,expect} from 'vitest';
import {collectSpatialMapHits,geometryHit,type MapHitProjection} from '../src/map-hit-spatial.js';
import {googleMapHitProjection} from '../src/google-map-hit-projection.js';
import type {GoogleMapElement} from '../src/google-maps-loader.js';
import type {MapHit} from '../src/map-hits.js';
const identity:MapHitProjection=coordinate=>[coordinate[0]!,coordinate[1]!];
const square:GeoJSON.Polygon={type:'Polygon',coordinates:[[[0,0],[100,0],[100,100],[0,100],[0,0]],[[40,40],[60,40],[60,60],[40,60],[40,40]]]};
describe('application vector hit collection for native 3D clicks',()=>{
  it('honors polygon holes and includes border hits',()=>{
    expect(geometryHit(square,[20,20],identity)).toBe(true);
    expect(geometryHit(square,[50,50],identity)).toBe(false);
    expect(geometryHit(square,[40,50],identity)).toBe(true);
    expect(geometryHit(square,[120,50],identity)).toBe(false);
  });
  it('handles line and point tolerances separately',()=>{
    expect(geometryHit({type:'LineString',coordinates:[[0,0],[100,0]]},[20,4],identity)).toBe(true);
    expect(geometryHit({type:'LineString',coordinates:[[0,0],[100,0]]},[20,8],identity)).toBe(false);
    expect(geometryHit({type:'Point',coordinates:[0,0]},[18,0],identity,20)).toBe(true);
  });
  it('combines cross-type hits with the native picked feature without activating anything',()=>{
    const hits:MapHit[]=[{key:'poi:1',kind:'POI',id:'1',name:'Water',objectType:'POI',geometry:{type:'Point',coordinates:[20,20]}},
      {key:'scan:2',kind:'SCAN_CELL',id:'2',name:'Cell',objectType:'Scan cell',geometry:square}];
    const collection=collectSpatialMapHits(hits.map(hit=>({geometry:hit.geometry,hits:()=>[hit]})),[20,20],identity,[hits[0]!]);
    expect(collection.hits).toHaveLength(2);expect(collection.coordinate).toEqual([20,20]);
  });
  it('uses range, heading and tilt without changing the native camera',()=>{
    const map={center:{lat:38,lng:-9},heading:0,tilt:45,range:1000,fov:35} as GoogleMapElement;
    const project=googleMapHitProjection(map,800);
    expect(project([-9,38])).toEqual([0,-0]);
    expect(project([-8.999,38])![0]).toBeGreaterThan(0);
    expect(project([-9,38.001])![1]).toBeLessThan(0);
    expect(map.center).toEqual({lat:38,lng:-9});expect(map.range).toBe(1000);
  });
});
