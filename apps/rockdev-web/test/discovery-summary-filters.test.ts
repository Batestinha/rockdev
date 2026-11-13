import {describe,expect,it} from 'vitest';
import {discoveryCandidateArtworks,discoverySummaryFilterKey as key} from '../src/discovery-summary-filters.js';
import {mapVectorKinds,defaultMapVectorStages} from '../src/map-vector-filter.js';

const filters={kinds:mapVectorKinds,stages:defaultMapVectorStages,sources:['OSM_FEATURES','ESPELEO_PT'],
  recordKind:undefined,lifecycle:undefined,characteristicCount:0,lidarOnly:false,minimumScore:.5,includeExcluded:false,scannerRevisions:undefined};
describe('opportunity query identity',()=>{
  it('retains the same summary while search areas and places are hidden, restored or reordered',()=>{
    const original=key(filters);
    for(const kind of ['BOULDER_SEARCH_AREA','CLIFF_SEARCH_AREA','BOULDER','CLIFF','AREA','SECTOR','REGION'] as const){
      const remaining=filters.kinds.filter(k=>k!==kind);
      expect(key({...filters,kinds:remaining})).toBe(original);
      expect(key({...filters,kinds:[...remaining,kind]})).toBe(original);
    }
    expect(key({...filters,stages:filters.stages.filter(stage=>stage!=='POTENTIAL_UNVISITED')})).toBe(original);
  });
  it('invalidates for real opportunity artwork, source, visibility and query restrictions',()=>{
    const original=key(filters);
    for(const kind of discoveryCandidateArtworks(filters.kinds))expect(key({...filters,kinds:filters.kinds.filter(k=>k!==kind)})).not.toBe(original);
    expect(key({...filters,sources:['OSM_FEATURES']})).not.toBe(original);
    expect(key({...filters,stages:filters.stages.filter(stage=>stage!=='UNREVIEWED')})).not.toBe(original);
    expect(key({...filters,recordKind:'CLIFF'})).not.toBe(original);
    expect(key({...filters,lifecycle:'BUSTED'})).not.toBe(original);
    expect(key({...filters,characteristicCount:1})).not.toBe(original);
  });
  it('preserves historical scanner stage/score/exclusion boundaries without letting dormant controls clear ordinary summaries',()=>{
    expect(key({...filters,minimumScore:.9,includeExcluded:true,scannerRevisions:['old']})).toBe(key(filters));
    const historical={...filters,lidarOnly:true,scannerRevisions:['old']};
    expect(key({...historical,stages:historical.stages.filter(stage=>stage!=='POTENTIAL_UNVISITED')})).not.toBe(key(historical));
    expect(key({...historical,minimumScore:.9})).not.toBe(key(historical));
    expect(key({...historical,includeExcluded:true})).not.toBe(key(historical));
    expect(key({...historical,scannerRevisions:['new']})).not.toBe(key(historical));
  });
});
