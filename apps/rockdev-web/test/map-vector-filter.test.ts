import type {DiscoveryMapMarker,RockdevPlaceV4} from "@topomare/rockdev-contracts";
import {describe,expect,it} from "vitest";
import {filterMapCandidates,filterMapPlaces,placeVectorKind} from "../src/map-vector-filter.js";

const place=(placeId:string,kind:RockdevPlaceV4["kind"],lifecycle:RockdevPlaceV4["lifecycle"],featureKind?:"BOULDER"|"LOW_CLIFF")=>
  ({placeId,kind,lifecycle,...(featureKind?{featureKind}:{})}) as RockdevPlaceV4;
const candidate=(candidateId:string,candidateKind:DiscoveryMapMarker["candidateKind"],status:DiscoveryMapMarker["status"])=>
  ({candidateId,candidateKind,status}) as DiscoveryMapMarker;

describe("map vector filters",()=>{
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
