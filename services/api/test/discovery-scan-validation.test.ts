import {describe,expect,it} from "vitest";
import {DiscoveryScanPayloadSchema,DiscoveryScanReceiptSchema,DiscoverySceneRegistrationSchema} from "@topomare/rockdev-contracts";
import {discoveryDigest} from "../src/rockdev/discovery-support.js";
import {validateDiscoveryScanReceipt} from "../src/rockdev/discovery-scan-validation.js";

function fixture() {
  const source=(id:string,resolutionMetres:number)=>({sourceId:id,sourceVersion:"fixture-v1",nativeCrs:"EPSG:3763",resolutionMetres,
    analysisAllowed:true,license:"Fixture",attribution:"Fixture",assets:[{fileName:`${id}.tif`,sha256:discoveryDigest(id),byteSize:100,metricBounds:[-256,-256,768,768]}]});
  const preparation=(id:string,resolution:number)=>{const s=source(id,resolution);return {source:s,sourceManifestSha256:discoveryDigest(s),cell:{bounds:[0,0,512,512],haloMetres:256}};};
  const payload=DiscoveryScanPayloadSchema.parse({terrain:preparation("terrain",.5),
    configuration:{visualWindowPixels:256,visualWindowOverlapPixels:128,objectExtentPolicy:"individual-object-extent-v1",bootstrapPolicy:"aerial-rock-v1"},models:{}});
  const run=(visual:boolean)=>{const p=visual?payload.imagery!:payload.terrain!;return {schemaVersion:1,contract:"topomare.rockdev.discovery-native-run.v1",
    modality:visual?"VISUAL":"LIDAR",engine:visual?"OWL_VIT":"GEOMETRY",sourceEvidence:{sourceId:p.source.sourceId,sourceSha256:p.sourceManifestSha256,
      crs:p.source.nativeCrs,resolutionMetres:p.source.resolutionMetres,metricBounds:[-256,-256,768,768],coreBounds:p.cell.bounds},candidates:[],
    statistics:visual?{windowPixels:256,overlapPixels:128,objectExtentPolicy:"individual-object-extent-v1",scoreThreshold:.03,complete:true,windowsCompleted:25,windowsTotal:25,
      modelVersion:"owlvit-cbc355fb364588351c5d51c7f74465e8e7ec6f72-aerial-rock-v1"}:{}};};
  const receipt=DiscoveryScanReceiptSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-scan-receipt.v1",status:"COMPLETED",
    runs:[run(false)],artifacts:[],imageDigest:`sha256:${discoveryDigest("worker")}`,resources:{wallSeconds:2,peakRssMiB:100,cpuThreads:1}});
  return {payload,receipt};
}
function learnedFixture() {
  const {payload,receipt}=fixture(),sha=discoveryDigest("learned model"),snapshotSha=discoveryDigest("training snapshot");
  payload.models={lidar:{key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:100,mediaType:"application/octet-stream",
    architecture:"TERRAIN_FCN_V1",modelVersion:"learned-v1",snapshotSha256:snapshotSha,candidateKinds:["BOULDER"]}};
  const learned=structuredClone(receipt.runs[0]!);learned.engine="TERRAIN_FCN";
  Object.assign(learned.statistics,{windowPixels:256,overlapPixels:32,objectExtentPolicy:"NOT_APPLICABLE",complete:true,windowsCompleted:1,windowsTotal:1,
    modelSha256:sha,snapshotSha256:snapshotSha,modelVersion:"learned-v1",scoreThreshold:.35});
  receipt.runs.push(learned);return {payload,receipt};
}
describe("issued discovery scan evidence",()=>{
  it('rejects source, resolution, count and artifact substitution in scalar measurements',()=>{
    const {payload,receipt}=fixture(),p=payload.terrain!,rasterSha=discoveryDigest('prepared terrain'),measurementSha=discoveryDigest('native measurements');
    const raster={key:`discovery/artifacts/sha256/${rasterSha.slice(0,2)}/${rasterSha}`,sha256:rasterSha,byteSize:100,mediaType:'image/tiff'};
    const artifact={key:`discovery/artifacts/sha256/${measurementSha.slice(0,2)}/${measurementSha}`,sha256:measurementSha,byteSize:500,mediaType:'application/json'};
    const measured=DiscoveryScanReceiptSchema.parse({...receipt,artifacts:[raster,artifact],measurements:[{artifact,evidence:{schemaVersion:1,
      contract:'topomare.rockdev.discovery-scan-measurement.v1',sourceId:p.source.sourceId,sourceSha256:p.sourceManifestSha256,rasterSha256:rasterSha,
      crs:p.source.nativeCrs,resolutionMetres:.5,coreBounds:p.cell.bounds,validCorePixels:500000,totalCorePixels:1024**2}}]});
    expect(()=>validateDiscoveryScanReceipt(payload,measured)).not.toThrow();
    for(const patch of [{sourceSha256:discoveryDigest('another source')},{resolutionMetres:1},{totalCorePixels:512**2},{rasterSha256:discoveryDigest('another raster')}]){
      const changed=structuredClone(measured);Object.assign(changed.measurements![0]!.evidence,patch);
      expect(()=>validateDiscoveryScanReceipt(payload,changed)).toThrow(expect.objectContaining({code:'scan_measurement_binding'}));
    }
  });
  it("binds terminal empty-data evidence to every requested modality and source asset",()=>{
    const {payload,receipt}=fixture(),p=payload.terrain!;
    const artifact={key:`discovery/artifacts/sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:250,mediaType:'application/json'};
    const evidence={schemaVersion:1,contract:'topomare.rockdev.discovery-empty-cell.v1',modality:'LIDAR',sourceId:p.source.sourceId,
      sourceSha256:p.sourceManifestSha256,crs:p.source.nativeCrs,resolutionMetres:p.source.resolutionMetres,coreBounds:p.cell.bounds,
      sourceSha256s:p.source.assets.map(a=>a.sha256),validCorePixels:0};
    const empty=DiscoveryScanReceiptSchema.parse({...receipt,status:'NO_DATA',runs:[],artifacts:[artifact],noData:[{artifact,evidence}]});
    expect(()=>validateDiscoveryScanReceipt(payload,empty)).not.toThrow();
    const single={...payload};delete single.imagery;
    expect(()=>validateDiscoveryScanReceipt(single,empty)).not.toThrow();
    const wrong=structuredClone(empty);wrong.noData![0]!.evidence.coreBounds[0]+=512;
    expect(()=>validateDiscoveryScanReceipt(single,wrong)).toThrow(expect.objectContaining({code:'scan_empty_source_binding'}));
    const missing=structuredClone(empty);missing.noData![0]!.evidence.sourceSha256s=['b'.repeat(64)];
    expect(()=>validateDiscoveryScanReceipt(single,missing)).toThrow(expect.objectContaining({code:'scan_empty_artifact_binding'}));
  });
  it.each(["discovery-v5.6","discovery-v5.7"])("binds the boulder height range for geometry runs under %s while preserving old receipts",policyVersion=>{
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
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow(expect.objectContaining({code:"scan_attached_boulder_policy_binding"}));
    receipt.runs[0]!.statistics.maximumLowCliffHeightMetres=10;
    delete receipt.runs[0]!.statistics.maximumBoulderHeightMetres;
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow(expect.objectContaining({code:"scan_height_policy_binding"}));

    // An immutable v5.6 receipt predates connected-base geometry and remains valid.
    Object.assign(payload.configuration,{policyVersion:"discovery-v5.6",minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:5});
    for(const run of receipt.runs)Object.assign(run.statistics,{minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:5});
    delete receipt.runs[0]!.statistics.apronPolicy;
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
  });
  it("requires the requested engine before completing a LiDAR scan",()=>{
    const {payload,receipt}=fixture();expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
    expect(()=>validateDiscoveryScanReceipt(payload,{...receipt,runs:[]})).toThrow(expect.objectContaining({code:"scan_engine_coverage"}));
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
  it("binds learned terrain windows, thresholds and completed coverage",()=>{
    for(const [field,value] of Object.entries({windowPixels:192,overlapPixels:64,scoreThreshold:.04,objectExtentPolicy:"whole-image",complete:false,windowsCompleted:24})) {
      const {payload,receipt}=learnedFixture();receipt.runs[1]!.statistics[field]=value;
      expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow(expect.objectContaining({code:"scan_configuration_binding"}));
    }
  });
  it("accepts only the issued learned model and its frozen snapshot",()=>{
    const {payload,receipt}=fixture(),sha=discoveryDigest("learned model"),snapshotSha=discoveryDigest("training snapshot");
    payload.models!.lidar={key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:100,mediaType:"application/octet-stream",
      architecture:"TERRAIN_FCN_V1",modelVersion:"learned-v1",snapshotSha256:snapshotSha,candidateKinds:["BOULDER"]};
    const visual=structuredClone(receipt.runs[0]!);receipt.runs.push(visual);visual.engine="TERRAIN_FCN";Object.assign(visual.statistics,{windowPixels:256,overlapPixels:32,objectExtentPolicy:"NOT_APPLICABLE",complete:true,windowsCompleted:1,windowsTotal:1,...{modelSha256:sha,snapshotSha256:snapshotSha,modelVersion:"learned-v1",scoreThreshold:.35}});
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
    visual.statistics.snapshotSha256=discoveryDigest("different annotations");
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow(expect.objectContaining({code:"scan_model_binding"}));
  });
  it("rejects image-only, mixed and visual-model work while preserving historical decoding",()=>{
    const {payload,receipt}=fixture();
    const mixed=DiscoveryScanPayloadSchema.parse({...payload,imagery:payload.terrain});
    const imageOnly=DiscoveryScanPayloadSchema.parse({imagery:payload.terrain,configuration:{}});
    for(const retired of [mixed,imageOnly,{...payload,models:{visual:{}}}])
      expect(()=>validateDiscoveryScanReceipt(retired as typeof payload,receipt)).toThrow(expect.objectContaining({code:"scanner_retired"}));
    const visual=DiscoveryScanReceiptSchema.parse({...receipt,runs:[{...receipt.runs[0],modality:"VISUAL",engine:"OWL_VIT"}]});
    expect(()=>validateDiscoveryScanReceipt(payload,visual)).toThrow(expect.objectContaining({code:"scanner_retired"}));
    expect(visual.runs[0]?.engine).toBe("OWL_VIT");
  });
  it("binds retained scene pixels to the matching run, native resolution and declared raster",()=>{
    const make=()=>{
      const {payload,receipt}=fixture(),source=payload.terrain!;
      const sha=discoveryDigest("retained analysis TIFF"),raster={key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,
        sha256:sha,byteSize:100,mediaType:"image/tiff"};
      const scene=DiscoverySceneRegistrationSchema.parse({scene:{sceneId:"source-window",areaId:"assigned",spatialGroup:"assigned",partition:"TRAIN",
        modality:"LIDAR",sourceId:source.source.sourceId,sourceSha256:source.sourceManifestSha256,annotationSha256:discoveryDigest("empty"),
        raster,window:{column:512,row:512,width:256,height:256},annotations:[],reviewedRegions:[],fullyReviewed:false},
        nativeCrs:"EPSG:3763",transform:[.5,0,-256,0,-.5,768],
        bounds:{type:"Polygon",coordinates:[[[-9,38],[-8.9,38],[-8.9,38.1],[-9,38.1],[-9,38]]]}});
      receipt.scenes=[scene];receipt.artifacts=[raster];return {payload,receipt};
    };
    const valid=make();expect(()=>validateDiscoveryScanReceipt(valid.payload,valid.receipt)).not.toThrow();
    const cropped=make(),scene=cropped.receipt.scenes![0]!;
    scene.transform[2]+=scene.scene.window.column*.5;scene.transform[5]-=scene.scene.window.row*.5;
    scene.scene.window.column=0;scene.scene.window.row=0;
    expect(()=>validateDiscoveryScanReceipt(cropped.payload,cropped.receipt)).not.toThrow();
    for(const mutation of [
      (r:ReturnType<typeof make>["receipt"])=>{r.scenes![0]!.transform[0]=0;},
      (r:ReturnType<typeof make>["receipt"])=>{r.scenes![0]!.transform[0]=.25;},
      (r:ReturnType<typeof make>["receipt"])=>{r.scenes![0]!.transform[2]+=.25;},
      (r:ReturnType<typeof make>["receipt"])=>{r.scenes![0]!.transform[1]=.01;},
      (r:ReturnType<typeof make>["receipt"])=>{r.scenes![0]!.scene.window.column=4096;},
      (r:ReturnType<typeof make>["receipt"])=>{r.artifacts=[];},
    ]){const {payload,receipt}=make();mutation(receipt);expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow();}
    const unmatched=make();unmatched.receipt.status="CHECKPOINT";unmatched.receipt.runs=[];
    expect(()=>validateDiscoveryScanReceipt(unmatched.payload,unmatched.receipt)).toThrow(expect.objectContaining({code:"scan_scene_binding"}));
  });
});
