import {describe,expect,it} from 'vitest';
import {RockdevGroupingDistancesV1Schema} from '../src/rockdev-grouping-policy.js';
describe('geographic grouping distance bounds',()=>{
  it('accepts the existing distances and rejects reversed, fractional, or unbounded distances',()=>{
    expect(RockdevGroupingDistancesV1Schema.parse({sectorMetres:50,areaMetres:500,regionMetres:5000})).toBeTruthy();
    for(const distances of [{sectorMetres:100,areaMetres:50,regionMetres:5000},
      {sectorMetres:50,areaMetres:500,regionMetres:100},{sectorMetres:0,areaMetres:500,regionMetres:5000},
      {sectorMetres:50.5,areaMetres:500,regionMetres:5000},{sectorMetres:50,areaMetres:500,regionMetres:500001}])
      expect(RockdevGroupingDistancesV1Schema.safeParse(distances).success).toBe(false);
  });
});
