import { describe, expect, it } from "vitest";
import { buildMapNodesV1,mapNodeSelectionAncestors, type RockdevPlaceV4 } from "@topomare/rockdev-contracts";
import { mapPointsGeoJson } from "../src/PlaceMap.js";

const parent = {
  placeId:"parent",kind:"SECTOR",name:"Sector",parentPlaceId:null,
  lifecycle:'POTENTIAL_UNVISITED',
  labelPoint:{type:"Point",coordinates:[-9.09,38.44]},
  footprint:{type:"Polygon",coordinates:[[[-9.094,38.436],[-9.086,38.436],[-9.086,38.444],[-9.094,38.444],[-9.094,38.436]]]},
  revealChildrenAtZoom:17,
} as RockdevPlaceV4;
const child=(id:string,lng:number)=>({
  placeId:id,kind:"BOULDER",name:id,parentPlaceId:"parent",
  location:{type:"Point",coordinates:[lng,38.44]},featureKind:"BOULDER",lifecycle:"POTENTIAL_UNVISITED",
} as RockdevPlaceV4);

describe("one map node grouping model",()=>{
  it("expands a footprint, groups collisions, and merges again on manual zoom out",()=>{
    const places=[parent,child("a",-9.09),child("b",-9.08999)];
    const low=buildMapNodesV1(places,11);
    expect(low.map(node=>node.key)).toEqual(["place:parent"]);
    expect(low[0]?.nextExpansionZoom).toBeGreaterThan(11);
    const grouped=buildMapNodesV1(places,17);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]).toMatchObject({kind:"COUNT_GROUP",immediateMemberCount:2,underlyingPlaceCount:2});
    expect(grouped[0]?.nextExpansionZoom).toBeGreaterThan(17);
    const split=buildMapNodesV1(places,22);
    expect(split.map(node=>node.key)).toEqual(["place:a","place:b"]);
    expect(buildMapNodesV1(places,17).map(node=>node.key)).toEqual(grouped.map(node=>node.key));
    expect(mapPointsGeoJson(places,undefined,17).features.map(feature=>feature.id)).toEqual(grouped.map(node=>node.key));
    const highlighted=mapPointsGeoJson(places,undefined,11,grouped[0]?.key,undefined,['a','b']);
    expect(highlighted.features[0]?.properties?.selected).toBe(true);
    expect([...mapNodeSelectionAncestors(['a'],places)]).toContain('parent');
  });

  it("keeps coincident children in an inspectable count at the last zoom",()=>{
    const places=[parent,child("a",-9.09),child("b",-9.09)];
    const nodes=buildMapNodesV1(places,22);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({kind:"COUNT_GROUP",immediateMemberCount:2,nextExpansionZoom:null});
    expect(nodes[0]?.children.map(child=>child.placeId)).toEqual(["a","b"]);
  });

  it("uses the actual fractional zoom to reveal a nested place at one shared point",()=>{
    const footprint={type:"Polygon",coordinates:[[
      [-9.090225,38.439775],[-9.089775,38.439775],[-9.089775,38.440225],
      [-9.090225,38.440225],[-9.090225,38.439775],
    ]]};
    const region={...parent,placeId:"region",kind:"REGION",parentPlaceId:null,footprint} as RockdevPlaceV4;
    const area={...parent,placeId:"area",kind:"AREA",parentPlaceId:"region",footprint} as RockdevPlaceV4;
    const sector={...parent,placeId:"sector",kind:"SECTOR",parentPlaceId:"area",footprint} as RockdevPlaceV4;
    const boulder={...child("boulder",-9.09),parentPlaceId:"sector"} as RockdevPlaceV4;
    const places=[region,area,sector,boulder];
    expect(buildMapNodesV1(places,14.85).map(node=>node.key)).toEqual(["place:region"]);
    expect(buildMapNodesV1(places,15.85).map(node=>node.key)).toEqual(["place:area"]);
    expect(buildMapNodesV1(places,16.85).map(node=>node.key)).toEqual(["place:sector"]);
    expect(buildMapNodesV1(places,17).map(node=>node.key)).toEqual(["place:sector"]);
    expect(buildMapNodesV1(places,17.85).map(node=>node.key)).toEqual(["place:boulder"]);
    expect(mapPointsGeoJson(places,undefined,17.85).features[0]?.properties?.kind).toBe("BOULDER");
  });

  it("retains every hierarchy level when a child separates before its parent footprint grows",()=>{
    const region={...parent,placeId:"region",kind:"REGION",parentPlaceId:null} as RockdevPlaceV4;
    const area={...parent,placeId:"area",kind:"AREA",parentPlaceId:"region"} as RockdevPlaceV4;
    const sector={...parent,placeId:"sector",parentPlaceId:"area",labelPoint:{type:"Point",coordinates:[-9.05,38.44]}} as RockdevPlaceV4;
    const places=[region,area,sector,{...child("boulder",-9.05),parentPlaceId:"sector"} as RockdevPlaceV4];
    let nodes=buildMapNodesV1(places,7);
    for(const id of ["region","area","sector","boulder"]){
      expect(nodes.map(node=>node.key)).toEqual([`place:${id}`]);
      if(id!=="boulder")nodes=buildMapNodesV1(places,nodes[0]!.nextExpansionZoom!);
    }
    const sequence=[7,8,9,10,11,12,13,14,15,16,17,18].map(zoom=>buildMapNodesV1(places,zoom).map(node=>node.key));
    for(const id of ["region","area","sector","boulder"])expect(sequence.flat()).toContain(`place:${id}`);
    expect([...sequence].reverse()).toEqual([18,17,16,15,14,13,12,11,10,9,8,7]
      .map(zoom=>buildMapNodesV1(places,zoom).map(node=>node.key)));
    expect(buildMapNodesV1(places.filter(place=>place.kind==="SECTOR"),7).map(node=>node.key)).toEqual(["place:sector"]);
  });

  it("reveals a child that is visually separated from a small parent footprint",()=>{
    const narrow={...parent,footprint:{type:"Polygon",coordinates:[[
      [-9.09001,38.43999],[-9.08999,38.43999],[-9.08999,38.44001],
      [-9.09001,38.44001],[-9.09001,38.43999],
    ]]}} as RockdevPlaceV4;
    expect(buildMapNodesV1([narrow,child("far",-9.05)],11).map(node=>node.key)).toEqual(["place:far"]);
  });

  it("groups only eligible places after filters",()=>{
    const places=[parent,child("a",-9.09),child("b",-9.09)];
    expect(buildMapNodesV1(places.filter(place=>place.placeId!=="b"),22).map(node=>node.key)).toEqual(["place:a"]);
  });
  it("keeps an in-view child tappable when its parent label lies outside the viewport",()=>{
    const edgeParent={...parent,labelPoint:{type:'Point',coordinates:[-9.16,38.44]}} as RockdevPlaceV4;
    const nodes=buildMapNodesV1([edgeParent,child('a',-9.09)],11,
      {west:-9.12,south:38.42,east:-9.07,north:38.46});
    expect(nodes.map(node=>node.key)).toEqual(['place:a']);
  });
  it("joins a collision chain across grid boundaries without swallowing a separate place",()=>{
    const points=[0,0.001,0.002,0.006].map((longitude,index)=>({
      ...child(`chain-${index}`,longitude),parentPlaceId:null,
      location:{type:"Point",coordinates:[longitude,0]},
    })) as RockdevPlaceV4[];
    const nodes=buildMapNodesV1(points,14);
    expect(nodes).toHaveLength(2);
    expect(nodes.find(node=>node.kind==="COUNT_GROUP")?.children.map(item=>item.placeId))
      .toEqual(["chain-0","chain-1","chain-2"]);
    expect(nodes.find(node=>node.kind==="PLACE")?.placeId).toBe("chain-3");
  });
});
