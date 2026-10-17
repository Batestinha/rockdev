import {describe,it,expect} from 'vitest';
import {DiscoveryScanPayloadSchema,DiscoveryScanReceiptSchema,SCANNER_MODULAR_POLICY} from '@topomare/rockdev-contracts';
import {validateDiscoveryScanReceipt} from '../src/rockdev/discovery-scan-validation.js';
const sha='a'.repeat(64),qual='b'.repeat(64),mask='c'.repeat(64),algorithm='d'.repeat(64);
function fixture(){
  const bounds=[0,0,512,512],p={type:'Polygon',coordinates:[[[-9,38],[-8.9999,38],[-8.9999,38.0001],[-9,38.0001],[-9,38]]]};
  const payload=DiscoveryScanPayloadSchema.parse({detectors:{policy:SCANNER_MODULAR_POLICY,shadow:false,algorithmSha256:algorithm,qualification:{ISOLATED_RELIEF:qual,ROCKFALL_RECEIVING:qual}},models:{},
    configuration:{engine:'POINT_CLOUD_V1',pointPolicy:SCANNER_MODULAR_POLICY},terrain:{source:{sourceId:'fixture',sourceVersion:'1',nativeCrs:'EPSG:3763',format:'LAS_LAZ',resolutionMetres:.5,
      pointCloud:{pointCount:100,pointFormat:8,lasVersion:'1.4',compressed:true},analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.laz',sha256:sha,byteSize:100,metricBounds:bounds}]},
      sourceManifestSha256:sha,cell:{bounds,haloMetres:256},scanPolicyMask:{version:'mandatory-exclusion-v2',waterSnapshotId:'water',sha256:mask,geologySnapshotIds:[],settlementSnapshotId:null,
        components:['URBAN','GEOLOGY','WATER'].map(kind=>({kind,sourceIds:[],coreSquareMetres:0})),coreSquareMetres:512**2,excludedCoreSquareMetres:0,fullyExcluded:false,diagnostics:[]}}});
  const evidence={schemaVersion:1,contract:'rockdev.scanner-detection-evidence.v1',policy:SCANNER_MODULAR_POLICY,scope:'FEATURE',detectors:['ISOLATED_RELIEF'],pathways:['DIRECT'],observation:'OBSERVED_GEOMETRY',
    evaluation:{heightFit:1,faceWidthMetres:null,faceContinuity:null,landing:'UNRESOLVED',featureConcentration:1,geometryConfidence:.6,access:'UNKNOWN'},sourceSupport:{eligiblePoints:40,facePoints:0,vegetationFraction:0,extent:'PARTIAL',height:'LOWER_BOUND'},qualification:{ISOLATED_RELIEF:qual}};
  const candidate={stableKey:'cap',kind:'CLIMBING_FEATURE',location:{type:'Point',coordinates:[-9,38]},footprint:p,base:null,sourceFace:null,metrics:{heightMetres:15,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:15,areaSquareMetres:16},score:.7,detectionEvidence:evidence,pointEvidence:{surfacePoints:40,facePoints:0},reasonCodes:[],reviewFlags:[]};
  const artifact={key:'discovery/measurement',sha256:sha,byteSize:100,mediaType:'application/json'};
  const receipt=DiscoveryScanReceiptSchema.parse({schemaVersion:1,contract:'topomare.rockdev.discovery-scan-receipt.v1',status:'COMPLETED',imageDigest:`sha256:${sha}`,resources:{cpuThreads:1,wallSeconds:2,peakRssMiB:100},artifacts:[artifact],
    pointMeasurement:{artifact,evidence:{contract:'topomare.rockdev.point-cloud-measurement.v1',sourceId:'fixture',sourceSha256:sha,crs:'EPSG:3763',coreBounds:bounds,maskSha256:mask,totalCorePoints:100,eligibleCorePoints:100,excludedCorePoints:0,sourceSha256s:[sha],meanPointSpacingMetres:.5,windowsCompleted:64,windowsTotal:64}},
    omittedPointExcerpts:[{stableKey:'cap',reason:'INSUFFICIENT_POINTS'}],runs:[{schemaVersion:1,contract:'topomare.rockdev.discovery-native-run.v1',engine:'POINT_CLOUD_V1',modality:'LIDAR',sourceEvidence:{sourceId:'fixture',sourceSha256:sha,crs:'EPSG:3763',resolutionMetres:.5,format:'LAS_LAZ',coreBounds:bounds,metricBounds:bounds},candidates:[candidate],
      statistics:{maximumWindowSeconds:1,policyMaskSha256:mask,pointPolicy:SCANNER_MODULAR_POLICY,complete:true,windowsCompleted:64,windowsTotal:64,eligibleCorePoints:100,totalCorePoints:100,excludedCorePoints:0,algorithmSha256:algorithm,shadow:false,apronPolicy:'connected-receiving-terrain-v1'}}]});
  return {payload,receipt};
}
describe('modular native receipt boundary',()=>{
  it('retains cap-only and tall observed geometry with unknown faces and landings',()=>{const {payload,receipt}=fixture();expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();});
  it('holds the combined active set to its resource budget while retaining over-budget shadow evidence',()=>{
    const {payload,receipt}=fixture();receipt.runs[0]!.statistics.maximumWindowSeconds=91;
    expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow(expect.objectContaining({code:'detector_resource_budget'}));
    payload.detectors!.shadow=true;receipt.runs[0]!.statistics.shadow=true;expect(()=>validateDiscoveryScanReceipt(payload,receipt)).not.toThrow();
  });
  it('rejects another implementation, qualification, source, missing excerpt accounting and scope substitution',()=>{
    for(const mutate of [(r:ReturnType<typeof fixture>['receipt'])=>{r.runs[0]!.statistics.algorithmSha256=sha;},
      (r:ReturnType<typeof fixture>['receipt'])=>{r.runs[0]!.candidates[0]!.detectionEvidence!.qualification.ISOLATED_RELIEF=sha;},
      (r:ReturnType<typeof fixture>['receipt'])=>{r.pointMeasurement!.evidence.maskSha256=sha;},
      (r:ReturnType<typeof fixture>['receipt'])=>{r.omittedPointExcerpts=[];},
      (r:ReturnType<typeof fixture>['receipt'])=>{r.runs[0]!.candidates[0]!.kind='SCOUTING_AREA';}]){
      const {payload,receipt}=fixture();mutate(receipt);expect(()=>validateDiscoveryScanReceipt(payload,receipt)).toThrow();
    }
  });
});
