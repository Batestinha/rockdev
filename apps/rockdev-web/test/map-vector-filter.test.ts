import type {DiscoveryMapMarker} from "@topomare/rockdev-contracts";
import type {RockdevPlaceV4} from '../src/current-places.js';
import {describe,expect,it} from "vitest";
import {filterMapCandidates,filterMapPlaces,placeVectorKind,defaultMapVectorStages,mapVectorStages,mapVectorKinds} from "../src/map-vector-filter.js";

const place=(placeId:string,kind:RockdevPlaceV4["kind"],lifecycle:RockdevPlaceV4["lifecycle"],featureKind?:"BOULDER")=>
  ({placeId,kind,lifecycle,...(featureKind?{featureKind}:{})}) as RockdevPlaceV4;
const candidate=(candidateId:string,candidateKind:DiscoveryMapMarker["candidateKind"],status:DiscoveryMapMarker["status"])=>
  ({candidateId,candidateKind,status}) as DiscoveryMapMarker;

describe("map vector filters",()=>{
  it('keeps successful leads and archives off the map with all visibility options enabled',()=>{
    const consumed={...place('consumed','SEARCH_AREA','DEVELOPMENT_STARTED'),record:{searchArea:{consumption:{outcome:'SUCCEEDED'}}}} as RockdevPlaceV4;
    expect(filterMapPlaces([consumed,place('archived','BOULDER','ARCHIVED')],mapVectorKinds,mapVectorStages,{bustedSearchAreas:true,bustedOpportunities:true})).toEqual([]);
    expect(mapVectorStages).not.toContain('BUSTED');expect(mapVectorStages).not.toContain('ARCHIVED');
  });
  it('shows gyms independently of natural development stages and still respects archive and type filters',()=>{
    const gyms=[place('open','CLIMBING_FACILITY','DEVELOPMENT_STARTED'),place('old','CLIMBING_FACILITY','ARCHIVED')];
    expect(filterMapPlaces(gyms,['CLIMBING_FACILITY'],['DEVELOPMENT_ADVANCED']).map(p=>p.placeId)).toEqual(['open']);
    expect(filterMapPlaces(gyms,['CLIMBING_FACILITY'],['DEVELOPMENT_STARTED']).map(p=>p.placeId)).toEqual(['open']);
    expect(filterMapPlaces(gyms,['BOULDER'],mapVectorStages)).toEqual([]);
  });
  it("never reveals busted climbing places and reveals busted opportunities only with their own toggle",()=>{
    const places=[place("present","BOULDER","DEVELOPMENT_STARTED","BOULDER"),place("absent","BOULDER","BUSTED","BOULDER")];
    const candidates=[candidate("unreviewed","BOULDER","UNREVIEWED"),candidate("absent","BOULDER","BUSTED")];
    expect(filterMapPlaces(places,mapVectorKinds,defaultMapVectorStages).map(item=>item.placeId)).toEqual(["present"]);
    expect(filterMapCandidates(candidates,mapVectorKinds,defaultMapVectorStages).map(item=>item.candidateId)).toEqual(["unreviewed"]);
    expect(filterMapPlaces(places,mapVectorKinds,mapVectorStages,{bustedSearchAreas:true,bustedOpportunities:true})).toHaveLength(1);
    expect(filterMapCandidates(candidates,mapVectorKinds,mapVectorStages)).toHaveLength(1);
    expect(filterMapCandidates(candidates,mapVectorKinds,mapVectorStages,{bustedOpportunities:true})).toHaveLength(2);
  });
  it("never leaves a shown place containerless: a started chain over advanced boulders stays (Praia da Califórnia, 11-21)",()=>{
    const child=(id:string,kind:RockdevPlaceV4["kind"],lifecycle:RockdevPlaceV4["lifecycle"],parentPlaceId:string)=>({...place(id,kind,lifecycle,kind==='BOULDER'?'BOULDER':undefined),parentPlaceId}) as RockdevPlaceV4;
    const early='DEVELOPMENT_STARTED',advanced='DEVELOPMENT_ADVANCED',boulders=[1,2,3,4,5,6].map(n=>`advanced ${n}`);
    const sesimbra=[place('Sesimbra','REGION',early),child('Praia da Califórnia e Cabo de Ares','AREA',early,'Sesimbra'),
      child('Praia da Califórnia','SECTOR',early,'Praia da Califórnia e Cabo de Ares'),...boulders.map(id=>child(id,'BOULDER',advanced,'Praia da Califórnia')),
      child('started','BOULDER',early,'Praia da Califórnia'),
      // Nothing advanced under it (Serra da Arrábida): still hidden with its stage.
      place('Serra da Arrábida','REGION',early),child('Praias da Arrábida','AREA',early,'Serra da Arrábida'),child('rock','BOULDER',early,'Praias da Arrábida'),
      // An archived boulder never holds its container up.
      place('Empty','SECTOR',early),child('archived','BOULDER','ARCHIVED','Empty')];
    const shown=(kinds:readonly string[],stages:readonly string[])=>filterMapPlaces(sesimbra,kinds as never,stages as never).map(p=>p.placeId);
    expect(shown(mapVectorKinds,[advanced])).toEqual(['Sesimbra','Praia da Califórnia e Cabo de Ares','Praia da Califórnia',...boulders]);
    // A kind control never orphans what is shown either (e7's ruling, 11-21): the area above shown boulders stays,
    // and the control hides its kind only where nothing under it is shown (the sector holding only an archived boulder).
    expect(shown(mapVectorKinds.filter(kind=>kind!=='AREA'),[advanced])).toEqual(shown(mapVectorKinds,[advanced]));
    expect(shown(mapVectorKinds.filter(kind=>kind!=='SECTOR'),mapVectorStages)).toEqual(shown(mapVectorKinds,mapVectorStages).filter(id=>id!=='Empty'));
    expect(shown(mapVectorKinds,[])).toEqual([]);
    expect(shown(mapVectorKinds,mapVectorStages)).toHaveLength(14);
  });
  it("shows busted search areas without revealing other busted places",()=>{
    const places=[
      place("kept","SEARCH_AREA","DEVELOPMENT_STARTED"),
      place("area","SEARCH_AREA","BUSTED"),
      place("boulder","BOULDER","BUSTED","BOULDER"),
    ];
    const candidates=[
      {...candidate("bedrock","SCOUTING_AREA","BUSTED"),areaType:"EXPOSED_BEDROCK"} as DiscoveryMapMarker,
      candidate("boulder","BOULDER","BUSTED"),
    ];
    expect(filterMapPlaces(places,mapVectorKinds,defaultMapVectorStages).map(item=>item.placeId)).toEqual(["kept"]);
    expect(filterMapPlaces(places,mapVectorKinds,defaultMapVectorStages,{bustedSearchAreas:true}).map(item=>item.placeId)).toEqual(["kept","area"]);
    expect(filterMapCandidates(candidates,mapVectorKinds,defaultMapVectorStages,{bustedSearchAreas:true})).toEqual([]);
    expect(filterMapCandidates(candidates,mapVectorKinds,defaultMapVectorStages,{bustedOpportunities:true}).map(item=>item.candidateId)).toEqual(["bedrock","boulder"]);
    expect(filterMapPlaces(places,["BOULDER"],defaultMapVectorStages,{bustedSearchAreas:true}).map(item=>item.placeId)).toEqual([]);
  });
  const places=[
    place("short-advanced","BOULDER","DEVELOPMENT_ADVANCED","BOULDER"),
    place("sector-early","SECTOR","DEVELOPMENT_STARTED"),
    place("sector-advanced","SECTOR","DEVELOPMENT_ADVANCED"),
    {...place("drawn","SEARCH_AREA","DEVELOPMENT_STARTED"),prospect:{origin:"MANUAL",areaType:null,foundBoulders:0}} as unknown as RockdevPlaceV4,
    {...place("bedrock","SEARCH_AREA","DEVELOPMENT_STARTED"),prospect:{origin:"CANDIDATE",areaType:"EXPOSED_BEDROCK",foundBoulders:2}} as unknown as RockdevPlaceV4,
    place("untyped","SEARCH_AREA","DEVELOPMENT_STARTED"),
  ];

  it("combines saved object type and lifecycle independently",()=>{
    expect(filterMapPlaces(places,["BOULDER"],["DEVELOPMENT_ADVANCED"]).map(item=>item.placeId)).toEqual(["short-advanced"]);
    expect(filterMapPlaces(places,["SECTOR"],["DEVELOPMENT_STARTED"]).map(item=>item.placeId)).toEqual(["sector-early"]);
  });

  it("files every saved search area under search areas, never under an opportunity type (user, 2026-11-12)",()=>{
    expect(places.slice(3).map(placeVectorKind)).toEqual(["BOULDER_SEARCH_AREA","BOULDER_SEARCH_AREA","BOULDER_SEARCH_AREA"]);
    expect(filterMapPlaces(places,["EXPOSED_BEDROCK"],["DEVELOPMENT_STARTED"])).toEqual([]);
    expect(filterMapPlaces(places,["BOULDER_SEARCH_AREA"],["DEVELOPMENT_STARTED"]).map(item=>item.placeId)).toEqual(["drawn","bedrock","untyped"]);
    // Search areas have no lifecycle stage of their own: the stage filter never hides an open one.
    expect(filterMapPlaces(places,["BOULDER_SEARCH_AREA"],[]).map(item=>item.placeId)).toEqual(["drawn","bedrock","untyped"]);
    const searched={...places[3]!,placeId:"searched",lifecycle:"BUSTED"} as RockdevPlaceV4;
    expect(filterMapPlaces([searched],["BOULDER_SEARCH_AREA"],["DEVELOPMENT_STARTED"])).toEqual([]);
    expect(filterMapPlaces([searched],["BOULDER_SEARCH_AREA"],["DEVELOPMENT_STARTED"],{bustedSearchAreas:true}).map(item=>item.placeId)).toEqual(["searched"]);
    // A search for cliffs is its own kind on the map and in the filters.
    const cliffs={...places[3]!,placeId:"cliffs",prospect:{origin:"MANUAL",areaType:null,foundBoulders:0,target:"CLIFFS"}} as unknown as RockdevPlaceV4;
    expect(placeVectorKind(cliffs)).toBe("CLIFF_SEARCH_AREA");
    expect(filterMapPlaces([cliffs],["BOULDER_SEARCH_AREA"],[])).toEqual([]);
  });

  it("presents every direct candidate as a boulder and areas by type",()=>{
    const candidates=[
      candidate("boulder","BOULDER","UNREVIEWED"),
      candidate("short","BOULDER","DEVELOPMENT_ADVANCED"),
      candidate("feature","CLIMBING_FEATURE","UNREVIEWED"),
      candidate("rockfall","CLIFF_TO_APRON","UNREVIEWED"),
      {...candidate("cluster","SCOUTING_AREA","UNREVIEWED"),areaType:"COMPLEX_CLUSTER"} as DiscoveryMapMarker,
    ];
    expect(filterMapCandidates(candidates,["MACHINE_BOULDER"],mapVectorStages).map(item=>item.candidateId)).toEqual(["boulder","short","feature"]);
    expect(filterMapCandidates(candidates,["BOULDER"],mapVectorStages)).toEqual([]);
    expect(filterMapPlaces(places,["MACHINE_BOULDER"],mapVectorStages)).toEqual([]);
    expect(filterMapCandidates(candidates,["ROCKFALL_RECEIVING"],["UNREVIEWED"]).map(item=>item.candidateId)).toEqual(["rockfall"]);
    expect(filterMapCandidates(candidates,["COMPLEX_CLUSTER"],["UNREVIEWED"]).map(item=>item.candidateId)).toEqual(["cluster"]);
    expect(filterMapCandidates(candidates,["BOULDER_SEARCH_AREA"],mapVectorStages)).toEqual([]);
  });
});

