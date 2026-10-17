import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {ScannerBenchmarkManifestV1Schema,DiscoveryScanPayloadSchema,DiscoveryScanReceiptSchema,SCANNER_MODULAR_POLICY} from '@topomare/rockdev-contracts';
import {ScannerDetectorService,activeDetectorSelection,assertDetectorQualifications} from '../src/rockdev/scanner-detector-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {scannerFixture} from './scanner-test-fixture.js';
const actor=randomUUID(),algorithm='a'.repeat(64),hash='b'.repeat(64),maskHash='c'.repeat(64);
const polygon=(x:number,y:number,w=.00004)=>({type:'Polygon' as const,coordinates:[[[x,y],[x+w,y],[x+w,y+w],[x,y+w],[x,y]]]});
async function survey(c:Parameters<Parameters<typeof scannerFixture>[0]>[0],db:Parameters<Parameters<typeof scannerFixture>[0]>[1],badTest=false){
  const service=new ScannerDetectorService(db),id=randomUUID();
  const cases=Array.from({length:6},(_,i)=>({id:`case-${i}`,spatialGroup:`group-${i}`,partition:i<3?'VALIDATION' as const:'TEST' as const,
    coverage:polygon(-9.2+i*.04,38.5,.003),fullyReviewedCoverage:true,reviewedDetectors:['ISOLATED_RELIEF' as const],
    observations:Array.from({length:(badTest?(i<3?100:1):20)+10},(_,j)=>({id:randomUUID(),detectors:['ISOLATED_RELIEF' as const],scope:'FEATURE' as const,
      presence:j<(badTest?(i<3?100:1):20),geometry:polygon(-9.2+i*.04+(j%10)*.0002,38.5+Math.floor(j/10)*.0002),location:null,
      provenance:{origin:'FIELD' as const,scannerDerived:false,sourceReference:'Synthetic independent field-survey fixture',positionalAccuracyMetres:.1}}))}));
  const cores=new Map<string,number[]>();
  for(const item of cases){
    const first=item.coverage.coordinates[0]![0]!;
    const anchor=(await c.query(`SELECT floor(ST_X(p)/512)*512 x,floor(ST_Y(p)/512)*512 y FROM
      (SELECT ST_Transform(ST_SetSRID(ST_Point($1,$2),4326),3763) p) q`,[first[0],first[1]])).rows[0];
    const x=Number(anchor.x),y=Number(anchor.y);cores.set(item.id,[x,y,x+512,y+512]);
    item.coverage=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1::float8+20,$2::float8+20,$1::float8+490,$2::float8+490,3763),4326))::jsonb g',[x,y])).rows[0].g;
    for(const [j,o] of item.observations.entries())o.geometry=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$1::float8+4,$2::float8+4,3763),4326))::jsonb g',[x+30+(j%10)*30,y+30+Math.floor(j/10)*30])).rows[0].g;
  }
  const manifest=ScannerBenchmarkManifestV1Schema.parse({schemaVersion:1,contract:'rockdev.scanner-benchmark.v1',id,name:'Synthetic independent surveys',cases});
  await service.benchmark(actor,manifest);const jobIds:string[]=[];
  for(const item of cases){
    const core=cores.get(item.id)!;
    const sourceId=randomUUID(),source={format:'LAS_LAZ',pointCloud:{pointCount:1000,pointFormat:8,lasVersion:'1.4',compressed:true},sourceId,sourceVersion:'1',nativeCrs:'EPSG:3763',resolutionMetres:.5,
      license:'Synthetic',attribution:'Synthetic',analysisAllowed:true,assets:[{fileName:'fixture.laz',sha256:hash,byteSize:100,metricBounds:core}]};
    const scan=DiscoveryScanPayloadSchema.parse({terrain:{source,cell:{bounds:core,haloMetres:256},sourceManifestSha256:hash,
      scanPolicyMask:{version:'mandatory-exclusion-v2',waterSnapshotId:'synthetic-water',sha256:maskHash,geologySnapshotIds:[],settlementSnapshotId:null,components:['URBAN','GEOLOGY','WATER'].map(kind=>({kind,coreSquareMetres:0,sourceIds:[]})),coreSquareMetres:512**2,excludedCoreSquareMetres:0,fullyExcluded:false,diagnostics:[]}},
      configuration:{engine:'POINT_CLOUD_V1',pointPolicy:SCANNER_MODULAR_POLICY},models:{}});
    await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
      VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[sourceId,discoveryDigest(sourceId),JSON.stringify(scan)]);
    const queued=await service.evaluate(actor,{benchmarkId:id,caseId:item.id,sourceJobId:sourceId,algorithmSha256:algorithm,detectors:['ISOLATED_RELIEF']});jobIds.push(queued.jobId);
    const candidates=(badTest&&item.id==='case-5'?[]:item.observations.filter(v=>v.presence)).map(v=>({stableKey:v.id,kind:'CLIMBING_FEATURE',location:{type:'Point',coordinates:v.geometry.coordinates[0]![0]},footprint:v.geometry,
      base:null,sourceFace:null,metrics:{heightMetres:3,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:3,areaSquareMetres:16},score:.8,
      reasonCodes:[],reviewFlags:[],pointEvidence:{surfacePoints:40,facePoints:0},detectionEvidence:{schemaVersion:1,contract:'rockdev.scanner-detection-evidence.v1',policy:SCANNER_MODULAR_POLICY,
        scope:'FEATURE',detectors:['ISOLATED_RELIEF'],pathways:['DIRECT'],observation:'OBSERVED_GEOMETRY',evaluation:{heightFit:1,faceWidthMetres:null,faceContinuity:null,landing:'UNRESOLVED',featureConcentration:1,geometryConfidence:.6,access:'UNKNOWN'},
        sourceSupport:{eligiblePoints:40,facePoints:0,vegetationFraction:0,extent:'OBSERVED',height:'ESTIMATED'},qualification:{ISOLATED_RELIEF:'0'.repeat(64)}}}));
    const receipt=DiscoveryScanReceiptSchema.parse({schemaVersion:1,contract:'topomare.rockdev.discovery-scan-receipt.v1',status:'COMPLETED',imageDigest:`sha256:${hash}`,
      resources:{wallSeconds:2,peakRssMiB:200,cpuThreads:1},artifacts:[],runs:[{schemaVersion:1,contract:'topomare.rockdev.discovery-native-run.v1',modality:'LIDAR',engine:'POINT_CLOUD_V1',
        sourceEvidence:{sourceId,sourceSha256:hash,crs:'EPSG:3763',resolutionMetres:.5,metricBounds:core,coreBounds:core,format:'LAS_LAZ'},candidates,statistics:{maximumWindowSeconds:1}}]});
    await c.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp() WHERE id=$1",[queued.jobId]);
    await c.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,$4,true)`,[randomUUID(),queued.jobId,discoveryDigest(receipt),JSON.stringify(receipt)]);
  }
  return {service,qualified:await service.qualify(actor,{benchmarkId:id,detector:'ISOLATED_RELIEF',jobIds})};
}
describe.skipIf(!process.env.ROCKDEV_TEST_DATABASE_URL)('independent detector field qualification on PostgreSQL',()=>{
  it('opens one detector independently and closes it on disable without changing historical receipts',async()=>scannerFixture(async(c,db)=>{
    const {service,qualified}=await survey(c,db);expect(qualified.receipt).toMatchObject({passed:true,positiveExamples:120,negativeExamples:60,geographicGroups:6,precision:1,recall:1});
    await service.activate(actor,{detector:'ISOLATED_RELIEF',enabled:true,qualificationSha256:qualified.sha256,reason:'Synthetic test only'});
    const active=await activeDetectorSelection(c);expect(Object.keys(active!.qualification)).toEqual(['ISOLATED_RELIEF']);
    expect((await service.status()).detectors.filter(v=>v.enabled)).toHaveLength(1);
    const revision=(await c.query('SELECT rockdev.discovery_current_scanner_revision() id')).rows[0].id;expect(revision).toMatch(/^modular:/);
    expect((await c.query('SELECT implementation_sha256 FROM rockdev.discovery_scanner_revisions WHERE id=$1',[revision])).rows[0].implementation_sha256).toBe(algorithm);
    await service.activate(actor,{detector:'ISOLATED_RELIEF',enabled:false,qualificationSha256:qualified.sha256,reason:'Synthetic disable'});
    expect(await activeDetectorSelection(c)).toBeUndefined();expect((await c.query('SELECT count(*)::int n FROM rockdev.scanner_detector_qualifications')).rows[0].n).toBe(1);
  }),30_000);
  it('fails a bad held-out test partition even when global recall exceeds 98 percent',async()=>scannerFixture(async(c,db)=>{
    const {service,qualified}=await survey(c,db,true);expect(qualified.receipt.recall).toBeGreaterThan(.98);expect(qualified.receipt.passed).toBe(false);
    expect(qualified.receipt.reasons).toContain('TEST_RECALL_BELOW_80_PERCENT');
    await expect(service.activate(actor,{detector:'ISOLATED_RELIEF',enabled:true,qualificationSha256:qualified.sha256,reason:'Must remain closed'})).rejects.toMatchObject({code:'detector_unqualified'});
    expect(await activeDetectorSelection(c)).toBeUndefined();
  }),30_000);
});
