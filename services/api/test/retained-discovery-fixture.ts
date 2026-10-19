import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {DiscoveryRasterSourceSchema,type DiscoveryRasterSource,type DiscoveryNativeRun} from '@topomare/rockdev-contracts';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {discoveryGeology} from '../src/rockdev/discovery-geology-service.js';
import {refreshDiscoveryContexts} from '../src/rockdev/discovery-context-service.js';

/** Retained input/evidence for read, annotation and retention tests. This does
 * not issue scanner work or bypass admission for a queued/running job. */
export async function retainDiscoverySource(c:PoolClient,raw:unknown,modality:'LIDAR'|'VISUAL',geography:unknown) {
  const source:DiscoveryRasterSource=DiscoveryRasterSourceSchema.parse(raw),sourceManifestSha256=discoveryDigest(source);
  await c.query(`INSERT INTO rockdev.discovery_sources(manifest_sha256,source_id,source_version,modality,territory,manifest,geography)
    VALUES($1,$2,$3,$4,'MAINLAND',$5,ST_GeomFromGeoJSON($6))`,
    [sourceManifestSha256,source.sourceId,source.sourceVersion,modality,source,JSON.stringify(geography)]);
  const id=randomUUID(),payload={configuration:{policyVersion:'retained-fixture-v1'},models:{},
    [modality==='LIDAR'?'terrain':'imagery']:{source,sourceManifestSha256,cell:{bounds:source.assets[0]!.metricBounds,haloMetres:256}}};
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[id,discoveryDigest({id,payload}),payload]);
  return {sourceManifestSha256,queued:0,jobId:id,payload};
}

/** Explicit pre-retirement visual evidence. It cannot create runnable work. */
export async function retainVisualRun(c:PoolClient,run:DiscoveryNativeRun,objectId?:string) {
  if(run.modality!=='VISUAL'||run.candidates.length!==1)throw Error('One retained visual candidate required');
  const candidate=run.candidates[0]!,id=randomUUID(),jobId=randomUUID(),object=objectId??randomUUID();
  const payload={imagery:{source:{sourceId:run.sourceEvidence.sourceId,nativeCrs:run.sourceEvidence.crs},cell:{bounds:run.sourceEvidence.coreBounds}},configuration:{policyVersion:'retained-visual-fixture'}};
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[jobId,discoveryDigest(jobId),payload]);
  if(!objectId)await c.query('INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,$2,ST_GeomFromGeoJSON($3),ST_GeomFromGeoJSON($4))',
    [object,candidate.kind,JSON.stringify(candidate.location),JSON.stringify(candidate.footprint)]);
  const geology=await discoveryGeology(c,candidate.footprint,candidate.kind);
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
    VALUES($1,$2,$3,$4,$5,'VISUAL',$6,$7,$8,ST_GeomFromGeoJSON($9),ST_GeomFromGeoJSON($10),$11,$12,false)`,
    [id,object,jobId,candidate.stableKey,candidate.kind,run.engine,run.sourceEvidence.sourceId,run.sourceEvidence.sourceSha256,
      JSON.stringify(candidate.location),JSON.stringify(candidate.footprint),candidate.score,{...candidate,geology:geology.assessment,geologicalGate:geology.gate,exclusionReasons:[]}]);
  await refreshDiscoveryContexts(c,{limit:200});
  return {id,object_id:object,stable_key:candidate.stableKey,jobId};
}
