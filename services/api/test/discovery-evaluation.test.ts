import { describe, expect, it } from "vitest";
import {
  DiscoveryEvaluationPayloadSchema, DiscoveryEvaluationReceiptSchema, DiscoveryLearningSceneSchema, DiscoveryTrainingSnapshotSchema,
  type DiscoveryLearningScene,
} from "@topomare/rockdev-contracts";
import {discoveryBoxIou,evaluateDiscoveryReceipt,learningEvidenceCounts,learningSceneCounts} from "../src/rockdev/discovery-evaluation.js";
import { discoveryDigest, discoveryUuid } from "../src/rockdev/discovery-support.js";

const sha=discoveryDigest("isolated evaluation artifact");
const artifact={key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:128,mediaType:"application/octet-stream"};
const raster=(key:string)=>{const digest=discoveryDigest(key);return {...artifact,sha256:digest,key:`discovery/artifacts/sha256/${digest.slice(0,2)}/${digest}`};};
const kinds=["BOULDER","LOW_CLIFF"] as const;
type Kind=typeof kinds[number];
function scene(area:number,options:{kind?:Kind;count?:number;partition?:"TRAIN"|"VALIDATION"|"TEST"}={}):DiscoveryLearningScene {
  const kind=options.kind??"BOULDER",count=options.count??20;
  const annotations=Array.from({length:count},(_,index)=>({objectId:discoveryUuid(`object:${kind}:${area}:${index}`),
    observationId:discoveryUuid(`observation:${kind}:${area}:${index}`),revision:1,kind,presence:true,
    box:[4+index%5*36,4+Math.floor(index/5)*36,20+index%5*36,20+Math.floor(index/5)*36]}));
  const marked={fullyReviewed:true,reviewedRegions:[],annotations};
  return DiscoveryLearningSceneSchema.parse({sceneId:`scene:${kind}:${area}`,areaId:`area:${area}`,spatialGroup:`group:${area}`,
    partition:options.partition??"TEST",modality:"LIDAR",sourceId:`source:${area}`,sourceSha256:discoveryDigest(`source:${area}`),
    raster:raster(`area raster:${area}`),window:{column:0,row:0,width:256,height:256},...marked,annotationSha256:discoveryDigest(marked)});
}
function annotated(value:DiscoveryLearningScene):DiscoveryLearningScene {
  return {...value,annotationSha256:discoveryDigest({fullyReviewed:value.fullyReviewed,reviewedRegions:value.reviewedRegions,annotations:value.annotations})};
}
function fixture(scenes=Array.from({length:5},(_,area)=>scene(area)),options:{kinds?:Kind[];hits?:number;baselineHits?:number;partition?:"TEST"|"VALIDATION"}={}) {
  const snapshot=DiscoveryTrainingSnapshotSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-training-snapshot.v1",
    snapshotId:discoveryUuid("evaluation snapshot"),cutoffAt:"2026-09-14T00:00:00Z",modality:"LIDAR",candidateKinds:options.kinds??["BOULDER"],scenes});
  const snapshotSha256=discoveryDigest(snapshot);
  const payload=DiscoveryEvaluationPayloadSchema.parse({snapshot,snapshotSha256,model:{...artifact,architecture:"TERRAIN_FCN_V1",
    modelVersion:"fixture-v1",snapshotSha256,candidateKinds:snapshot.candidateKinds},baselineEngine:"GEOMETRY",partition:options.partition??"TEST",
    scoreThreshold:.35,baselineScoreThreshold:.35,iouThreshold:.5,maxSeconds:30});
  const receipt=DiscoveryEvaluationReceiptSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-evaluation-receipt.v1",
    snapshotId:snapshot.snapshotId,snapshotSha256,modelSha256:sha,baselineEngine:"GEOMETRY",partition:payload.partition,
    scoreThreshold:.35,baselineScoreThreshold:.35,iouThreshold:.5,status:"COMPLETED",checkpoint:artifact,
    scenes:scenes.filter(s=>s.partition===payload.partition).map(s=>({sceneId:s.sceneId,sourceSha256:s.sourceSha256,annotationSha256:s.annotationSha256,
      predictions:s.annotations.filter(a=>a.presence).slice(0,options.hits??18).map(a=>({kind:a.kind,box:a.box,score:.9})),
      baselinePredictions:s.annotations.filter(a=>a.presence).slice(0,options.baselineHits??16).map(a=>({kind:a.kind,box:a.box,score:.9}))})),
    evaluatorSha256:sha,imageDigest:`sha256:${sha}`,resources:{wallSeconds:1,peakRssMiB:1,cpuThreads:1}});
  return {payload,receipt};
}

