import type {DiscoveryMapMarker,RockdevPlaceV4} from "@topomare/rockdev-contracts";
import {describe,expect,it} from "vitest";
import {filterMapCandidates,filterMapPlaces,placeVectorKind,defaultMapVectorStages,mapVectorStages,mapVectorKinds} from "../src/map-vector-filter.js";

const place=(placeId:string,kind:RockdevPlaceV4["kind"],lifecycle:RockdevPlaceV4["lifecycle"],featureKind?:"BOULDER"|"LOW_CLIFF")=>
  ({placeId,kind,lifecycle,...(featureKind?{featureKind}:{})}) as RockdevPlaceV4;
const candidate=(candidateId:string,candidateKind:DiscoveryMapMarker["candidateKind"],status:DiscoveryMapMarker["status"])=>
  ({candidateId,candidateKind,status}) as DiscoveryMapMarker;

describe("map vector filters",()=>{
  it("hides busted places and candidates by default and reveals them when enabled",()=>{
    const places=[place("present","BOULDER","POTENTIAL_UNVISITED","BOULDER"),place("absent","BOULDER","BUSTED","BOULDER")];
    const candidates=[candidate("unreviewed","BOULDER","UNREVIEWED"),candidate("absent","BOULDER","BUSTED")];
    expect(filterMapPlaces(places,mapVectorKinds,defaultMapVectorStages).map(item=>item.placeId)).toEqual(["present"]);
    expect(filterMapCandidates(candidates,mapVectorKinds,defaultMapVectorStages).map(item=>item.candidateId)).toEqual(["unreviewed"]);
    expect(filterMapPlaces(places,mapVectorKinds,mapVectorStages)).toHaveLength(2);
    expect(filterMapCandidates(candidates,mapVectorKinds,mapVectorStages)).toHaveLength(2);
  });
  const places=[
    place("short-advanced","BOULDER","DEVELOPMENT_ADVANCED","LOW_CLIFF"),
    place("short-early","BOULDER","DEVELOPMENT_STARTED","LOW_CLIFF"),
    place("sector-early","SECTOR","DEVELOPMENT_STARTED"),
    place("sector-advanced","SECTOR","DEVELOPMENT_ADVANCED"),
    place("rockfall","SEARCH_AREA","DEVELOPMENT_STARTED"),
  ];

  it("combines saved object type and lifecycle independently",()=>{
    expect(filterMapPlaces(places,["LOW_CLIFF"],["DEVELOPMENT_ADVANCED"]).map(item=>item.placeId)).toEqual(["short-advanced"]);
    expect(filterMapPlaces(places,["SECTOR"],["DEVELOPMENT_STARTED"]).map(item=>item.placeId)).toEqual(["sector-early"]);
  });

  it("treats saved search places as rockfall areas",()=>{
    expect(placeVectorKind(places[4]!)).toBe("CLIFF_TO_APRON");
    expect(filterMapPlaces(places,["CLIFF_TO_APRON"],["DEVELOPMENT_STARTED"]).map(item=>item.placeId)).toEqual(["rockfall"]);
  });

  it("applies the same object and stage controls to candidates",()=>{
    const candidates=[
      candidate("boulder","BOULDER","UNREVIEWED"),
      candidate("short","LOW_CLIFF","DEVELOPMENT_ADVANCED"),
      candidate("rockfall","CLIFF_TO_APRON","UNREVIEWED"),
    ];
    expect(filterMapCandidates(candidates,["LOW_CLIFF"],["DEVELOPMENT_ADVANCED"]).map(item=>item.candidateId)).toEqual(["short"]);
    expect(filterMapCandidates(candidates,["CLIFF_TO_APRON"],["UNREVIEWED"]).map(item=>item.candidateId)).toEqual(["rockfall"]);
  });
});

import {mapVectorKindGroups,toggleMapVectorGroup,candidateMatchesRecordKind} from '../src/map-vector-filter.js';
describe('current scanner object controls',()=>{
  it('groups stored kinds without losing historical results or duplicating a filter',()=>{
    expect(mapVectorKindGroups.flatMap(group=>group.kinds).sort()).toEqual([...mapVectorKinds].sort());
    const boulders=mapVectorKindGroups.find(group=>group.id==='BOULDER')!;
    const enabled=toggleMapVectorGroup(['SECTOR','LOW_CLIFF'],boulders.kinds,true);
    expect(enabled).toEqual(['SECTOR','LOW_CLIFF','BOULDER']);
    expect(toggleMapVectorGroup(enabled,boulders.kinds,false)).toEqual(['SECTOR']);
    const areas=mapVectorKindGroups.find(group=>group.id==='SCOUTING_AREA')!;
    const candidates=[candidate('old','CLIFF_TO_APRON','UNREVIEWED'),candidate('new','SCOUTING_AREA','UNREVIEWED')];
    expect(filterMapCandidates(candidates,toggleMapVectorGroup([],areas.kinds,true),defaultMapVectorStages)).toHaveLength(2);
  });
  it('finds current and earlier prospects through the same record workflow',()=>{
    for(const kind of ['BOULDER','LOW_CLIFF','CLIMBING_FEATURE'] as const)expect(candidateMatchesRecordKind(kind,'BOULDER')).toBe(true);
    for(const kind of ['CLIFF_TO_APRON','SCOUTING_AREA'] as const)expect(candidateMatchesRecordKind(kind,'SEARCH_AREA')).toBe(true);
    expect(candidateMatchesRecordKind('SCOUTING_AREA','BOULDER')).toBe(false);
    expect(candidateMatchesRecordKind('CLIMBING_FEATURE','SEARCH_AREA')).toBe(false);
    expect(candidateMatchesRecordKind('SCOUTING_AREA','SECTOR')).toBe(false);
    expect(candidateMatchesRecordKind('SCOUTING_AREA','CANDIDATE')).toBe(true);
  });
});
