import {describe,it,expect} from 'vitest';
import {RockdevMapNodeViewportQuerySchema,RockdevPlaceViewportQueryV7Schema,RockdevMapViewportQuerySchema,RockdevPlaceViewportQuerySchema} from '../src/index.js';
const world={west:-180,south:-85,east:180,north:85,zoom:1,limit:5000};
describe('world map viewport boundary',()=>{
 it('admits world overview and filtered search while preserving detailed endpoint budgets',()=>{
  expect(RockdevMapNodeViewportQuerySchema.parse({...world,q:'nisa'}).q).toBe('nisa');
  expect(RockdevMapViewportQuerySchema.safeParse(world).success).toBe(true);
  expect(RockdevPlaceViewportQueryV7Schema.safeParse(world).success).toBe(false);
  expect(RockdevPlaceViewportQuerySchema.safeParse(world).success).toBe(false);
 });
 it('keeps coordinates, ordering, zoom and result counts bounded',()=>{
  for(const patch of [{west:-181},{north:91},{east:-180},{south:85},{limit:5001},{zoom:25}])
   expect(RockdevMapNodeViewportQuerySchema.safeParse({...world,...patch}).success).toBe(false);
 });
});
