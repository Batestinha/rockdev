import {describe,it,expect} from 'vitest';
import {discoveryGeoJson} from '../src/discovery-geojson.js';
const point={type:'Feature',id:'stable-1',geometry:{type:'Point',coordinates:[-9,38]},properties:{title:'Survey rock',number:12}};
const collection=(features:unknown[])=>({type:'FeatureCollection',features});
describe('GeoJSON discovery imports',()=>{
  it('maps stable identities and names without assigning a terrain classification',()=>{
    expect(discoveryGeoJson(collection([point]),{idField:'number',nameField:'title'})).toMatchObject({invalid:0,total:1,
      records:[{scope:'DIRECT',recordKey:'12',label:'Survey rock',recordUrl:null}]});
  });
  it('counts duplicate, unsupported, missing-id and invalid-coordinate records',()=>{
    const result=discoveryGeoJson(collection([point,point,{...point,id:undefined},{...point,id:'bad',geometry:{type:'LineString',coordinates:[]}},
      {...point,id:'outside',geometry:{type:'Point',coordinates:[500,38]}}]),{});
    expect(result.records).toHaveLength(1);expect(result.invalid).toBe(4);
  });
  it('rejects provider pagination metadata so a partial file cannot remove the rest of a source',()=>{
    for(const extra of [{numberMatched:2},{numberReturned:2},{exceededTransferLimit:true},{links:[{rel:'next'}]}])
      expect(()=>discoveryGeoJson({...collection([point]),...extra},{})).toThrow('complete GeoJSON snapshot');
  });
  it('preserves polygon holes',()=>{
    const rings=[[[0,0],[.01,0],[.01,.01],[0,.01],[0,0]],[[.001,.001],[.001,.002],[.002,.002],[.002,.001],[.001,.001]]];
    const result=discoveryGeoJson(collection([{...point,geometry:{type:'Polygon',coordinates:rings}}]),{});
    expect(result).toMatchObject({invalid:0,records:[{scope:'AREA',areaType:'UNCLASSIFIED',footprint:{coordinates:rings}}]});
  });
});
