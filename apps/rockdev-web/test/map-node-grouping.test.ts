import { describe, expect, it } from "vitest";
import { buildMapNodesV1,mapNodeSelectionAncestors,mapPlaceOverlapV1, type RockdevPlaceV4 } from "@topomare/rockdev-contracts";
import { mapPointsGeoJson } from "../src/PlaceMap.js";

const parent = {
  placeId:"parent",kind:"SECTOR",name:"Sector",parentPlaceId:null,
  lifecycle:'DEVELOPMENT_STARTED',
  labelPoint:{type:"Point",coordinates:[-9.09,38.44]},
  footprint:{type:"Polygon",coordinates:[[[-9.094,38.436],[-9.086,38.436],[-9.086,38.444],[-9.094,38.444],[-9.094,38.436]]]},
  revealChildrenAtZoom:17,
} as RockdevPlaceV4;
const child=(id:string,lng:number)=>({
  placeId:id,kind:"BOULDER",name:id,parentPlaceId:"parent",
  location:{type:"Point",coordinates:[lng,38.44]},featureKind:"BOULDER",lifecycle:"DEVELOPMENT_STARTED",
} as RockdevPlaceV4);

describe("one named map hierarchy",()=>{
  const region={...parent,placeId:"region",kind:"REGION",parentPlaceId:null} as RockdevPlaceV4;
  const area={...parent,placeId:"area",kind:"AREA",parentPlaceId:"region"} as RockdevPlaceV4;
  const sector={...parent,placeId:"sector",parentPlaceId:"area"} as RockdevPlaceV4;
  const boulder={...child("boulder",-9.09),parentPlaceId:"sector"} as RockdevPlaceV4;
  const hierarchy=[region,area,sector,boulder];

  it.each([
    [12.60469,"region",13],[12.60469+1e-12,"region",13],[12.60470,"area",15],
    [14.84809,"area",15],[14.84809+1e-12,"area",15],[14.84810,"sector",17],
    [16.85221,"sector",17],[16.85221+1e-12,"sector",17],[16.85222,"boulder",null],
  ])("keeps the named level at exact screenshot zoom %s",(zoom,id,next)=>{
    const nodes=buildMapNodesV1(hierarchy,zoom as number);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({kind:"PLACE",key:`place:${id}`,nextExpansionZoom:next});
    expect(mapPointsGeoJson(hierarchy,undefined,zoom as number).features[0]?.id).toBe(`place:${id}`);
  });

  it("Explore advances one level and manual zoom merges the same levels again",()=>{
    let nodes=buildMapNodesV1(hierarchy,7);
    for(const id of ["region","area","sector","boulder"]){
      expect(nodes.map(node=>node.key)).toEqual([`place:${id}`]);
      if(id!=="boulder")nodes=buildMapNodesV1(hierarchy,nodes[0]!.nextExpansionZoom!);
    }
    const zooms=[12,13,15,17];
    expect(zooms.map(zoom=>buildMapNodesV1(hierarchy,zoom)[0]?.key))
      .toEqual(["place:region","place:area","place:sector","place:boulder"]);
    expect([...zooms].reverse().map(zoom=>buildMapNodesV1(hierarchy,zoom)[0]?.key))
      .toEqual(["place:boulder","place:sector","place:area","place:region"]);
    const highlighted=mapPointsGeoJson(hierarchy,undefined,12,undefined,undefined,["boulder"]);
    expect(highlighted.features[0]?.properties?.selected).toBe(true);
    expect([...mapNodeSelectionAncestors(["boulder"],hierarchy)]).toContain("region");
  });

  it("groups coincident places and still offers both when one is selected",()=>{
    const places=[parent,child("a",-9.09),child("b",-9.09)];
    const nodes=buildMapNodesV1(places,22);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({kind:"COUNT_GROUP",immediateMemberCount:2,nextExpansionZoom:null});
    expect(nodes[0]!.children.map(child=>child.placeId)).toEqual(["a","b"]);
    const features=mapPointsGeoJson(places,undefined,22).features;
    expect(features).toHaveLength(1);
    expect(features[0]?.properties?.nodeKind).toBe("COUNT_GROUP");
    const selected=buildMapNodesV1(places,22,undefined,undefined,{selectedId:"a"});
    expect(selected.map(node=>node.key)).toEqual(["place:a","place:b"]);
    const overlap=mapPlaceOverlapV1(selected,"place:a",22,places);
    expect(overlap).toMatchObject({kind:"COUNT_GROUP",immediateMemberCount:2,nextExpansionZoom:null});
    expect(overlap?.children.map(child=>child.placeId)).toEqual(["a","b"]);
  });

  it("retains the same boundaries regardless of footprint size, child separation or legacy threshold",()=>{
    const tiny={...sector,revealChildrenAtZoom:3,footprint:{type:"Polygon",coordinates:[[
      [-9.09001,38.43999],[-9.08999,38.43999],[-9.08999,38.44001],
      [-9.09001,38.44001],[-9.09001,38.43999],
    ]]}} as RockdevPlaceV4;
    const places=[region,area,tiny,{...boulder,location:{type:"Point",coordinates:[-9.05,38.44]}} as RockdevPlaceV4];
    expect(buildMapNodesV1(places,12.60469)[0]?.key).toBe("place:region");
    expect(buildMapNodesV1(places,14.84809)[0]?.key).toBe("place:area");
    expect(buildMapNodesV1(places,16.85221)[0]?.key).toBe("place:sector");
    expect(buildMapNodesV1(places,17)[0]?.key).toBe("place:boulder");
  });

  it("applies filters before the hierarchy and supports drafts outside containers",()=>{
    expect(buildMapNodesV1(hierarchy.filter(place=>place.kind==="SECTOR"),7)[0]?.key).toBe("place:sector");
    const places=[parent,child("a",-9.09),child("b",-9.09)];
    expect(buildMapNodesV1(places.filter(place=>place.placeId!=="b"),22).map(node=>node.key)).toEqual(["place:a"]);
    expect(buildMapNodesV1([{...child("draft",-9.09),parentPlaceId:null}],7)[0]?.key).toBe("place:draft");
  });

  // Core 227fc4a (2026-11-06): a container stays at its own label point while a descendant is in view.
  it("keeps a named container listed at its own label point at viewport edges without skipping levels",()=>{
    const edgeParent={...parent,labelPoint:{type:"Point",coordinates:[-9.16,38.44]}} as RockdevPlaceV4;
    const places=[edgeParent,child("a",-9.09)];
    const viewport={west:-9.12,south:38.42,east:-9.07,north:38.46};
    const nodes=buildMapNodesV1(places,11,viewport);
    expect(nodes[0]).toMatchObject({kind:"PLACE",key:"place:parent",point:[-9.16,38.44]});
    expect(buildMapNodesV1(places,17,viewport).map(node=>node.key)).toEqual(["place:a"]);
    expect(buildMapNodesV1(places,11,{...viewport,east:-9.10})).toEqual([]);
  });

  it("includes either side of the antimeridian without including the middle of the world",()=>{
    const places=[child("east",179),child("west",-179),child("middle",0)];
    expect(buildMapNodesV1(places,19,{west:170,south:38,east:-170,north:39}).map(node=>node.key))
      .toEqual(["place:east","place:west"]);
  });

  it("provides immediate child summaries and excludes distant markers from a tap chooser",()=>{
    const places=[parent,child("a",-9.09),child("b",-9.09),child("far",-9.05)];
    const low=buildMapNodesV1(places,11)[0]!;
    expect(low).toMatchObject({immediateMemberCount:3,underlyingPlaceCount:4});
    expect(low.children.map(child=>child.placeId)).toEqual(["a","b","far"]);
    const nodes=buildMapNodesV1(places,17,undefined,undefined,{selectedId:"a"});
    expect(mapPlaceOverlapV1(nodes,"place:a",17,places)?.children.map(child=>child.placeId)).toEqual(["a","b"]);
    expect(mapPlaceOverlapV1(nodes,"place:far",17,places)).toBeNull();
    expect(mapPlaceOverlapV1(nodes,"missing",17,places)).toBeNull();
  });
});
