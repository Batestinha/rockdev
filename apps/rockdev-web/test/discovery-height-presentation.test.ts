import { DiscoveryCandidateSchema, type DiscoveryCandidate } from "@topomare/rockdev-contracts";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {afterEach,beforeEach,describe, expect, it } from "vitest";
import { DetectorReviewPanel } from "../src/DetectorReviewPanel.js";
import { PhotoUploadsProvider } from "../src/PhotoUploads.js";
import { MapLegend } from "../src/MapLegend.js";
import { LanguageProvider } from "../src/language.js";
import {getPreferences,publishPreferences} from '../src/workspace-preferences.js';
let priorLanguage=getPreferences().language;
beforeEach(()=>{priorLanguage=getPreferences().language;publishPreferences({language:'en'});});
afterEach(()=>publishPreferences({language:priorLanguage}));

function candidate(heightMetres:number|null,exclusionReasons:string[]=[],candidateKind:DiscoveryCandidate["candidateKind"]="BOULDER") {
  return DiscoveryCandidateSchema.parse({
    candidateId:"10000000-0000-4000-8000-000000000001",objectId:"20000000-0000-4000-8000-000000000001",
    candidateKind,status:"UNREVIEWED",reviewedPlaceId:null,score:.8,modalities:["LIDAR"],geologicalDecision:"NO_VETO",
    location:{type:"Point",coordinates:[-9.09,38.44]},
    footprint:{type:"Polygon",coordinates:[[[-9.0901,38.4399],[-9.0899,38.4399],[-9.0899,38.4401],[-9.0901,38.4401],[-9.0901,38.4399]]]},
    base:null,sourceFace:null,metrics:{heightMetres,heightUncertaintyMetres:heightMetres===null?null:.3,
      faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:null,areaSquareMetres:16},
    reasonCodes:[],reviewFlags:[],geology:{lithologies:[],contexts:[],behavior:[],composition:"UNSPECIFIED",coverage:"MISSING",conflictingObjectEvidence:false},
    geologicalGate:{decision:"NO_VETO",reasonCodes:[],evidenceIds:[],scoreContribution:0},
    excluded:exclusionReasons.length>0,exclusionReasons,evidence:[],observationRevision:1,createdAt:"2026-09-16T00:00:00.000Z",
  });
}

function renderLocalized(children:ReactNode) {
  return renderToStaticMarkup(createElement(LanguageProvider,{children}));
}
function render(value:DiscoveryCandidate) {
  return renderLocalized(createElement(PhotoUploadsProvider, {children: createElement(DetectorReviewPanel,{online:false,candidate:value})}));
}

describe("discovery height review presentation",()=>{
  it("retains an above-limit measured height and uncertainty beside the authoritative exclusion",()=>{
    const html=render(candidate(12.4,["BOULDER_HEIGHT_ABOVE_MAXIMUM"]));
    expect(html).toContain("12.4 m");
    expect(html).toContain("±0.3 m");
    expect(html).toContain("This earlier result used a 2–10 m exposed-height filter");
    expect(html).toContain("exceeds the 10 m maximum");
    expect(html).not.toContain("BOULDER_HEIGHT_ABOVE_MAXIMUM");
  });
  it("keeps unmeasured confirmed objects unverified instead of presenting a qualifying height",()=>{
    const html=render(candidate(null,["BOULDER_HEIGHT_UNVERIFIED"]));
    expect(html).toContain("<th>Exposed height</th><td>Unverified");
    expect(html).toContain("uncertainty unverified");
    expect(html).toContain("even when the object is confirmed present");
  });
  it.each([2,10])("shows the accepted %s m endpoint without adding a local exclusion",height=>{
    const html=render(candidate(height));
    expect(html).toContain(`${height.toFixed(1)} m`);
    expect(html).not.toContain("Prediction requires review or is excluded");
  });
  it("keeps the range notice specific to boulders and short cliffs",()=>{
    expect(render(candidate(3,[],"LOW_CLIFF"))).toContain("This earlier result used a 2–10 m exposed-height filter");
    expect(render(candidate(21,[],"CLIFF_TO_APRON"))).not.toContain("predictions require an exposed height of 2–10 m");
  });
  it("groups possible objects separately from plausible search locations in the rendered legend",()=>{
    const html=renderLocalized(createElement(MapLegend,{candidates:true}));
    const direct=html.match(/role="group" aria-label="Climbing-feature candidates">([\s\S]*?)<\/div>/)?.[1];
    const location=html.match(/role="group" aria-label="Bouldering scouting areas">([\s\S]*?)<\/div>/)?.[1];
    expect(direct).toContain("Climbing feature");
    expect(direct).not.toContain("earlier scanner");
    expect(direct).toContain("unresolved measurements remain unknown");
    expect(html).not.toContain("2–10 m");
    expect(html).not.toContain("over 20 m");
    expect(direct).not.toContain("Rockfall prospect · earlier scanner");
    expect(location).toContain("Bouldering scouting area");
    expect(location).not.toContain("earlier scanner");
    expect(location).toContain("Individual boulders, their positions");
    expect(location).not.toContain("Boulder candidate · earlier scanner");
    expect(location).not.toContain("Climbing feature · earlier scanner");
  });
  it('explains feature icons and lifecycle badges once when both map layers are visible',()=>{
    const html=renderLocalized(createElement(MapLegend,{candidates:true,places:true}));
    expect(html).toContain('Rock features');
    expect(html).toContain('Shape and main colour identify the object');
    expect(html).toContain('Container marker behavior');
    expect(html).toContain('S, A and R identify sectors, areas and regions');
    for(const label of ['Potential · Human','Busted','In development · early','In development · advanced']) {
      expect(html.split(label)).toHaveLength(2);
    }
  });
  it.each(["BOULDER","LOW_CLIFF"] as const)("keeps unreviewed %s detections clearly provisional",kind=>{
    const html=render({...candidate(3,[],kind),status:"UNREVIEWED"});
    expect(html).toContain("Climbing-feature candidates");
    expect(html).toContain("Observed geometry suggests a climbing opportunity");
    expect(html).toContain("Potential · Machine");
    expect(html).not.toContain("Rockfall setting is present");
    expect(html).not.toContain("Teach discovery from source evidence");
  });
  it('shows separate positive find counts for a rockfall search area',()=>{
    const html=render({...candidate(22.8,[],'CLIFF_TO_APRON'),rockfallFeedback:{radiusMetres:50,boulderCount:2,scoreContribution:.08}}).replace(/<!--.*?-->/gu,'');
    expect(html).toContain('2 boulders created within 50 m');
    expect(html).toContain('Positive search feedback adds 0.08');
  });
  it("reviews even a confirmed rockfall setting without asserting an individual boulder is present",()=>{
    const html=render(candidate(22.8,[],"CLIFF_TO_APRON"));
    expect(html).toContain("Bouldering scouting areas");
    expect(html).toContain("Rockfall prospect · earlier scanner");
    expect(html).toContain("Individual boulders, their positions and climbing suitability still need field review");
    expect(html).toContain("Source cliff height</th><td>22.8 m");
    expect(html).toContain("source cliff over 20 m");
    expect(html).toContain("Apron slope");
    expect(html).not.toContain("Rockfall setting is present");
    expect(html).not.toContain("Rockfall setting is absent");
    expect(html).not.toContain("Teach discovery from source evidence");
    expect(html).toContain("a receiving area still needs its own evidence");
    expect(html).not.toContain("Object is present");
    expect(html).not.toContain("Object is absent");
  });
  it.each([
    [null,"APRON_SOURCE_HEIGHT_UNVERIFIED","Source cliff height is unverified"],
    [20,"APRON_SOURCE_HEIGHT_NOT_ABOVE_ROCKFALL_MINIMUM","Source cliff height is 20 m or less"],
  ] as const)("explains a withheld rockfall location with %s m source height",(height,reason,explanation)=>{
    const html=render(candidate(height,[reason],"CLIFF_TO_APRON"));
    expect(html).toContain(explanation);
    expect(html).not.toContain(reason);
    expect(html).toContain("strictly above 20 m");
  });
});