import {mapVectorKindGroups,toggleMapVectorGroup,candidateMatchesRecordKind} from '../src/map-vector-filter.js';
describe('current scanner object controls',()=>{
  it('offers one control per presented type without duplicating a filter',()=>{
    expect(mapVectorKindGroups.flatMap(group=>group.kinds).sort()).toEqual([...mapVectorKinds].sort());
    const boulders=mapVectorKindGroups.find(group=>group.id==='BOULDER')!;
    const enabled=toggleMapVectorGroup(['SECTOR'],boulders.kinds,true);
    expect(enabled).toEqual(['SECTOR','BOULDER']);
    expect(toggleMapVectorGroup(enabled,boulders.kinds,false)).toEqual(['SECTOR']);
    expect(mapVectorKindGroups.map(group=>group.id)).toEqual(expect.arrayContaining(['BOULDER_SEARCH_AREA','CLIFF_SEARCH_AREA','UNCLASSIFIED']));
    expect(mapVectorStages).not.toContain('SCOUTED');
  });
  it('finds current and earlier prospects through the same record workflow',()=>{
    for(const kind of ['BOULDER','CLIMBING_FEATURE'] as const)expect(candidateMatchesRecordKind(kind,'BOULDER')).toBe(true);
    for(const kind of ['CLIFF_TO_APRON','SCOUTING_AREA'] as const)expect(candidateMatchesRecordKind(kind,'SEARCH_AREA')).toBe(true);
    expect(candidateMatchesRecordKind('SCOUTING_AREA','BOULDER')).toBe(false);
    expect(candidateMatchesRecordKind('CLIMBING_FEATURE','SEARCH_AREA')).toBe(false);
    expect(candidateMatchesRecordKind('SCOUTING_AREA','SECTOR')).toBe(false);
    expect(candidateMatchesRecordKind('SCOUTING_AREA','CANDIDATE')).toBe(true);
  });
});
