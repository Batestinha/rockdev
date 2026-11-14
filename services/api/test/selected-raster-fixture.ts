import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../src/database.js';
import {DiscoverySourceRegistrationSchema,type DiscoveryNativeRun} from '@topomare/rockdev-contracts';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {discoveryScanConfiguration,discoveryApronPolicy} from '../src/rockdev/discovery-scan-policy.js';
import {selectFixtureCells} from './scanning-selection-fixture.js';
import {commandScanningSelection,listScanningSelections} from '../src/rockdev/scanning-selection-service.js';

/** Current explicit admission for the retained LEGACY processing policy. Native
 * point-cloud execution is qualified separately by native-scanner-fixture. */
export async function registerSelectedRaster(c:PoolClient,pool:DatabasePool,raw:unknown,service=new DiscoveryService(pool)) {
  const input=DiscoverySourceRegistrationSchema.parse(raw),actor=randomUUID();
  const boxes=input.source.assets.map(a=>a.metricBounds);
  const bounds=[Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];
  if(!(await c.query('SELECT 1 FROM rockdev.dgt_reviewed_mainland_boundaries LIMIT 1')).rowCount){
    const id=randomUUID();
    await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
      VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope($4,$5,$6,$7,3763),4326)),$2,$2,$3,clock_timestamp())`,[id,discoveryDigest(id),actor,...bounds]);
  }
  await service.register(input,null);
  const cells=[];
  for(let x=Math.floor(bounds[0]!/512);x<Math.ceil(bounds[2]!/512);x++)
    for(let y=Math.floor(bounds[1]!/512);y<Math.ceil(bounds[3]!/512);y++)cells.push({x,y});
  const selection=await selectFixtureCells(c,pool,actor,cells);
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  const result=await service.register(input,null);
  return {...result,selection};
}

/** Issue through admission and leasing, preserving the real immutable payload. */
export async function issueRasterRun(c:PoolClient,pool:DatabasePool,service:DiscoveryService,run:DiscoveryNativeRun) {
  const actor=randomUUID();
  for(const selection of (await listScanningSelections(c,{})).items)
    if(selection.state==='QUEUED'||selection.state==='PAUSED')await commandScanningSelection(pool,actor,
      {action:'CANCEL',requestId:randomUUID(),selectionId:selection.id,expectedRevision:selection.revision});
  const bounds=run.sourceEvidence.coreBounds!;
  const geography=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g',bounds)).rows[0].g;
  const registered=await registerSelectedRaster(c,pool,{source:{sourceId:run.sourceEvidence.sourceId,sourceVersion:randomUUID(),
    nativeCrs:run.sourceEvidence.crs,resolutionMetres:run.sourceEvidence.resolutionMetres,analysisAllowed:true,license:'Fixture',attribution:'Synthetic fixture',
    assets:[{fileName:'fixture.tif',sha256:discoveryDigest('synthetic-raster'),byteSize:100,metricBounds:bounds}]},
    modality:'LIDAR',territory:'MAINLAND',priority:100,geography},service);
  const work=await service.claim('foreground');
  if(work?.kind!=='SCAN'||work.payload.terrain?.sourceManifestSha256!==registered.sourceManifestSha256)throw Error('Expected the explicitly selected raster fixture');
  const actual={...run,sourceEvidence:{...run.sourceEvidence,sourceSha256:registered.sourceManifestSha256},statistics:{...run.statistics,
    policyMaskSha256:work.payload.terrain.scanPolicyMask!.sha256,minimumBoulderHeightMetres:discoveryScanConfiguration.minimumBoulderHeightMetres,
    maximumBoulderHeightMetres:discoveryScanConfiguration.maximumBoulderHeightMetres,minimumAttachedBoulderHeightMetres:discoveryScanConfiguration.minimumAttachedBoulderHeightMetres,
    maximumAttachedBoulderHeightMetres:discoveryScanConfiguration.maximumAttachedBoulderHeightMetres,apronMinimumSourceHeightExclusiveMetres:20,apronPolicy:discoveryApronPolicy}};
  return {jobId:work.jobId,leaseId:work.leaseId,workSha256:work.workSha256,receipt:{schemaVersion:1,
    contract:'topomare.rockdev.discovery-scan-receipt.v1',status:'COMPLETED',runs:[actual],artifacts:[],imageDigest:`sha256:${'a'.repeat(64)}`,
    resources:{wallSeconds:1,peakRssMiB:100,cpuThreads:1}}};
}
