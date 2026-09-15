import {describe,expect,it} from "vitest";
import {discoveryReviewReason} from "../src/discovery-review-presentation.js";

describe("inferred discovery review context",()=>{
  it("describes an unverified image lead without claiming a human negative or confirmed rock",()=>{
    expect(discoveryReviewReason("BOOTSTRAP_VISUAL_REVIEW_REQUIRED")).toContain("has not established that this object is rock");
    expect(discoveryReviewReason("VISUAL_SURFACE_REVIEW_BUILDING:retained-evidence-id")).toBe("Image evidence overlaps a building; this needs review.");
    expect(discoveryReviewReason("ROAD_CORRIDOR_ANCHOR_REVIEW:packet:feature")).toContain("mapped road corridor");
    expect(discoveryReviewReason("VISUAL_SURFACE_REVIEW_ARTIFICIAL_STRUCTURE:id")).toContain("wall or another artificial structure");
  });
});