import {ScannerDetectorsPanel} from '../src/ScannerDetectorsPanel.js';
function modular(kind:'CLIMBING_FEATURE'|'SCOUTING_AREA'):DiscoveryCandidate {
 const area=kind==='SCOUTING_AREA',id=area?'WEATHERED_BEDROCK':'STEEP_FACES';
 return DiscoveryCandidateSchema.parse({...candidate(area?null:15,[],kind),detectionEvidence:{schemaVersion:1,contract:'rockdev.scanner-detection-evidence.v1',
  policy:'modular-climbing-features-v1',scope:area?'AREA':'FEATURE',detectors:[id],pathways:[area?'ENVIRONMENT':'DIRECT'],
  observation:area?'INFERRED_ENVIRONMENT':'OBSERVED_GEOMETRY',qualification:{[id]:'a'.repeat(64)},
  evaluation:{heightFit:null,faceWidthMetres:null,faceContinuity:null,landing:'UNRESOLVED',featureConcentration:null,geometryConfidence:.7,access:'UNKNOWN'},
  sourceSupport:{eligiblePoints:100,facePoints:0,vegetationFraction:.1,extent:area?'INFERRED':'PARTIAL',height:area?'UNKNOWN':'LOWER_BOUND'}}});
}
describe('modular scanner presentation',()=>{
 it('keeps a 15 m geometry candidate and its unresolved landing separate from earlier height rules',()=>{
  const html=render(modular('CLIMBING_FEATURE'));
  expect(html).toContain('15.0 m');expect(html).toContain('Landing unresolved');expect(html).toContain('Steep faces');
  expect(html).not.toContain('Earlier scanner height rules');expect(html).not.toContain('2–10 m');expect(html).not.toContain('over 20 m');
 });
 it('explains weathered bedrock without requiring a cliff or asserting individual boulder heights',()=>{
  const html=render(modular('SCOUTING_AREA'));
  expect(html).toContain('Weathered bedrock landscapes');expect(html).toContain('Individual boulders and their heights remain unverified');
  expect(html).not.toContain('source cliff over 20 m');expect(html).not.toContain('Earlier scanner height rules');
 });
 it('shows all six paths offline without inventing their activation status',()=>{
  const html=renderLocalized(createElement(ScannerDetectorsPanel,{online:false,canAdmin:false}));
  for(const label of ['Direct feature detection','Boulder-forming environments','Steep faces','Height discontinuities','Isolated relief features','Complex rock clusters','Rockfall receiving areas','Weathered bedrock landscapes'])expect(html).toContain(label);
  expect(html).toContain('Connect to check which detectors are enabled');expect(html).not.toContain('No new detector is enabled');
  expect(html).not.toContain('Enable qualified detector');expect(html).not.toContain('Field benchmark file');
 });
});
