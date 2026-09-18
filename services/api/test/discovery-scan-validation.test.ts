import {describe,expect,it} from "vitest";
import {DiscoveryScanPayloadSchema,DiscoveryScanReceiptSchema,DiscoverySceneRegistrationSchema} from "@topomare/rockdev-contracts";
import {discoveryDigest} from "../src/rockdev/discovery-support.js";
import {validateDiscoveryScanReceipt} from "../src/rockdev/discovery-scan-validation.js";

function fixture() {
  const source=(id:string,resolutionMetres:number)=>({sourceId:id,sourceVersion:"fixture-v1",nativeCrs:"EPSG:3763",resolutionMetres,
    analysisAllowed:true,license:"Fixture",attribution:"Fixture",assets:[{fileName:`${id}.tif`,sha256:discoveryDigest(id),byteSize:100,metricBounds:[-256,-256,768,768]}]});
  const preparation=(id:string,resolution:number)=>{const s=source(id,resolution);return {source:s,sourceManifestSha256:discoveryDigest(s),cell:{bounds:[0,0,512,512],haloMetres:256}};};
  const payload=DiscoveryScanPayloadSchema.parse({terrain:preparation("terrain",.5),imagery:preparation("imagery",.25),
    configuration:{visualWindowPixels:256,visualWindowOverlapPixels:128,objectExtentPolicy:"individual-object-extent-v1",bootstrapPolicy:"aerial-rock-v1"},models:{}});
  const run=(visual:boolean)=>{const p=visual?payload.imagery!:payload.terrain!;return {schemaVersion:1,contract:"topomare.rockdev.discovery-native-run.v1",
    modality:visual?"VISUAL":"LIDAR",engine:visual?"OWL_VIT":"GEOMETRY",sourceEvidence:{sourceId:p.source.sourceId,sourceSha256:p.sourceManifestSha256,
      crs:p.source.nativeCrs,resolutionMetres:p.source.resolutionMetres,metricBounds:[-256,-256,768,768],coreBounds:p.cell.bounds},candidates:[],
    statistics:visual?{windowPixels:256,overlapPixels:128,objectExtentPolicy:"individual-object-extent-v1",scoreThreshold:.03,complete:true,windowsCompleted:25,windowsTotal:25,
      modelVersion:"owlvit-cbc355fb364588351c5d51c7f74465e8e7ec6f72-aerial-rock-v1"}:{}};};
  const receipt=DiscoveryScanReceiptSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-scan-receipt.v1",status:"COMPLETED",
    runs:[run(false),run(true)],artifacts:[],imageDigest:`sha256:${discoveryDigest("worker")}`,resources:{wallSeconds:2,peakRssMiB:100,cpuThreads:1}});
  return {payload,receipt};
}
describe("issued discovery scan evidence",()=>{
  it("binds terminal empty-data evidence to every requested modality and source asset",()=>{
    const {payload,receipt}=fixture(),p=payload.terrain!;
    const artifact={key:`discovery/artifacts/sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:250,mediaType:'application/json'};
    const evidence={schemaVersion:1,contract:'topomare.rockdev.discovery-empty-cell.v1',modality:'LIDAR',sourceId:p.source.sourceId,
      sourceSha256:p.sourceManifestSha256,crs:p.source.nativeCrs,resolutionMetres:p.source.resolutionMetres,coreBounds:p.cell.bounds,
      sourceSha256s:p.source.assets.map(a=>a.sha256),validCorePixels:0};
    const empty=DiscoveryScanReceiptSchema.parse({...receipt,status:'NO_DATA',runs:[],artifacts:[artifact],noData:[{artifact,evidence}]});
    expect(()=>validateDiscoveryScanReceipt(payload,empty)).toThrow(expect.objectContaining({code:'scan_engine_coverage'}));
    const single={...payload};delete single.imagery;
    expect(()=>validateDiscoveryScanReceipt(single,empty)).not.toThrow();
    const wrong=structuredClone(empty);wrong.noData![0]!.evidence.coreBounds[0]+=512;
    expect(()=>validateDiscoveryScanReceipt(single,wrong)).toThrow(expect.objectContaining({code:'scan_empty_source_binding'}));
    const missing=structuredClone(empty);missing.noData![0]!.evidence.sourceSha256s=['b'.repeat(64)];
    expect(()=>validateDiscoveryScanReceipt(single,missing)).toThrow(expect.objectContaining({code:'scan_empty_artifact_binding'}));
  });
  it.each(["discovery-v5.6","discovery-v5.7"])("binds the boulder height range for geometry and visual runs under %s while preserving old receipts",policyVersion=>{
    const {payload,receipt}=fixture();
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
    Object.assign(payload.configuration,{policyVersion,minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:5});
    receipt.runs[0]!.statistics.apronPolicy="connected-gentle-base-v1";
    for(const run of receipt.runs)Object.assign(run.statistics,{minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:5});
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
    for(let index=0;index<receipt.runs.length;index++)for(const field of ["minimumBoulderHeightMetres","maximumBoulderHeightMetres"] as const) {
      for(const value of [undefined,0,9,"5"]) {
        const changed=structuredClone(receipt);
        if(value===undefined)delete changed.runs[index]!.statistics[field];else changed.runs[index]!.statistics[field]=value;
        expect(()=>validateDiscoveryScanReceipt(payload,changed)).toThrow(expect.objectContaining({code:"scan_height_policy_binding"}));
      }
    }
  });
  it("requires current direct-height and rockfall-source attestations only from current geometry",()=>{
    const {payload,receipt}=fixture();
    Object.assign(payload.configuration,{policyVersion:"discovery-v5.8",minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:10,
      minimumLowCliffHeightMetres:2,maximumLowCliffHeightMetres:10,minimumRockfallSourceHeightExclusiveMetres:20});
    for(const run of receipt.runs)Object.assign(run.statistics,{minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:10});
    Object.assign(receipt.runs[0]!.statistics,{minimumLowCliffHeightMetres:2,maximumLowCliffHeightMetres:10,
      apronMinimumSourceHeightExclusiveMetres:20});
    for(const apronPolicy of [undefined,"circular-rough-apron",false]) {
      if(apronPolicy===undefined)delete receipt.runs[0]!.statistics.apronPolicy;
      else receipt.runs[0]!.statistics.apronPolicy=apronPolicy;
      expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow(expect.objectContaining({code:"scan_apron_policy_binding"}));
    }
    receipt.runs[0]!.statistics.apronPolicy="connected-gentle-base-v1";
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
    receipt.runs[0]!.statistics.apronMinimumSourceHeightExclusiveMetres=10;
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow(expect.objectContaining({code:"scan_apron_policy_binding"}));
    receipt.runs[0]!.statistics.apronMinimumSourceHeightExclusiveMetres=20;
    receipt.runs[0]!.statistics.maximumLowCliffHeightMetres=5;
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow(expect.objectContaining({code:"scan_short_cliff_policy_binding"}));
    receipt.runs[0]!.statistics.maximumLowCliffHeightMetres=10;
    delete receipt.runs[0]!.statistics.maximumBoulderHeightMetres;
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow(expect.objectContaining({code:"scan_height_policy_binding"}));

    // An immutable v5.6 receipt predates connected-base geometry and remains valid.
    Object.assign(payload.configuration,{policyVersion:"discovery-v5.6",minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:5});
    for(const run of receipt.runs)Object.assign(run.statistics,{minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:5});
    delete receipt.runs[0]!.statistics.apronPolicy;
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
  });
  it("requires both independent engines before completing a combined scan",()=>{
    const {payload,receipt}=fixture();expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
    expect(()=>validateDiscoveryScanReceipt(payload,{...receipt,runs:receipt.runs.slice(0,1)})).toThrow(expect.objectContaining({code:"scan_engine_coverage"}));
    expect(()=>validateDiscoveryScanReceipt(payload,{...receipt,runs:[...receipt.runs,receipt.runs[0]!]})).toThrow(expect.objectContaining({code:"scan_engine_binding"}));
    expect(()=>validateDiscoveryScanReceipt(payload,{...receipt,status:"CHECKPOINT",runs:receipt.runs.slice(0,1)})).not.toThrow();
  });
  it("rejects changed source bytes, resolution, core and analysis extent",()=>{
    for(const mutation of [
      (r:ReturnType<typeof fixture>["receipt"])=>{r.runs[0]!.sourceEvidence.sourceSha256=discoveryDigest("substituted source");},
      (r:ReturnType<typeof fixture>["receipt"])=>{r.runs[0]!.sourceEvidence.resolutionMetres=2;},
      (r:ReturnType<typeof fixture>["receipt"])=>{r.runs[0]!.sourceEvidence.coreBounds![0]=1;},
      (r:ReturnType<typeof fixture>["receipt"])=>{r.runs[0]!.sourceEvidence.metricBounds[0]=-1000;},
    ]){const {payload,receipt}=fixture();mutation(receipt);expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow();}
  });
  it("binds visual windows, overlap, thresholds, object extent policy and completed coverage",()=>{
    for(const [field,value] of Object.entries({windowPixels:192,overlapPixels:32,scoreThreshold:.35,objectExtentPolicy:"unknown",complete:false,windowsCompleted:24,modelVersion:"unreviewed"})) {
      const {payload,receipt}=fixture();receipt.runs[1]!.statistics[field]=value;
      expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow();
    }
  });
  it("accepts only the issued learned model and its frozen snapshot",()=>{
    const {payload,receipt}=fixture(),sha=discoveryDigest("learned model"),snapshotSha=discoveryDigest("training snapshot");
    payload.models!.visual={key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:100,mediaType:"application/octet-stream",
      architecture:"MOBILENET_FRCNN_V1",modelVersion:"learned-v1",snapshotSha256:snapshotSha,candidateKinds:["BOULDER"]};
    const visual=receipt.runs[1]!;visual.engine="VISUAL_DETECTOR";Object.assign(visual.statistics,{modelSha256:sha,snapshotSha256:snapshotSha,modelVersion:"learned-v1",scoreThreshold:.35});
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
    visual.statistics.snapshotSha256=discoveryDigest("different annotations");
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow(expect.objectContaining({code:"scan_model_binding"}));
  });
  it("requires the issued height range from both trained model engines",()=>{
    const {payload,receipt}=fixture();
    Object.assign(payload.configuration,{policyVersion:"discovery-v5.7",minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:5});
    receipt.runs[0]!.statistics.apronPolicy="connected-gentle-base-v1";
    const trained=(modality:"lidar"|"visual")=>{
      const sha=discoveryDigest(modality),snapshot=discoveryDigest(`${modality}-snapshot`);
      return {key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:100,mediaType:"application/octet-stream",
        architecture:modality==="lidar"?"TERRAIN_FCN_V1" as const:"MOBILENET_FRCNN_V1" as const,modelVersion:"trained-v1",snapshotSha256:snapshot,candidateKinds:["BOULDER" as const]};
    };
    payload.models={lidar:trained("lidar"),visual:trained("visual")};
    const terrain=structuredClone(receipt.runs[0]!);terrain.engine="TERRAIN_FCN";
    const visual=receipt.runs[1]!;visual.engine="VISUAL_DETECTOR";
    for(const [run,model] of [[terrain,payload.models.lidar!],[visual,payload.models.visual!]] as const)
      Object.assign(run.statistics,{modelSha256:model.sha256,snapshotSha256:model.snapshotSha256,modelVersion:model.modelVersion,
        windowPixels:256,overlapPixels:run.engine==="TERRAIN_FCN"?32:128,objectExtentPolicy:run.engine==="TERRAIN_FCN"?"NOT_APPLICABLE":"individual-object-extent-v1",
        scoreThreshold:.35,complete:true,windowsCompleted:1,windowsTotal:1});
    receipt.runs.push(terrain);
    for(const run of receipt.runs)Object.assign(run.statistics,{minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:5});
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
    for(const engine of ["TERRAIN_FCN","VISUAL_DETECTOR"]) {
      const changed=structuredClone(receipt);changed.runs.find(run=>run.engine===engine)!.statistics.maximumBoulderHeightMetres=6;
      expect(()=>validateDiscoveryScanReceipt(payload,changed)).toThrow(expect.objectContaining({code:"scan_height_policy_binding"}));
    }
  });
  it("binds retained scene pixels to the matching run, native resolution and declared raster",()=>{
    const make=()=>{
      const {payload,receipt}=fixture(),source=payload.imagery!;
      const sha=discoveryDigest("retained analysis TIFF"),raster={key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,
        sha256:sha,byteSize:100,mediaType:"image/tiff"};
      const scene=DiscoverySceneRegistrationSchema.parse({scene:{sceneId:"source-window",areaId:"assigned",spatialGroup:"assigned",partition:"TRAIN",
        modality:"VISUAL",sourceId:source.source.sourceId,sourceSha256:source.sourceManifestSha256,annotationSha256:discoveryDigest("empty"),
        raster,window:{column:1024,row:1024,width:256,height:256},annotations:[],reviewedRegions:[],fullyReviewed:false},
        nativeCrs:"EPSG:3763",transform:[.25,0,-256,0,-.25,768],
        bounds:{type:"Polygon",coordinates:[[[-9,38],[-8.9,38],[-8.9,38.1],[-9,38.1],[-9,38]]]}});
      receipt.scenes=[scene];receipt.artifacts=[raster];return {payload,receipt};
    };
    const valid=make();expect(()=>validateDiscoveryScanReceipt(valid.payload,valid.receipt)).not.toThrow();
    for(const mutation of [
      (r:ReturnType<typeof make>["receipt"])=>{r.scenes![0]!.transform[0]=0;},
      (r:ReturnType<typeof make>["receipt"])=>{r.scenes![0]!.transform[0]=.5;},
      (r:ReturnType<typeof make>["receipt"])=>{r.scenes![0]!.transform[2]+=.25;},
      (r:ReturnType<typeof make>["receipt"])=>{r.scenes![0]!.transform[1]=.01;},
      (r:ReturnType<typeof make>["receipt"])=>{r.scenes![0]!.scene.window.column=4096;},
      (r:ReturnType<typeof make>["receipt"])=>{r.artifacts=[];},
    ]){const {payload,receipt}=make();mutation(receipt);expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow();}
    const unmatched=make();unmatched.receipt.status="CHECKPOINT";unmatched.receipt.runs=unmatched.receipt.runs.slice(0,1);
    expect(()=>validateDiscoveryScanReceipt(unmatched.payload,unmatched.receipt)).toThrow(expect.objectContaining({code:"scan_scene_binding"}));
  });
});
