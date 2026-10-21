import {describe, expect, it} from "vitest";
import {
  AREA_SELECTION_MAX_ZOOM,
  areaFitZoom,
  detectorAreaVisible,
  detectorSelectionFrameKey,
  polygonBounds,
  withSelectedCandidateFootprint,
} from "../src/detector-map-policy.js";
import {containerExploreMaximumZoom} from "../src/place-map-hierarchy.js";

const circle: GeoJSON.Polygon = {type: "Polygon", coordinates: [[[-8.9133, 38.5388], [-8.9127, 38.5388], [-8.9127, 38.5392], [-8.9133, 38.5392], [-8.9133, 38.5388]]]};
const wide: GeoJSON.Polygon = {type: "Polygon", coordinates: [[[-9.2, 38.2], [-8.6, 38.2], [-8.6, 38.8], [-9.2, 38.8], [-9.2, 38.2]]]};

describe("area candidate drilldown", () => {
  it("frames a small search area tightly and a wide scouting area only as far as its bounds", () => {
    expect(containerExploreMaximumZoom("SEARCH_AREA")).toBe(18);
    expect(containerExploreMaximumZoom("REGION")).toBeLessThan(15);
    expect(containerExploreMaximumZoom("SECTOR")).toBe(18);
    const small = polygonBounds(circle);
    expect(small).toBeDefined();
    expect(areaFitZoom(small!, 1000, 700, 38.54)).toBe(AREA_SELECTION_MAX_ZOOM);
    expect(areaFitZoom(polygonBounds(wide)!, 1000, 700, 38.5)).toBeLessThan(14);
  });

  it("keeps unselected area outlines behind the overview gate and shows the opened one", () => {
    expect(detectorAreaVisible(false, 14)).toBe(false);
    expect(detectorAreaVisible(false, 15)).toBe(true);
    expect(detectorAreaVisible(true, 8)).toBe(true);
  });

  it("attaches the opened footprint and refits when that polygon arrives", () => {
    const marker = {candidateId: "area-1", footprint: undefined as GeoJSON.Polygon | undefined};
    const detail = {candidateId: "area-1", footprint: circle};
    expect(withSelectedCandidateFootprint([marker], "other", detail)).toEqual([marker]);
    const attached = withSelectedCandidateFootprint([marker], "area-1", detail);
    expect(attached[0]?.footprint).toBe(circle);
    expect(withSelectedCandidateFootprint(attached, "area-1", detail)).toBe(attached);
    const added = withSelectedCandidateFootprint([], "area-1", detail);
    expect(added).toEqual([detail]);
    expect(detectorSelectionFrameKey("area-1", false)).toBe("area-1");
    expect(detectorSelectionFrameKey("area-1", true)).toBe("area-1:footprint");
    expect(detectorSelectionFrameKey(undefined, true)).toBeUndefined();
  });
});
