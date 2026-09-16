import { DiscoveryCandidateSchema, type DiscoveryCandidate } from "@topomare/rockdev-contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DetectorReviewPanel } from "../src/DetectorReviewPanel.js";

function candidate(heightMetres:number|null,exclusionReasons:string[]=[],candidateKind:DiscoveryCandidate["candidateKind"]="BOULDER") {
  return DiscoveryCandidateSchema.parse({
    candidateId:"10000000-0000-4000-8000-000000000001",objectId:"20000000-0000-4000-8000-000000000001",
    candidateKind,status:"CONFIRMED",score:.8,modalities:["LIDAR"],geologicalDecision:"NO_VETO",
    location:{type:"Point",coordinates:[-9.09,38.44]},
    footprint:{type:"Polygon",coordinates:[[[-9.0901,38.4399],[-9.0899,38.4399],[-9.0899,38.4401],[-9.0901,38.4401],[-9.0901,38.4399]]]},
    base:null,sourceFace:null,metrics:{heightMetres,heightUncertaintyMetres:heightMetres===null?null:.3,
      faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:null,areaSquareMetres:16},
    reasonCodes:[],reviewFlags:[],geology:{lithologies:[],contexts:[],behavior:[],composition:"UNSPECIFIED",coverage:"MISSING",conflictingObjectEvidence:false},
    geologicalGate:{decision:"NO_VETO",reasonCodes:[],evidenceIds:[],scoreContribution:0},
    excluded:exclusionReasons.length>0,exclusionReasons,evidence:[],observationRevision:1,createdAt:"2026-09-16T00:00:00.000Z",
  });
}

function render(value:DiscoveryCandidate) {
  return renderToStaticMarkup(createElement(DetectorReviewPanel,{online:false,candidate:value}));
}

describe("discovery height review presentation",()=>{
  it("retains an above-limit measured height and uncertainty beside the authoritative exclusion",()=>{
    const html=render(candidate(7.4,["BOULDER_HEIGHT_ABOVE_MAXIMUM"]));
    expect(html).toContain("7.4 m");
    expect(html).toContain("±0.3 m");
    expect(html).toContain("Boulder predictions require an exposed height of 2–5 m");
    expect(html).toContain("exceeds the 5 m maximum");
    expect(html).not.toContain("BOULDER_HEIGHT_ABOVE_MAXIMUM");
  });
  it("keeps unmeasured confirmed objects unverified instead of presenting a qualifying height",()=>{
    const html=render(candidate(null,["BOULDER_HEIGHT_UNVERIFIED"]));
    expect(html).toContain("<th>Exposed height</th><td>Unverified");
    expect(html).toContain("uncertainty unverified");
    expect(html).toContain("even when the object is confirmed present");
  });
  it.each([2,5])("shows the accepted %s m endpoint without adding a local exclusion",height=>{
    const html=render(candidate(height));
    expect(html).toContain(`${height.toFixed(1)} m`);
    expect(html).not.toContain("Prediction requires review or is excluded");
  });
  it("keeps the range notice specific to boulders and short cliffs",()=>{
    expect(render(candidate(3,[],"LOW_CLIFF"))).toContain("Short-cliff predictions require an exposed height of 2–5 m");
    expect(render(candidate(12,[],"CLIFF_TO_APRON"))).not.toContain("predictions require an exposed height of 2–5 m");
  });
});
