import {describe,it,expect} from 'vitest';
import {approachReachesSector} from '../src/path-endpoints.js';
const sector={type:'Polygon' as const,coordinates:[[[-9,38],[-8.99,38],[-8.99,38.01],[-9,38.01],[-9,38]],[[-8.997,38.003],[-8.993,38.003],[-8.993,38.007],[-8.997,38.007],[-8.997,38.003]]]};
describe('approach arrival at its sector',()=>{
 it('accepts an interior arrival and the boundary, but rejects outside and holes',()=>{
  expect(approachReachesSector(sector,[-8.999,38.001])).toBe(true);
  expect(approachReachesSector(sector,[-9,38.005])).toBe(true);
  expect(approachReachesSector(sector,[-9.001,38.005])).toBe(false);
  expect(approachReachesSector(sector,[-8.995,38.005])).toBe(false);
 });
});
