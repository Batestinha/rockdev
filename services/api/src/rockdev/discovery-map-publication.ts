import type { PoolClient } from "pg";
import { MAP_PRODUCT_DERIVATION, MapPublicationPayloadSchema, MapPublicationReceiptSchema,
  type MapPublicationPayload } from "@topomare/rockdev-contracts";
import { discoveryDigest, discoveryFail, discoveryUuid } from "./discovery-support.js";
import { DiscoveryArtifactStore } from "./discovery-artifact-store.js";
import type { DatabasePool } from "../database.js";
import {PublishedRasterReader} from '@topomare/rockdev-map-delivery';

// Old receipts are immutable. A new derived job can use an unambiguous retained
// single-modality raster without rewriting the receipt or rerunning prediction.
const eligible = `SELECT DISTINCT ON (j.id) j.id,j.payload,j.territory,j.priority+(rockdev.discovery_job_priority(j)->>'score')::int
  +floor(extract(epoch FROM clock_timestamp()-j.queued_at)/3600) effective_priority,j.priority,rockdev.discovery_job_request_at(j) requested_at,rockdev.discovery_geographic_job_order(j) geographic,a.raster
  FROM rockdev.discovery_jobs j JOIN rockdev.discovery_receipts r ON r.job_id=j.id
  CROSS JOIN LATERAL (SELECT min(value::text)::jsonb raster,count(*) n
    FROM jsonb_array_elements(coalesce(r.receipt->'artifacts','[]')) a(value)
    WHERE value->>'mediaType'='image/tiff') a
  WHERE rockdev.scanning_publication_allowed(j) AND j.kind='SCAN' AND j.payload ? 'terrain' AND NOT (j.payload ? 'imagery') AND (j.payload ? 'terrain')<>(j.payload ? 'imagery') AND a.n=1
    AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_jobs m WHERE m.kind='PUBLISH_MAP_LAYERS'
      AND m.payload->>'scanJobId'=j.id::text AND m.payload->'raster'->>'sha256'=a.raster->>'sha256')
  ORDER BY j.id,r.created_at DESC`;
const emptyCells=`SELECT j.id,j.payload,r.receipt FROM rockdev.discovery_jobs j
  JOIN rockdev.discovery_receipts r ON r.job_id=j.id AND r.receipt->>'status'='NO_DATA'
  WHERE rockdev.scanning_publication_allowed(j) AND j.kind='SCAN' AND j.payload ? 'terrain' AND NOT (j.payload ? 'imagery') AND j.state='NO_DATA' AND (j.payload ? 'terrain')<>(j.payload ? 'imagery')
    AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_map_publications p WHERE p.scan_job_id=j.id)
  ORDER BY j.id,r.created_at DESC`;

export async function pendingMapPublications(pool: DatabasePool) {
  return Boolean((await pool.query(`SELECT 1 FROM (${eligible}) available LIMIT 1`)).rowCount)||
    Boolean((await pool.query(`SELECT 1 FROM (${emptyCells}) available LIMIT 1`)).rowCount);
}

