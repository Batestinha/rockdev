import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {MapPublicationReceiptSchema} from '@topomare/rockdev-contracts';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';

/** Historical display publication only. Never enables a retired scanner. */
export async function publishedImageryFixture(c:PoolClient){
  const sourceId=`fixture-${randomUUID()}`,jobId=randomUUID(),scanJobId=randomUUID();
  const source={sourceId,sourceVersion:'2025',nativeCrs:'EPSG:3763',resolutionMetres:.25,license:'CC BY 4.0',attribution:'DGT fixture',
    acquiredAt:'2025-07-01T00:00:00.000Z',analysisAllowed:true,assets:[]};
  const sourceSha256=discoveryDigest(source),hash='a'.repeat(64);
  const display={key:`discovery/artifacts/sha256/aa/${hash}`,sha256:hash,byteSize:256,mediaType:'application/vnd.pmtiles'};
  const footprint={type:'Polygon',coordinates:[[[-8.63,41.14],[-8.61,41.14],[-8.61,41.16],[-8.63,41.16],[-8.63,41.14]]]};
  await c.query(`INSERT INTO rockdev.discovery_sources(manifest_sha256,source_id,source_version,modality,territory,manifest,geography)
    VALUES($1,$2,'2025','VISUAL','MAINLAND',$3,ST_GeomFromGeoJSON($4))`,[sourceSha256,sourceId,source,JSON.stringify(footprint)]);
  for(const [id,kind] of [[scanJobId,'SCAN'],[jobId,'PUBLISH_MAP_LAYERS']] as const){
    const payload=kind==='SCAN'?{imagery:{source,sourceManifestSha256:sourceSha256,cell:{bounds:[0,0,512,512],haloMetres:0}}}:
      {scanJobId,modality:'VISUAL',raster:display};
    await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,work_sha256,kind,payload,territory,state,completed_at)
      VALUES($1,$2,$2,$3,$4,'MAINLAND','COMPLETED',clock_timestamp())`,[id,discoveryDigest(id),kind,payload]);
  }
  const receipt=MapPublicationReceiptSchema.parse({schemaVersion:1,contract:'topomare.rockdev.map-publication.v1',status:'COMPLETED',scanJobId,
    sourceSha256,rasterSha256:'b'.repeat(64),derivation:'DISCOVERY_MAP_NATIVE_V1',modality:'VISUAL',coreBounds:[0,0,512,512],footprint,
    validCorePixels:100,totalCorePixels:100,products:['IMAGERY','COVERAGE'].map(kind=>({kind,display,minimumZoom:13,maximumZoom:19,resolutionMetres:.25})),
    imageDigest:`sha256:${'f'.repeat(64)}`,resources:{wallSeconds:1,peakRssMiB:10,cpuThreads:1}});
  const revision=(await c.query(`INSERT INTO rockdev.discovery_map_publications(job_id,scan_job_id,source_sha256,modality,native_crs,
    cell_x,cell_y,native_resolution,valid_core_pixels,total_core_pixels,geography,receipt)
    VALUES($1,$2,$3,'VISUAL',3763,0,0,.25,100,100,ST_Multi(ST_GeomFromGeoJSON($4)),$5) RETURNING revision::text`,
    [jobId,scanJobId,sourceSha256,JSON.stringify(footprint),receipt])).rows[0]!.revision as string;
  return {revision,receipt,source,jobId,scanJobId,sourceSha256};
}
