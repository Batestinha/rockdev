import {it,expect,vi} from 'vitest';
import type {GeoJSONSource} from 'maplibre-gl';
import {setMapSourceData} from '../src/map-source-data.js';
it('retains identical map data across refreshes and replaces changed data once',()=>{
  const setData=vi.fn(),source={setData} as unknown as GeoJSONSource;
  const data:GeoJSON.FeatureCollection={type:'FeatureCollection',features:[]};
  setMapSourceData(source,data);setMapSourceData(source,structuredClone(data));
  expect(setData).toHaveBeenCalledTimes(1);
  setMapSourceData(source,{type:'FeatureCollection',features:[{type:'Feature',geometry:{type:'Point',coordinates:[-8,39]},properties:{}}]});
  expect(setData).toHaveBeenCalledTimes(2);
});
