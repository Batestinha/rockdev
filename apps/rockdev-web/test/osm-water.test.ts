import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
import {OSM_WATER_COLOR,osmWaterStyle} from '../src/osm-water.js';
const source=(file:string)=>readFileSync(new URL('../src/'+file,import.meta.url),'utf8');
describe('streams on the 3D maps',()=>{
 it('draws rivers wider than streams, and marks seasonal water',()=>{
  expect(osmWaterStyle({waterway:'river'}).width).toBeGreaterThan(osmWaterStyle({waterway:'stream'}).width);
  expect(osmWaterStyle({waterway:'stream'})).toMatchObject({color:OSM_WATER_COLOR,seasonal:false});
  expect(osmWaterStyle({intermittent:'yes'}).seasonal).toBe(true);expect(osmWaterStyle({seasonal:'summer'}).seasonal).toBe(true);expect(osmWaterStyle({seasonal:'no'}).seasonal).toBe(false);
 });
 it.each(['CesiumPlaceMap.tsx','GooglePlaceMap.tsx'])('%s asks for water',file=>{expect(source(file)).toMatch(/\bwater:true\b/);});
 it('keeps water out of the road and trail allowance',()=>{
  expect(source('osm-overlay-features.ts')).toContain('features.length-waterFeatures>=1800');
 });
});
