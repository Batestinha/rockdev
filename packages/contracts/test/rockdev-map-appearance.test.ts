import {describe,expect,it} from 'vitest';
import {ContainerBoundaryColorsSchema,DEFAULT_CONTAINER_BOUNDARY_COLORS,RockdevMapAppearanceUpdateV1Schema} from '../src/rockdev-map-appearance.js';
describe('shared container color contract',()=>{
  it('normalizes valid hex colors without accepting arbitrary CSS',()=>{
    expect(ContainerBoundaryColorsSchema.parse({REGION:'#a855f7',AREA:'#22d3ee',SECTOR:'#f4511e'})).toEqual(DEFAULT_CONTAINER_BOUNDARY_COLORS);
  });
  it.each(['red','#fff','#F4511E80','transparent','url(https://example.invalid/color)','<script>',' #F4511E'])('rejects %s',SECTOR=>{
    expect(ContainerBoundaryColorsSchema.safeParse({...DEFAULT_CONTAINER_BOUNDARY_COLORS,SECTOR}).success).toBe(false);
  });
  it('requires all three levels and optimistic/idempotent update evidence',()=>{
    expect(ContainerBoundaryColorsSchema.safeParse({SECTOR:'#F4511E'}).success).toBe(false);
    expect(ContainerBoundaryColorsSchema.safeParse({...DEFAULT_CONTAINER_BOUNDARY_COLORS,PATH:'#FFFFFF'}).success).toBe(false);
    expect(RockdevMapAppearanceUpdateV1Schema.safeParse({containerColors:DEFAULT_CONTAINER_BOUNDARY_COLORS}).success).toBe(false);
  });
});
