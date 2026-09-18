import {describe,expect,it} from "vitest";
import {discoveryReviewReason} from "../src/discovery-review-presentation.js";

describe("inferred discovery review context",()=>{
  it("describes an unverified image lead without claiming a human negative or confirmed rock",()=>{
    expect(discoveryReviewReason("BOOTSTRAP_VISUAL_REVIEW_REQUIRED")).toContain("has not established that this object is rock");
    expect(discoveryReviewReason("VISUAL_SURFACE_REVIEW_BUILDING:retained-evidence-id")).toBe("Image evidence overlaps a building; this needs review.");
    expect(discoveryReviewReason("ROAD_CORRIDOR_ANCHOR_REVIEW:packet:feature")).toContain("mapped road corridor");
    expect(discoveryReviewReason("VISUAL_SURFACE_REVIEW_ARTIFICIAL_STRUCTURE:id")).toContain("wall or another artificial structure");
  });
  it("explains the height veto separately from whether the boulder is present",()=>{
    expect(discoveryReviewReason("BOULDER_HEIGHT_UNVERIFIED")).toContain("even when the object is confirmed present");
    expect(discoveryReviewReason("BOULDER_HEIGHT_UNVERIFIED")).toContain("from 2 m to 10 m");
    expect(discoveryReviewReason("BOULDER_HEIGHT_BELOW_MINIMUM")).toContain("below the 2 m minimum");
    expect(discoveryReviewReason("BOULDER_HEIGHT_ABOVE_MAXIMUM")).toContain("exceeds the 10 m maximum");
  });
  it("requires source cliffs strictly above the short-cliff range for rockfall search locations",()=>{
    expect(discoveryReviewReason("APRON_SOURCE_HEIGHT_UNVERIFIED")).toContain("measured source cliff height strictly above 20 m");
    expect(discoveryReviewReason("APRON_SOURCE_HEIGHT_NOT_ABOVE_ROCKFALL_MINIMUM")).toContain("Source cliff height is 20 m or less");
  });
});
