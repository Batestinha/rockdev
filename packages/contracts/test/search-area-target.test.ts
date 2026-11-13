import {describe,expect,it} from 'vitest';
import {RockdevPointPlaceProposalRequestSchema,SearchAreaProspectSchema} from '../src/index.js';

describe('search area target (user, 2026-11-12)',()=>{
  const base={mutationId:'00000000-0000-4000-8000-000000000001',name:'Scouting',location:{type:'Point',coordinates:[-9,38.7]},kind:'SEARCH_AREA'};
  it('searches for boulders unless a person marks cliffs',()=>{
    expect(RockdevPointPlaceProposalRequestSchema.parse(base)).toMatchObject({searchTarget:'BOULDERS'});
    expect(RockdevPointPlaceProposalRequestSchema.parse({...base,searchTarget:'CLIFFS'})).toMatchObject({searchTarget:'CLIFFS'});
    expect(RockdevPointPlaceProposalRequestSchema.safeParse({...base,searchTarget:'ROUTES'}).success).toBe(false);
  });
  it('reads prospects saved before the target was recorded',()=>{
    expect(SearchAreaProspectSchema.parse({origin:'MANUAL',areaType:null,foundBoulders:0})).not.toHaveProperty('target');
    expect(SearchAreaProspectSchema.parse({origin:'MANUAL',areaType:null,foundBoulders:0,target:'CLIFFS'}).target).toBe('CLIFFS');
  });
});
