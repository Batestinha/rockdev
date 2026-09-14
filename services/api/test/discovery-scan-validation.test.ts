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