export async function queueMapPublications(client: PoolClient) {
  // A verified empty raster is a known zero, independent of map-rendering work.
  // Reuse the immutable native empty-cell evidence; do not invent missing tiles.
  for(const row of (await client.query(`${emptyCells} LIMIT 16`)).rows){
    const preparation=row.payload.terrain,modality='LIDAR';
    const empty=row.receipt.noData?.find((n:{evidence:{modality:string}})=>n.evidence.modality===modality);
    if(!empty)continue;
    const [w,s,e,n]=preparation.cell.bounds,resolution=preparation.source.resolutionMetres,crs=Number(preparation.source.nativeCrs.slice(5));
    const footprint=(await client.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,$5),4326))::jsonb g',[w,s,e,n,crs])).rows[0].g;
    const receipt=MapPublicationReceiptSchema.parse({schemaVersion:1,contract:'topomare.rockdev.map-publication.v1',status:'COMPLETED',
      scanJobId:row.id,sourceSha256:preparation.sourceManifestSha256,rasterSha256:empty.artifact.sha256,derivation:MAP_PRODUCT_DERIVATION,
      modality,coreBounds:preparation.cell.bounds,footprint,validCorePixels:0,totalCorePixels:Math.round(512/resolution)**2,
      products:[],...(empty.evidence.policyCoverage?{policyCoverage:empty.evidence.policyCoverage}:{}),imageDigest:row.receipt.imageDigest,resources:row.receipt.resources});
    await client.query(`INSERT INTO rockdev.discovery_map_publications
      (job_id,scan_job_id,source_sha256,modality,native_crs,cell_x,cell_y,native_resolution,valid_core_pixels,total_core_pixels,geography,receipt)
      VALUES($1,$1,$2,$3,$4,$5,$6,$7,0,$8,ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($9),4326)),$10) ON CONFLICT DO NOTHING`,
      [row.id,receipt.sourceSha256,modality,crs,Math.floor(w/512),Math.floor(s/512),resolution,receipt.totalCorePixels,JSON.stringify(footprint),JSON.stringify(receipt)]);
  }
  const rows=(await client.query(`SELECT * FROM (${eligible}) available ORDER BY requested_at NULLS LAST,CASE WHEN requested_at IS NULL THEN (geographic->>'phase')::int ELSE 0 END,CASE WHEN requested_at IS NULL THEN (geographic->>'band')::int ELSE 0 END,effective_priority DESC,id LIMIT 16`)).rows;
  for (const row of rows) {
    const payload=MapPublicationPayloadSchema.parse({scanJobId:row.id,
      modality:"LIDAR",
      preparation:row.payload.terrain,raster:row.raster,derivation:MAP_PRODUCT_DERIVATION});
    const sha=discoveryDigest({kind:"PUBLISH_MAP_LAYERS",payload});
    await client.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
      VALUES($1,$2,'PUBLISH_MAP_LAYERS',$3,$2,$4,$5) ON CONFLICT DO NOTHING`,
      [discoveryUuid(sha),sha,JSON.stringify(payload),row.territory,row.priority]);
  }
}

export async function publishMapProducts(client:PoolClient,jobId:string,payload:MapPublicationPayload,raw:unknown) {
  if(payload.modality!=="LIDAR")discoveryFail("scanner_retired","Image scan publication has been retired");
  const receipt=MapPublicationReceiptSchema.parse(raw),preparation=payload.preparation;
  if (receipt.scanJobId!==payload.scanJobId || receipt.sourceSha256!==preparation.sourceManifestSha256 ||
      receipt.rasterSha256!==payload.raster.sha256 || receipt.modality!==payload.modality ||
      discoveryDigest(receipt.coreBounds)!==discoveryDigest(preparation.cell.bounds) || receipt.derivation!==payload.derivation)
    discoveryFail("map_publication_binding","Map products differ from the issued source and owned core");
  if(preparation.scanPolicyMask && (receipt.policyCoverage?.maskSha256!==preparation.scanPolicyMask.sha256 || receipt.policyCoverage.eligibleValidCorePixels!==receipt.validCorePixels))
    discoveryFail('map_policy_binding','Map publication does not bind the issued policy mask and remaining valid pixels');
  const [w,s,e,n]=preparation.cell.bounds,resolution=preparation.source.resolutionMetres;
  if (e-w!==512 || n-s!==512 || receipt.totalCorePixels!==Math.round(512/resolution)**2)
    discoveryFail("map_publication_area","Map product pixel statistics differ from the owned scan area");
  const geometry=(await client.query<{valid:boolean}>(`SELECT ST_IsValid(g) AND
    ST_HausdorffDistance(ST_Transform(g,$2::integer),ST_MakeEnvelope($3,$4,$5,$6,$2::integer))<0.1 valid
    FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) g) q`,
    [JSON.stringify(receipt.footprint),Number(preparation.source.nativeCrs.slice(5)),w,s,e,n])).rows[0];
  if(!geometry?.valid)discoveryFail("map_publication_footprint","Map footprint differs from its native cell");
  const store=new DiscoveryArtifactStore();
  const reader=new PublishedRasterReader(artifact=>store.path(artifact));
  for(const product of receipt.products) {
    if(product.minimumZoom!==13 || product.maximumZoom!==19 || product.resolutionMetres!==resolution ||
      product.display.mediaType!=="application/vnd.pmtiles" || (product.values&&product.values.mediaType!=="application/vnd.pmtiles") ||
      product.kind==="IMAGERY" ||
      (product.kind==="ELEVATION"&&product.encoding!=="TERRARIUM") ||
      (product.kind==="SLOPE"&&product.encoding!=="SLOPE_MILLIDEGREES"))
      discoveryFail("map_product_type","Map product type or resolution differs from its derivation");
    await store.verify(product.display);await reader.verifyProduct(receipt,product);
    if(product.values){await store.verify(product.values);await reader.verifyProduct(receipt,product,true);}
  }
  if(receipt.checkpoint)await store.verify(receipt.checkpoint);
  if(receipt.status==='COMPLETED'&&receipt.terrainStatistics){
    const stats=receipt.terrainStatistics;
    await client.query(`INSERT INTO rockdev.discovery_priority_terrain_facts(scan_job_id,source_sha256,cell_x,cell_y,mean_slope_degrees,roughness_metres,valid_pixels)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[payload.scanJobId,receipt.sourceSha256,Math.floor(w/512),Math.floor(s/512),stats.meanSlopeDegrees,stats.roughnessMetres,stats.validPixels]);
  }
  if(receipt.status==="COMPLETED")await client.query(`INSERT INTO rockdev.discovery_map_publications
    (job_id,scan_job_id,source_sha256,modality,native_crs,cell_x,cell_y,native_resolution,
     valid_core_pixels,total_core_pixels,geography,receipt)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($11),4326)),$12)`,
    [jobId,payload.scanJobId,receipt.sourceSha256,payload.modality,Number(preparation.source.nativeCrs.slice(5)),
      Math.floor(w/512),Math.floor(s/512),resolution,receipt.validCorePixels,receipt.totalCorePixels,
      JSON.stringify(receipt.footprint),JSON.stringify(receipt)]);
}
