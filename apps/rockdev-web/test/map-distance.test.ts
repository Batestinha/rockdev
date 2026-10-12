import {expect,it} from 'vitest';
import {horizontalDistance,distanceSegments,distanceFeatures,formatDistance} from '../src/map-distance.js';
it('measures multipoint horizontal great-circle distances, including the date line and antipodes',()=>{
  expect(horizontalDistance([0,0],[0,0])).toBe(0);
  expect(horizontalDistance([0,0],[1,0])).toBeCloseTo(111195.08,1);
  expect(horizontalDistance([179.9,0],[-179.9,0])).toBeCloseTo(22239.016,1);
  expect(horizontalDistance([0,0],[180,0])).toBeCloseTo(Math.PI*6371008.8,5);
  const points:[number,number][]=[[0,0],[1,0],[1,1]];
  expect(distanceSegments(points).reduce((a,b)=>a+b,0)).toBeCloseTo(222390.16,1);
  expect(distanceFeatures(points).filter(f=>f.geometry.type==='Point').map(f=>f.label)).toEqual(['1','2','3']);
  expect(formatDistance(1)).toBe('1.0 m');expect(formatDistance(1234)).toBe('1.23 km');
});
