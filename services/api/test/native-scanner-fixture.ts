import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {vi} from 'vitest';
import {SCANNER_MODULAR_POLICY,type DiscoveryWork} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../src/database.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {RockdevDgtAcquisitionService} from '../src/rockdev/dgt-acquisition-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {qualifyFixtureDetector,fixtureScannerActor,fixtureScannerAlgorithm} from './scanner-qualification-fixture.js';
import {selectFixtureCells} from './scanning-selection-fixture.js';

/** Retain synthetic prerequisites, then use actual policy and detector activation.
 * Call only inside an owned, rollback-scoped integration database fixture. */
export async function prepareNativeScanner(c:PoolClient,pool:DatabasePool,bounds:readonly number[]=[-512,-512,4096,4096]) {
  const actor=fixtureScannerActor,image=`sha256:${fixtureScannerAlgorithm}`;
  const active=(await c.query('SELECT engine FROM rockdev.discovery_processing_policy')).rows[0].engine;
  if(active==='POINT_CLOUD_V1')return;
  const boundary=randomUUID(),plan=randomUUID(),water=randomUUID();
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    SELECT $1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope($4,$5,$6,$7,3763),4326)),$2,$2,$3,clock_timestamp()`,
    [boundary,discoveryDigest(boundary),actor,...bounds]);
  await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
    VALUES($1,$2,$3,$4,'{"maximumQueuedCells":2,"maximumDownloadBytes":1073741824,"engine":"POINT_CLOUD_V1"}')`,
    [plan,boundary,actor,discoveryDigest(plan)]);
  await c.query('UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active');
  await c.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_sha256,source_url,snapshot_at,license,attribution,coverage,entry_count,active)
    VALUES($1,$2,'https://fixture.invalid/synthetic-water',clock_timestamp(),'Fixture','Synthetic water fixture','{"state":"READY"}',0,true)`,[water,discoveryDigest(water)]);
  await c.query(`INSERT INTO rockdev.discovery_water_snapshots(snapshot_id,source_sha256,receipt,territories)
    VALUES($1,$2,'{"contract":"topomare.rockdev.osm-geographic-extraction.v6","counts":{"invalidWaterGeometry":0,"waterAreas":0}}',ARRAY['MAINLAND'])`,[water,discoveryDigest(water)]);
  const policy={schemaVersion:1,collectionKey:'LIDAR_LAZ',collectionId:'synthetic-native-fixture',providerCatalogSha256:fixtureScannerAlgorithm,
    allowedAssetKeys:['data'],allowedOrigins:['https://fixture.invalid'],allowedPathPrefixes:['/native/'],gdalProfile:'DGT_LAZ_14_V1',
    licenseSha256:fixtureScannerAlgorithm,attribution:'Synthetic isolated native scanner fixture',agentImageDigest:image};
  await new RockdevDgtAcquisitionService(pool,image).addCollectionPolicy(actor,{mutationId:randomUUID(),policyId:randomUUID(),policy,policySha256:discoveryDigest(policy)});
  const bootstrap={contract:'topomare.rockdev.point-cloud-bootstrap.v1',engine:'POINT_CLOUD_V1',accuracy:'NOT_ESTABLISHED',
    workerImageDigest:image,implementationSha256:fixtureScannerAlgorithm,fixture:true};
  await c.query('INSERT INTO rockdev.discovery_point_bootstrap_receipts(sha256,receipt) VALUES($1,$2)',[discoveryDigest(bootstrap),bootstrap]);
  await c.query('SELECT rockdev.activate_point_cloud_policy($1,$2,$3)',[discoveryDigest(bootstrap),image,water]);
  const {service,qualified}=await qualifyFixtureDetector(c,pool);
  await service.activate(actor,{detector:'ISOLATED_RELIEF',enabled:true,qualificationSha256:qualified.sha256,reason:'Synthetic integration fixture only'});
}

export function nativeFixtureSource(bounds:readonly number[]=[0,0,512,512]) {
  return {sourceId:randomUUID(),sourceVersion:'fixture',format:'LAS_LAZ',nativeCrs:'EPSG:3763',resolutionMetres:.5,
    pointCloud:{pointCount:1000,pointFormat:8,lasVersion:'1.4',compressed:true},analysisAllowed:true,license:'Fixture',attribution:'Synthetic fixture',
    assets:[{fileName:'fixture.laz',sha256:discoveryDigest(bounds),byteSize:100,metricBounds:[...bounds]}]};
}

export async function queueNativeFixture(c:PoolClient,pool:DatabasePool,service=new DiscoveryService(pool),bounds:readonly number[]=[0,0,512,512]) {
  await prepareNativeScanner(c,pool,[bounds[0]!-512,bounds[1]!-512,bounds[2]!+512,bounds[3]!+512]);
  const source=nativeFixtureSource(bounds);
  const geography=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g',[...bounds])).rows[0].g;
  const registration={source,geography,modality:'LIDAR',territory:'MAINLAND',priority:100};
  // Freeze the actual source identity with the selection, then admit it.
  await service.register(registration,null);
  const cells=[];
  for(let x=Math.floor(bounds[0]!/512);x<Math.ceil(bounds[2]!/512);x++)
    for(let y=Math.floor(bounds[1]!/512);y<Math.ceil(bounds[3]!/512);y++)cells.push({x,y});
  const selection=await selectFixtureCells(c,pool,fixtureScannerActor,cells);
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  const registered=await service.register(registration,null);
  const jobs=(await c.query(`SELECT id,payload FROM rockdev.discovery_jobs WHERE kind='SCAN'
    AND payload#>>'{terrain,sourceManifestSha256}'=$1 ORDER BY id`,[registered.sourceManifestSha256])).rows;
  return {registered,selection,jobs,source};
}

