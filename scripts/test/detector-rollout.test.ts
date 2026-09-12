import { describe, expect, it } from "vitest";
import type { RockdevDetectorRolloutEvidenceV3, RockdevDetectorSourceV2RegistrationRequest } from "@topomare/rockdev-contracts";
import { requiredDetectorSourceTargetFiles, validateDetectorRolloutStage } from "../validate-detector-rollout.js";

const registration: RockdevDetectorSourceV2RegistrationRequest = {
  source:{schemaVersion:2,contract:"topomare.rockdev.detector-source.v2",sourceReleaseId:"81b5b6d3-a4c1-4814-8c68-9457708ae616",
    areaPlaceId:"28c89aee-1867-41c7-b529-7832ef9fc9e3",areaGeometryRevision:1,sourceManifestSha256:"1".repeat(64),approvedAt:"2030-01-01T00:00:00.000Z",
    artifacts:(["SOURCE_MANIFEST","LIDAR_COG","LAND_AOI","ACCESS_WAYS"] as const).map(kind=>({kind,fileName:`${kind}.json`,sha256:"1".repeat(64),byteSize:5}))},
  accessEvidence:{osmSnapshotAt:"2030-01-01T00:00:00.000Z",coordinateReferenceSystem:"EPSG:3763",includedHighwayClasses:["path"],
    excludedHighwayClasses:["motorway","motorway_link","construction","proposed","platform"],wayCount:1},
};
const run={runId:"28c89aee-1867-41c7-b529-7832ef9fc9e3",jobId:"3afdf198-c176-4acb-a58e-9d5c86ecc896",
  jobSha256:"1".repeat(64),receiptSha256:"2".repeat(64),runSha256:"3".repeat(64),candidatesSha256:"4".repeat(64),
  mode:"SHADOW" as const,succeeded:true,candidateCount:5,featureCount:5,featureComplete:true};
const evidence: RockdevDetectorRolloutEvidenceV3 = {schemaVersion:3,contract:"topomare.rockdev.detector-rollout-evidence.v3",
  source:registration.source,registrationSha256:"5".repeat(64),sourceRegistrationId:run.jobId,
  sourceRegistered:true,sourceArtifactsExact:true,sourceApproved:true,sourceCurrent:true,scan:run,
  active:{modelVersion:"current-cnn",modelSha256:"6".repeat(64),trainingReceiptSha256:"7".repeat(64),snapshotSha256:"8".repeat(64),
    shadowEligible:true,shadow:run,automatic:{...run,mode:"AUTO_CREATE",runId:"bf41eeec-c63b-49fa-89d0-b3c5f95c36c4"},createdSectorCount:5,remainingCount:0},
};
const local={exactSourceArtifacts:true,sourceSeedReceipt:true,scanReceipt:true,shadowReceipt:true,automaticReceipt:true};

describe("current detector rollout declarations",()=>{
  it("seeds all four current inputs and the exact reviewed registration, without a disk job inbox",()=>{
    const files=requiredDetectorSourceTargetFiles(registration);
    expect(files).toHaveLength(5);expect(files).toContain("inputs/ACCESS_WAYS.json");
    expect(files.at(-1)).toMatch(/^inputs\/registration-[a-f0-9]{64}\.json$/u);
    expect(files.every(file=>file.startsWith("inputs/"))).toBe(true);
  });
  it("requires progressively stronger current source, run and model evidence",()=>{
    expect(validateDetectorRolloutStage("SEEDED",undefined,local)).toHaveLength(2);
    expect(validateDetectorRolloutStage("FIELD_REVIEW",evidence,local)).toContain("complete_features");
    expect(validateDetectorRolloutStage("ACTIVE",evidence,local)).toContain("active_model");
    expect(()=>validateDetectorRolloutStage("FIELD_REVIEW",{...evidence,sourceCurrent:false},local)).toThrow(/source_not_current/u);
    expect(()=>validateDetectorRolloutStage("FIELD_REVIEW",{...evidence,scan:{...run,candidateCount:0}},local)).toThrow(/field_review_gate/u);
  });
  it("requires an eligible current shadow and both exact retained worker receipts",()=>{
    expect(()=>validateDetectorRolloutStage("ACTIVE",{...evidence,active:{...evidence.active!,shadowEligible:false}},local)).toThrow(/active_gate/u);
    for (const missing of ["shadowReceipt","automaticReceipt"] as const) {
      expect(()=>validateDetectorRolloutStage("ACTIVE",evidence,{...local,[missing]:false})).toThrow(/active_gate/u);
    }
    expect(()=>validateDetectorRolloutStage("ACTIVE",{...evidence,active:null},local)).toThrow(/active_gate/u);
  });
});