describe("discovery independent evaluation and promotion",()=>{
  it("reports context recall from frozen object evidence while leaving unclassified contexts unknown",()=>{
    const {payload,receipt}=fixture([scene(0)],{hits:18,baselineHits:16});
    payload.snapshot.contextsByObject=Object.fromEntries(payload.snapshot.scenes[0]!.annotations.map((a,index)=>
      [a.objectId,index<10?["BEACH"]:index<19?["TALUS","COLLUVIUM"]:[]]));
    payload.snapshotSha256=discoveryDigest(payload.snapshot);payload.model.snapshotSha256=payload.snapshotSha256;
    receipt.snapshotSha256=payload.snapshotSha256;
    const result=evaluateDiscoveryReceipt(payload,receipt);
    expect(result.metrics.current.byContext["BOULDER:BEACH"]).toMatchObject({positiveObjects:10,truePositives:10,recall:1});
    expect(result.metrics.current.byContext["BOULDER:TALUS"]).toMatchObject({positiveObjects:9,truePositives:8,falseNegatives:1});
    expect(result.metrics.current.byContext["BOULDER:COLLUVIUM"]).toEqual(result.metrics.current.byContext["BOULDER:TALUS"]);
    expect(result.metrics.current.byContext["BOULDER:UNKNOWN"]).toMatchObject({positiveObjects:1,truePositives:0,recall:0});
    expect(result.metrics.current.byContext["BOULDER:BEACH"]).not.toHaveProperty("precision");
  });
  it("promotes only measured improvement across enough independently held-out objects and areas",()=>{
    const {payload,receipt}=fixture(),result=evaluateDiscoveryReceipt(payload,receipt);
    expect(result.gatePassed).toBe(true);expect(result.reasonCodes).toEqual([]);
    expect(result.metrics.current.byKind.BOULDER).toMatchObject({positiveObjects:100,areas:5,truePositives:90,falseNegatives:10,falsePositives:0,recall:.9,precision:1});
    expect(result.metrics.current.overall.f2).toBeCloseTo(450/490);
    expect(result.metrics.baseline.overall).toMatchObject({truePositives:80,falseNegatives:20,recall:.8});
    expect(discoveryBoxIou([0,0,4,4],[0,0,4,4])).toBe(1);
    expect(discoveryBoxIou([0,0,4,4],[4,0,8,4])).toBe(0);
  });

  it("counts a physical positive only once across overlapping source observations",()=>{
    const originals=Array.from({length:5},(_,area)=>scene(area));
    const copies=originals.map(s=>({...s,sceneId:`${s.sceneId}:overlap`}));
    const {payload,receipt}=fixture([...originals,...copies]);
    const result=evaluateDiscoveryReceipt(payload,receipt);
    expect(result.metrics.current.byKind.BOULDER).toMatchObject({positiveObjects:100,truePositives:90,falseNegatives:10,areas:5});
    expect(result.metrics.sceneCount).toBe(10);
    const one=scene(0),repeated=Array.from({length:5},(_,index)=>({...one,sceneId:`same-window:${index}`}));
    const insufficient=fixture(repeated,{hits:20,baselineHits:10});
    const rejected=evaluateDiscoveryReceipt(insufficient.payload,insufficient.receipt);
    expect(rejected.metrics.current.byKind.BOULDER).toMatchObject({positiveObjects:20,truePositives:20,areas:1});
    expect(rejected.reasonCodes).toContain("BOULDER_INSUFFICIENT_HELD_OUT_COVERAGE");expect(rejected.gatePassed).toBe(false);
  });

  it("deduplicates explicit positive and negative training objects and ignores held-out labels in training readiness",()=>{
    const train=scene(0,{partition:"TRAIN"});
    train.annotations[0]!.presence=false;
    const clones=Array.from({length:5},(_,index)=>annotated({...train,sceneId:`training-overlap:${index}`,areaId:`renamed-area:${index}`}));
    expect(learningSceneCounts([...clones,scene(1,{partition:"TEST"}),scene(2,{partition:"VALIDATION"})]))
      .toEqual({positives:19,negatives:1,trainingAreas:1});
  });

  it("reports deduplicated evidence for every partition without advancing TRAIN from held-out labels",()=>{
    const train=scene(0,{partition:"TRAIN"});train.annotations[0]!.presence=false;
    const duplicated=annotated({...train,sceneId:"overlapping-train-window"});
    const validation=scene(1,{partition:"VALIDATION",kind:"LOW_CLIFF",count:2});
    const test=scene(2,{partition:"TEST",count:0});
    const counts=learningEvidenceCounts([annotated(train),duplicated,validation,test]);
    expect(counts.BOULDER.TRAIN).toEqual({positiveObjects:19,negativeObjects:1,geographicAreas:1});
    expect(counts.BOULDER.TEST).toEqual({positiveObjects:0,negativeObjects:1,geographicAreas:1});
    expect(counts.LOW_CLIFF.VALIDATION).toEqual({positiveObjects:2,negativeObjects:0,geographicAreas:1});
    expect(learningSceneCounts([validation,test])).toEqual({positives:0,negatives:0,trainingAreas:0});
  });

  it("rejects snapshots which move one physical object or spatial group across partitions",()=>{
    const heldOut=scene(0),train=scene(1,{partition:"TRAIN"});
    const base=fixture([heldOut,train]).payload.snapshot;
    expect(DiscoveryTrainingSnapshotSchema.safeParse({...base,scenes:[heldOut,{...train,spatialGroup:heldOut.spatialGroup}]}).success).toBe(false);
    const copiedObject={...train,annotations:[{...train.annotations[0]!,objectId:heldOut.annotations[0]!.objectId}]};
    expect(DiscoveryTrainingSnapshotSchema.safeParse({...base,scenes:[heldOut,copiedObject]}).success).toBe(false);
    expect(DiscoveryTrainingSnapshotSchema.safeParse({...base,scenes:[heldOut,heldOut]}).success).toBe(false);
  });

  it("requires exactly the frozen held-out scenes and their source and annotation bytes",()=>{
    const {payload,receipt}=fixture([...Array.from({length:5},(_,area)=>scene(area)),scene(8,{partition:"TRAIN"})]);
    expect(evaluateDiscoveryReceipt(payload,receipt).gatePassed).toBe(true);
    expect(()=>evaluateDiscoveryReceipt(payload,{...receipt,scenes:receipt.scenes.slice(1)})).toThrow(expect.objectContaining({code:"evaluation_coverage"}));
    expect(()=>evaluateDiscoveryReceipt(payload,{...receipt,scenes:[...receipt.scenes,receipt.scenes[0]]})).toThrow(expect.objectContaining({code:"evaluation_coverage"}));
    for(const field of ["sourceSha256","annotationSha256"] as const) {
      const altered=structuredClone(receipt);altered.scenes[0]![field]=discoveryDigest("different immutable bytes");
      expect(()=>evaluateDiscoveryReceipt(payload,altered)).toThrow(expect.objectContaining({code:"evaluation_scene_binding"}));
    }
    const substituted=structuredClone(receipt);substituted.scenes[0]!.sceneId="scene:BOULDER:8";
    expect(()=>evaluateDiscoveryReceipt(payload,substituted)).toThrow(expect.objectContaining({code:"evaluation_scene_binding"}));
    expect(()=>evaluateDiscoveryReceipt(payload,{...receipt,scoreThreshold:.5})).toThrow(expect.objectContaining({code:"evaluation_binding"}));
    expect(()=>evaluateDiscoveryReceipt(payload,{...receipt,baselineScoreThreshold:.1})).toThrow(expect.objectContaining({code:"evaluation_binding"}));
  });

  it("requires a full-scene baseline and refuses unchanged or regressed recall",()=>{
    const unchanged=fixture(undefined,{hits:18,baselineHits:18});
    expect(evaluateDiscoveryReceipt(unchanged.payload,unchanged.receipt).reasonCodes).toContain("F2_NOT_IMPROVED");
    const regression=fixture(undefined,{hits:18,baselineHits:19});
    expect(evaluateDiscoveryReceipt(regression.payload,regression.receipt).reasonCodes)
      .toEqual(expect.arrayContaining(["BOULDER_RECALL_REGRESSION","OVERALL_RECALL_REGRESSION","F2_NOT_IMPROVED"]));
    delete regression.receipt.scenes[0]!.baselinePredictions;
    expect(()=>evaluateDiscoveryReceipt(regression.payload,regression.receipt)).toThrow(expect.objectContaining({code:"baseline_missing"}));
  });

  it("does not trade a weak class for an improved aggregate score",()=>{
    const scenes=kinds.flatMap(kind=>Array.from({length:5},(_,area)=>scene(area,{kind})));
    const {payload,receipt}=fixture(scenes,{kinds:[...kinds],hits:20,baselineHits:10});
    for(const result of receipt.scenes.filter(r=>r.sceneId.includes("LOW_CLIFF")))result.predictions=result.predictions.slice(0,16);
    const result=evaluateDiscoveryReceipt(payload,receipt);
    expect(result.metrics.current.overall.f2).toBeGreaterThan(result.metrics.baseline.overall.f2);
    expect(result.metrics.current.byKind.LOW_CLIFF?.recall).toBe(.8);
    expect(result.reasonCodes).toContain("LOW_CLIFF_RECALL_BELOW_85_PERCENT");expect(result.gatePassed).toBe(false);
  });

  it("counts duplicate detections as false positives and enforces precision on reviewed background",()=>{
    const {payload,receipt}=fixture(undefined,{hits:20,baselineHits:16});
    for(const s of receipt.scenes)s.predictions.push({...s.predictions[0]!});
    expect(evaluateDiscoveryReceipt(payload,receipt).metrics.current.overall).toMatchObject({truePositives:100,falsePositives:5,falseNegatives:0});
    for(const s of receipt.scenes)for(let index=0;index<14;index++)s.predictions.push({kind:"BOULDER",box:[200,200,212,212],score:.9});
    const noisy=evaluateDiscoveryReceipt(payload,receipt);
    expect(noisy.reasonCodes).toContain("BOULDER_PRECISION_BELOW_60_PERCENT");expect(noisy.gatePassed).toBe(false);
  });

  it("leaves unreviewed background unknown and requires explicit negatives for partial held-out scenes",()=>{
    const partial=scene(0);partial.fullyReviewed=false;partial.reviewedRegions=[[200,200,220,220]];
    partial.annotations.push({...partial.annotations[0]!,objectId:discoveryUuid("explicit negative"),
      observationId:discoveryUuid("negative observation"),presence:false,box:[180,180,192,192]});
    const {payload,receipt}=fixture([annotated(partial)],{hits:20,baselineHits:10});
    receipt.scenes[0]!.predictions.push({kind:"BOULDER",box:[200,200,212,212],score:.9},
      {kind:"BOULDER",box:[180,180,192,192],score:.9},{kind:"BOULDER",box:[220,220,232,232],score:.9});
    const result=evaluateDiscoveryReceipt(payload,receipt);
    expect(result.metrics.current.overall).toMatchObject({truePositives:20,falsePositives:2});
    expect(result.reasonCodes).toContain("BOULDER_INSUFFICIENT_HELD_OUT_NEGATIVES");expect(result.gatePassed).toBe(false);
    const validation=fixture(Array.from({length:5},(_,area)=>scene(area,{partition:"VALIDATION"})),{partition:"VALIDATION"});
    expect(evaluateDiscoveryReceipt(validation.payload,validation.receipt).reasonCodes).toContain("TEST_PARTITION_REQUIRED");
  });

  it('evaluates held-out ordinary point feedback without a manually reviewed source workflow',()=>{
    const scenes=Array.from({length:5},(_,area)=>{
      const s=scene(area);s.fullyReviewed=false;
      s.annotations=s.annotations.map(a=>({...a,geometry:'POINT',origin:'PLACE_FEEDBACK',box:[a.box[0]+7.5,a.box[1]+7.5,a.box[0]+8.5,a.box[1]+8.5]}));
      for(let n=0;n<10;n++)s.annotations.push({objectId:discoveryUuid(`negative:${area}:${n}`),observationId:discoveryUuid(`negative-observation:${area}:${n}`),
        revision:1,kind:'BOULDER',presence:false,geometry:'POINT',origin:'PLACE_FEEDBACK',box:[4+n*20,200,5+n*20,201]});
      return annotated(s);
    });
    const {payload,receipt}=fixture(scenes);
    // Real detections have larger extents than a GPS/source point. Matching uses
    // point containment; the point's 1-pixel marker is not a guessed true box.
    for(const s of receipt.scenes)for(const p of [...s.predictions,...s.baselinePredictions!])p.box=[p.box[0]-4,p.box[1]-4,p.box[2]+4,p.box[3]+4];
    const good=evaluateDiscoveryReceipt(payload,receipt);
    expect(good.gatePassed).toBe(true);
    expect(good.metrics.current.byKind.BOULDER).toMatchObject({positiveObjects:100,negativeObjects:50,truePositives:90});
    for(const s of receipt.scenes)s.predictions.push({kind:'BOULDER',box:[2,198,7,203],score:.9});
    expect(evaluateDiscoveryReceipt(payload,receipt).metrics.current.overall.falsePositives).toBe(5);
    for(const s of receipt.scenes)s.predictions.push({kind:'BOULDER',box:[220,220,240,240],score:.9});
    expect(evaluateDiscoveryReceipt(payload,receipt).metrics.current.overall.falsePositives).toBe(5); // unreviewed remains unknown
    // An always-positive detector can exceed 60% precision in a sample with
    // twice as many accepts as busts. It must still fail the negative check.
    for(const s of receipt.scenes)for(let n=1;n<10;n++)s.predictions.push({kind:'BOULDER',box:[2+n*20,198,7+n*20,203],score:.9});
    expect(evaluateDiscoveryReceipt(payload,receipt).reasonCodes).toContain('BOULDER_NEGATIVE_SPECIFICITY_BELOW_80_PERCENT');
  });

  it("counts an explicitly rejected physical object once across rasters while retaining duplicate detections within a scene",()=>{
    const a=scene(0),negative={...a.annotations[0]!,objectId:discoveryUuid("rejected physical object"),
      observationId:discoveryUuid("rejected object observation"),presence:false,box:[180,180,192,192] as [number,number,number,number]};
    a.annotations.push(negative);
    const b={...annotated(a),sceneId:"another acquisition",raster:raster("another orthophoto acquisition")};
    const {payload,receipt}=fixture([annotated(a),b],{hits:20,baselineHits:20});
    for(const s of receipt.scenes)s.predictions.push({kind:"BOULDER",box:negative.box,score:.9});
    expect(evaluateDiscoveryReceipt(payload,receipt).metrics.current.overall.falsePositives).toBe(1);
    receipt.scenes[0]!.predictions.push({kind:"BOULDER",box:negative.box,score:.8});
    expect(evaluateDiscoveryReceipt(payload,receipt).metrics.current.overall.falsePositives).toBe(2);
  });

  it("associates anonymous false detections by raster bytes and global pixels without merging nearby separate objects",()=>{
    const a=scene(0,{count:0}),b={...a,sceneId:"overlapping window",window:{...a.window,column:128}};
    const {payload,receipt}=fixture([a,b],{hits:0,baselineHits:0});
    receipt.scenes[0]!.predictions=[{kind:"BOULDER",box:[180,180,192,192],score:.9}];
    receipt.scenes[1]!.predictions=[{kind:"BOULDER",box:[52,180,64,192],score:.9}];
    expect(evaluateDiscoveryReceipt(payload,receipt).metrics.current.overall.falsePositives).toBe(1);
    receipt.scenes[0]!.predictions.push({kind:"BOULDER",box:[180,180,192,192],score:.8},
      {kind:"BOULDER",box:[195,180,207,192],score:.8});
    expect(evaluateDiscoveryReceipt(payload,receipt).metrics.current.overall.falsePositives).toBe(3);
    const other=fixture([a,{...b,raster:raster("unregistered alignment to another raster")}],{hits:0,baselineHits:0});
    other.receipt.scenes[0]!.predictions=receipt.scenes[0]!.predictions.slice(0,1);
    other.receipt.scenes[1]!.predictions=receipt.scenes[1]!.predictions;
    expect(evaluateDiscoveryReceipt(other.payload,other.receipt).metrics.current.overall.falsePositives).toBe(2);
  });

  it("joins previously anonymous errors when later observations supply their explicit object identity",()=>{
    const empty=scene(0,{count:0});
    const negative={objectId:discoveryUuid("later recognized false object"),observationId:discoveryUuid("false-object observation"),
      revision:1,kind:"BOULDER" as const,presence:false,box:[180,180,192,192] as [number,number,number,number]};
    const other=annotated({...empty,sceneId:"known other raster",raster:raster("other raster"),annotations:[negative]});
    const identified=annotated({...empty,sceneId:"known original raster",annotations:[negative]});
    const {payload,receipt}=fixture([empty,other,identified],{hits:0,baselineHits:0});
    for(const s of receipt.scenes)s.predictions.push({kind:"BOULDER",box:negative.box,score:.9});
    expect(evaluateDiscoveryReceipt(payload,receipt).metrics.current.overall.falsePositives).toBe(1);
  });

  it("rejects per-class F2 regression even when recall and aggregate F2 improve",()=>{
    const scenes=kinds.flatMap(kind=>Array.from({length:5},(_,area)=>scene(area,{kind})));
    const {payload,receipt}=fixture(scenes,{kinds:[...kinds],hits:20,baselineHits:10});
    for(const result of receipt.scenes.filter(r=>r.sceneId.includes("BOULDER"))) {
      result.baselinePredictions=result.predictions.slice(0,19);
      for(let i=0;i<6;i++)result.predictions.push({kind:"BOULDER",box:[200,200,212,212],score:.9});
    }
    const result=evaluateDiscoveryReceipt(payload,receipt);
    expect(result.metrics.current.overall.f2).toBeGreaterThan(result.metrics.baseline.overall.f2);
    expect(result.metrics.current.byKind.BOULDER!.recall).toBeGreaterThan(result.metrics.baseline.byKind.BOULDER!.recall);
    expect(result.reasonCodes).toContain("BOULDER_F2_REGRESSION");expect(result.gatePassed).toBe(false);
  });

  it("does not infer a boulder's absence from a negative label for a different class",()=>{
    const partial=scene(0);partial.fullyReviewed=false;
    partial.annotations.push({...partial.annotations[0]!,objectId:discoveryUuid("not a low cliff"),
      observationId:discoveryUuid("negative low cliff observation"),presence:false,kind:"LOW_CLIFF",box:[180,180,192,192]});
    const {payload,receipt}=fixture([annotated(partial)],{hits:20,baselineHits:10});
    receipt.scenes[0]!.predictions.push({kind:"BOULDER",box:[180,180,192,192],score:.9});
    expect(evaluateDiscoveryReceipt(payload,receipt).metrics.current.overall.falsePositives).toBe(0);
  });
});