/** Synthetic measured output, checked by the real artifact, receipt, lease and
 * spatial coverage boundaries. This is execution evidence, not accuracy data. */
export async function publishNativeFixture(service:DiscoveryService,work:DiscoveryWork,empty=false) {
  if(work.kind!=='SCAN'||work.payload.configuration.engine!=='POINT_CLOUD_V1')throw Error('Expected an issued native scan');
  const p=work.payload.terrain!,[w,s,e,n]=p.cell.bounds;
  const windowsTotal=(Math.ceil(e/64)-Math.floor(w/64))*(Math.ceil(n/64)-Math.floor(s/64));
  const evidence={contract:'topomare.rockdev.point-cloud-measurement.v1',sourceId:p.source.sourceId,sourceSha256:p.sourceManifestSha256,
    crs:p.source.nativeCrs,coreBounds:p.cell.bounds,maskSha256:p.scanPolicyMask!.sha256,totalCorePoints:empty?0:1000,
    eligibleCorePoints:empty?0:1000,excludedCorePoints:0,sourceSha256s:[...new Set(p.source.assets.map(a=>a.sha256))].sort(),
    meanPointSpacingMetres:p.source.resolutionMetres,windowsCompleted:windowsTotal,windowsTotal,
    coverage:{contract:'topomare.rockdev.point-coverage.v1',maximumSupportEdgeMetres:2,minimumSupportPoints:10,supportRadiusMetres:1.5,contextMarginMetres:4,
      assessed:empty?null:{type:'MultiPolygon',coordinates:[[[[w,s],[e,s],[e,n],[w,n],[w,s]]]]},assessedSquareMetres:empty?0:(e-w)*(n-s)}};
  const directory=await mkdtemp(join(tmpdir(),'rockdev-native-receipt-')),path=join(directory,'measurement.json');
  const bytes=Buffer.from(JSON.stringify(evidence)),sha256=createHash('sha256').update(bytes).digest('hex');
  const artifact={key:`discovery/artifacts/sha256/${sha256.slice(0,2)}/${sha256}`,sha256,byteSize:bytes.length,mediaType:'application/json'};
  await writeFile(path,bytes);
  const lookup=vi.spyOn(service.learning.artifacts,'path').mockResolvedValue(path);
  try{
    const request={jobId:work.jobId,leaseId:work.leaseId,workSha256:work.workSha256,receipt:{schemaVersion:1,
      contract:'topomare.rockdev.discovery-scan-receipt.v1',status:'COMPLETED',artifacts:[artifact],pointMeasurement:{evidence,artifact},
      runs:[{schemaVersion:1,contract:'topomare.rockdev.discovery-native-run.v1',modality:'LIDAR',engine:'POINT_CLOUD_V1',
        sourceEvidence:{sourceId:p.source.sourceId,sourceSha256:p.sourceManifestSha256,crs:p.source.nativeCrs,resolutionMetres:p.source.resolutionMetres,
          metricBounds:p.cell.bounds,coreBounds:p.cell.bounds,format:'LAS_LAZ'},candidates:[],
        statistics:{complete:true,windowsCompleted:windowsTotal,windowsTotal,totalCorePoints:evidence.totalCorePoints,eligibleCorePoints:evidence.eligibleCorePoints,
          excludedCorePoints:0,policyMaskSha256:p.scanPolicyMask!.sha256,pointPolicy:SCANNER_MODULAR_POLICY,
          algorithmSha256:work.payload.detectors!.algorithmSha256,shadow:false,apronPolicy:'connected-receiving-terrain-v1',maximumWindowSeconds:1}}],
      imageDigest:`sha256:${fixtureScannerAlgorithm}`,resources:{wallSeconds:1,peakRssMiB:100,cpuThreads:1}}};
    const result=await service.publish(request);
    return {result,replay:await service.publish(request),request};
  }finally{lookup.mockRestore();await rm(directory,{recursive:true,force:true});}
}
