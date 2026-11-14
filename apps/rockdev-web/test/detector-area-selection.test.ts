import {describe, expect, it} from "vitest";
import {
  AREA_SELECTION_MAX_ZOOM,
  areaFitZoom,
  detectorAreaVisible,
  detectorAreaFootprintsGeoJson,
  detectorCandidatesGeoJson,
  detectorSelectionFrameKey,
  candidateFramingBounds,
  candidateCameraSelection,
  polygonBounds,
  withSelectedCandidateFootprint,
} from "../src/detector-map-policy.js";
import {containerExploreMaximumZoom} from "../src/place-map-hierarchy.js";
import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';

const circle: Extract<NonNullable<DiscoveryMapMarker['footprint']>,{type:'Polygon'}> = {type: "Polygon", coordinates: [[[-8.9133, 38.5388], [-8.9127, 38.5388], [-8.9127, 38.5392], [-8.9133, 38.5392], [-8.9133, 38.5388]]]};
const wide: NonNullable<DiscoveryMapMarker['footprint']> = {type: "Polygon", coordinates: [[[-9.2, 38.2], [-8.6, 38.2], [-8.6, 38.8], [-9.2, 38.8], [-9.2, 38.2]]]};

describe("area candidate drilldown", () => {
  it('waits for area geometry before proposing one camera move',()=>{
    const candidate={candidateId:'area',candidateKind:'SCOUTING_AREA',location:{type:'Point',coordinates:[-9,38]}} as DiscoveryMapMarker;
    expect(candidateCameraSelection(candidate)).toBeUndefined();
    expect(candidateCameraSelection({...candidate,footprint:wide})?.node.containerBounds).toEqual(polygonBounds(wide));
    expect(candidateCameraSelection({...candidate,candidateKind:'BOULDER'})?.intent).toBe('select');
  });
  it('keeps individual opportunities out of the area-fit path, including after their outlines arrive',()=>{
    for(const candidateKind of ['BOULDER','CLIMBING_FEATURE','LOW_CLIFF'] as const){
      const marker={candidateId:'point',candidateKind,footprint:circle} as DiscoveryMapMarker;
      expect(candidateFramingBounds(marker)).toBeUndefined();
      expect(detectorSelectionFrameKey(marker.candidateId,Boolean(candidateFramingBounds(marker)))).toBe('point');
    }
    expect(candidateFramingBounds({candidateId:'area',candidateKind:'SCOUTING_AREA',footprint:wide} as DiscoveryMapMarker)).toEqual(polygonBounds(wide));
  });
  it("frames a small search area tightly and a wide scouting area only as far as its bounds", () => {
    expect(containerExploreMaximumZoom("SEARCH_AREA")).toBe(18);
    expect(containerExploreMaximumZoom("REGION")).toBeLessThan(15);
    expect(containerExploreMaximumZoom("SECTOR")).toBe(18);
    const small = polygonBounds(circle);
    expect(small).toBeDefined();
    expect(areaFitZoom(small!, 1000, 700, 38.54)).toBe(AREA_SELECTION_MAX_ZOOM);
    expect(areaFitZoom(polygonBounds(wide)!, 1000, 700, 38.5)).toBeLessThan(14);
  });

  it("only exposes the selected footprint and retains all candidate markers", () => {
    expect(detectorAreaVisible(false)).toBe(false);
    expect(detectorAreaVisible(true)).toBe(true);
    const candidates: DiscoveryMapMarker[]=['one','two'].map(candidateId=>({candidateId,objectId:candidateId,
      candidateKind:'SCOUTING_AREA',areaType:'EXPOSED_BEDROCK',geologicalDecision:'NO_VETO',
      status:'UNREVIEWED',score:.9,modalities:[],location:{type:'Point',coordinates:[-9,39]},footprint:circle}));
    expect(detectorAreaFootprintsGeoJson(candidates).features).toEqual([]);
    expect(detectorAreaFootprintsGeoJson(candidates,'one').features.map(f=>f.id)).toEqual(['one']);
    expect(detectorAreaFootprintsGeoJson(candidates,'two').features.map(f=>f.id)).toEqual(['two']);
    expect(detectorAreaFootprintsGeoJson(candidates,undefined).features).toEqual([]);
    expect(detectorAreaFootprintsGeoJson(candidates,'one',false).features).toEqual([]);
    expect(detectorCandidatesGeoJson(candidates,'one').features.map(f=>f.id)).toEqual(['one','two']);
  });

  it("attaches the footprint without changing selection identity", () => {
    const marker = {candidateId: "area-1", footprint: undefined as GeoJSON.Polygon | undefined};
    const detail = {candidateId: "area-1", footprint: circle};
    expect(withSelectedCandidateFootprint([marker], "other", detail)).toEqual([marker]);
    const attached = withSelectedCandidateFootprint([marker], "area-1", detail);
    expect(attached[0]?.footprint).toBe(circle);
    expect(withSelectedCandidateFootprint(attached, "area-1", detail)).toBe(attached);
    const added = withSelectedCandidateFootprint([], "area-1", detail);
    expect(added).toEqual([detail]);
    expect(detectorSelectionFrameKey("area-1", false)).toBe("area-1");
    expect(detectorSelectionFrameKey("area-1", true)).toBe("area-1");
    expect(detectorSelectionFrameKey(undefined, true)).toBeUndefined();
  });
});
