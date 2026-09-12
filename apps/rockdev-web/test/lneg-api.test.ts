import { beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalJson } from "@topomare/rockdev-contracts";
import { importLnegFile, lnegHistory, loadLnegInput } from "../src/lneg-api.js";
const {api}=vi.hoisted(()=>({api:vi.fn()}));
vi.mock("@topomare/rockdev-web-ui",()=>({apiRequest:api}));
const id=(n:number)=>`10000000-0000-4000-8000-${String(n).padStart(12,"0")}`,sha="a".repeat(64),date="2026-09-12T00:00:00.000Z";
const response=(value:unknown)=>new Response(JSON.stringify(value));
const release={schemaVersion:1,contract:"topomare.rockdev.lneg-detector-context.v1",contextReleaseId:id(1),sourceMetadataUrl:"https://fixture.example/lneg",
  lithologyCollectionSha256:sha,faultCollectionSha256:sha,featureBatchSha256:sha,coordinateReferenceSystem:"EPSG:3763",scaleDenominator:1000000,usageClass:"NON_COMMERCIAL",registeredAt:date};
const batch={batchId:id(2),release,featureCount:1,acquiredAt:date,sourceReviewSha256:sha,registeredBy:id(3),lithologyCollectionId:"lithology",faultCollectionId:"faults"};
describe("current LNEG browser transport",()=>{
  beforeEach(()=>api.mockReset());
  it("retains reviewed source bytes on retry and rejects a crossed source acknowledgement",async()=>{
    const request={mutationId:id(4),release,lithologyCollectionId:"lithology",faultCollectionId:"faults",sourceReviewSha256:sha};
    const file=new File([JSON.stringify(request)],"reviewed.json",{type:"application/json"});
    api.mockRejectedValueOnce(new TypeError("Response lost")).mockResolvedValueOnce(response({contextRelease:release,replayed:true}));
    await expect(importLnegFile("source",file)).rejects.toThrow("Response lost");
    await expect(importLnegFile("source",file)).resolves.toBe(true);
    expect(api.mock.calls[0]![1].body).toBe(api.mock.calls[1]![1].body);
    expect(api.mock.calls[0]![1]).toMatchObject({method:"POST",cache:"no-store",redirect:"error"});
    api.mockResolvedValueOnce(response({contextRelease:{...release,contextReleaseId:id(5)},replayed:false}));
    await expect(importLnegFile("source",file)).rejects.toThrow(/reviewed source/u);
  });
  it("rejects crossed history cursors, private fields and oversized history responses",async()=>{
    api.mockResolvedValueOnce(response({batches:[batch],nextBeforeId:null}));
    await expect(lnegHistory("contexts",id(3))).resolves.toMatchObject({batches:[batch]});
    api.mockResolvedValueOnce(response({batches:[batch],nextBeforeId:id(3)}));
    await expect(lnegHistory("contexts")).rejects.toThrow(/cursor/u);
    api.mockResolvedValueOnce(response({batches:[{...batch,credentialSecretRef:"private"}],nextBeforeId:null}));
    await expect(lnegHistory("contexts")).rejects.toThrow();
    api.mockResolvedValueOnce(new Response("x".repeat(4_194_305)));
    await expect(lnegHistory("contexts")).rejects.toThrow(/size limit/u);
  });
  it("checks the sealed input digest and the requested identity before recovery",async()=>{
    const geology={lithology:"carbonate",geologicalSystem:"Jurassic",provenanceFeatureId:"fixture:1",ambiguous:false,missing:false,
      contactDistanceBand:"ON",faultDistanceBand:"MISSING",contextFeatureSha256:sha};
    const point={type:"Point",coordinates:[-9,38]};
    const input={schemaVersion:2,contract:"topomare.rockdev.lneg-shadow-training-request.v2",experimentId:id(5),preparedBy:id(6),preparedAt:date,regularization:.0001,
      basis:{trainingSnapshotId:id(7),trainingSnapshotSha256:sha,trainingReceiptId:id(8),trainingReceiptSha256:sha,baselineModelVersion:"baseline",baselineModelSha256:sha,
        areaBindingId:id(9),sourceRegistrationId:id(10),sourceReleaseId:id(11),generationProfileId:id(12),generationProfileDigest:sha,candidateRunId:id(13),
        contextReleaseId:id(1),featureBatchId:id(2),featureBatchSha256:sha,sourceReviewSha256:sha},
      examples:Array.from({length:4},(_,n)=>({ordinal:n,exampleId:id(20+n),subjectId:id(30+n),sourceKind:n%2===0?"MANUAL_BOULDER":"CANDIDATE_LABEL",
        geometryRevision:n%2===0?1:null,truth:n%2===0,partition:n<2?"TRAIN":"HOLDOUT",featureSha256:sha,location:point,baselineScore:.5,geology})),
      candidates:[{candidateId:id(40),featureSha256:sha,location:point,baselineScore:.5,geology}]};
    const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalJson(input)));
    const inputSha256=[...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,"0")).join("");
    const retained={input,inputSha256,replayed:true};
    api.mockResolvedValueOnce(response(retained));await expect(loadLnegInput(id(5))).resolves.toEqual(retained);
    api.mockResolvedValueOnce(response(retained));await expect(loadLnegInput(id(6))).rejects.toThrow(/another experiment/u);
    api.mockResolvedValueOnce(response({...retained,inputSha256:sha}));await expect(loadLnegInput(id(5))).rejects.toThrow(/digest/u);
  });
});
