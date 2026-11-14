import {describe,it,expect} from 'vitest';
import type {DiscoveryMapMarker,RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {candidateSourceKeys,placeSourceKeys,matchesOpportunitySource,orderedOpportunities} from '../src/discovery-opportunities.js';

const candidate={candidateId:'fused',objectId:'object',candidateKind:'BOULDER',status:'UNREVIEWED',modalities:['EXTERNAL'],score:.35,
  location:{type:'Point',coordinates:[-9,39]},sourceSummaries:[{key:'ESPELEO_PT',label:'espeleoPT'},{key:'OSM_FEATURES',label:'OpenStreetMap'}]} as DiscoveryMapMarker;
const area={placeId:'manual',kind:'SEARCH_AREA',name:'Survey',labelPoint:{type:'Point',coordinates:[-9.001,39]},lifecycle:'DEVELOPMENT_STARTED'} as RockdevPlaceV4;
describe('discovery opportunities',()=>{
  it('matches any contributing source without duplicating a fused opportunity',()=>{
    const selected=['ESPELEO_PT','OSM_FEATURES'];
    expect(selected.every(key=>matchesOpportunitySource(candidateSourceKeys(candidate),[key]))).toBe(true);
    expect(matchesOpportunitySource(candidateSourceKeys(candidate),['LIDAR_SCANNER'])).toBe(false);
    expect(orderedOpportunities([], [candidate].filter(c=>matchesOpportunitySource(candidateSourceKeys(c),selected)),[-9,39])).toHaveLength(1);
  });
  it('includes hand-marked areas and sorts the loaded view by distance rather than detector score',()=>{
    expect(placeSourceKeys(area,{})).toEqual(['MANUAL']);
    expect(matchesOpportunitySource(['MANUAL'],[])).toBe(true);
    expect(orderedOpportunities([area],[candidate],[-9.001,39]).map(o=>o.key)).toEqual(['place:manual','candidate:fused']);
    expect(orderedOpportunities([area],[candidate],[-9,39]).map(o=>o.key)).toEqual(['candidate:fused','place:manual']);
  });
});
