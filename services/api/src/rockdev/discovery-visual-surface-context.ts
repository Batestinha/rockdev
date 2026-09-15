import { z } from "zod";
import { DiscoveryVisualSurfaceHypothesisSchema, type DiscoveryNativeRun, type DiscoveryScanPayload } from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { discoveryDigest, discoveryFail, discoveryUuid, type DiscoveryDatabase } from "./discovery-support.js";
import { discoveryScanConfiguration } from "./discovery-scan-policy.js";

const bootstrapVersion="owlvit-cbc355fb364588351c5d51c7f74465e8e7ec6f72-aerial-rock-v2";
const Hypotheses=z.array(DiscoveryVisualSurfaceHypothesisSchema).max(5000);

/** These competing image explanations are never observations or geology. */
export function validateDiscoverySurfaceRun(payload:DiscoveryScanPayload,run:DiscoveryNativeRun) {
  if(run.surfaceHypotheses===undefined)return;
  if(run.modality!=="VISUAL"||run.engine!=="OWL_VIT"||!payload.imagery||payload.models?.visual||
    (payload.configuration.bootstrapPolicy??discoveryScanConfiguration.bootstrapPolicy)!=="aerial-rock-v2"||
    run.statistics.modelVersion!==bootstrapVersion||run.statistics.modelSha256!==undefined||run.statistics.snapshotSha256!==undefined)
    discoveryFail("surface_run_binding","visual surface hypotheses require the issued aerial-rock-v2 OWL-ViT bootstrap");
  const hypotheses=Hypotheses.parse(run.surfaceHypotheses);
  if(new Set(hypotheses.map(h=>h.stableKey)).size!==hypotheses.length)
    discoveryFail("surface_identity","visual surface hypotheses repeat an identity");
  if(hypotheses.some(h=>h.score<.1||h.score<2*h.rockScore))
    discoveryFail("surface_competing_scores","visual surface scores must meet the reviewed competing-explanation threshold");
}

/** Insert only from a completed receipt, before its job's atomic completion.
 * The database additionally binds each retained item to its actual receipt slot. */
export async function publishDiscoverySurfaceHypotheses(client:PoolClient,jobId:string,receiptId:string,
  runIndex:number,payload:DiscoveryScanPayload,run:DiscoveryNativeRun) {
  validateDiscoverySurfaceRun(payload,run);
  if(!run.surfaceHypotheses?.length)return;
  const source=payload.imagery!,bounds=source.cell.bounds,halo=source.cell.haloMetres;
  const hypotheses=Hypotheses.parse(run.surfaceHypotheses);
  const encoded=JSON.stringify(hypotheses),srid=Number(run.sourceEvidence.crs.slice(5));
  const valid=(await client.query<{valid:boolean}>(`WITH shapes AS (
      SELECT ST_GeomFromGeoJSON(h->'footprint') g FROM jsonb_array_elements($1::jsonb) h
    ), native AS (SELECT g,ST_Transform(g,$6::int) n FROM shapes)
    SELECT NOT EXISTS(SELECT 1 FROM native WHERE NOT CASE WHEN ST_IsValid(g) AND NOT ST_IsEmpty(g) THEN
      ST_Area(g::geography)>0 AND ST_Area(g::geography)<=100000
      AND ST_Covers(ST_MakeEnvelope($2::float-$7::float,$3::float-$7::float,$4::float+$7::float,$5::float+$7::float,$6::int),n)
      AND ST_X(ST_Centroid(ST_Envelope(n)))>=$2 AND ST_X(ST_Centroid(ST_Envelope(n)))<$4
      AND ST_Y(ST_Centroid(ST_Envelope(n)))>=$3 AND ST_Y(ST_Centroid(ST_Envelope(n)))<$5
      ELSE false END) valid`,[encoded,...bounds,srid,halo])).rows[0];
  if(!valid?.valid)discoveryFail("surface_geometry","surface footprints must be bounded, valid and owned by the issued cell and acquired halo");
  const runSha=discoveryDigest(run);
  const rows=hypotheses.map((hypothesis,index)=>({id:discoveryUuid(`visual-surface:${jobId}:${runIndex}:${hypothesis.stableKey}`),index,hypothesis}));
  await client.query(`INSERT INTO rockdev.discovery_visual_surface_hypotheses(
      id,job_id,receipt_id,run_index,run_sha256,hypothesis_index,source_id,source_sha256,native_crs,core_bounds,
      stable_key,kind,footprint,score,rock_score,review_flags,hypothesis)
    SELECT (r->>'id')::uuid,$2,$3,$4,$5,(r->>'index')::int,$6,$7,$8,$9::jsonb,
      h->>'stableKey',h->>'kind',ST_GeomFromGeoJSON(h->'footprint'),(h->>'score')::float,(h->>'rockScore')::float,
      ARRAY(SELECT jsonb_array_elements_text(h->'reviewFlags')),h
    FROM jsonb_array_elements($1::jsonb) r CROSS JOIN LATERAL(SELECT r->'hypothesis' h) item`,
    [JSON.stringify(rows),jobId,receiptId,runIndex,runSha,run.sourceEvidence.sourceId,run.sourceEvidence.sourceSha256,
      run.sourceEvidence.crs,JSON.stringify(bounds)]);
}

/** IoU protects a small rock nested inside a large roof/road box, as well as
 * neighboring rocks. A validated human presence overrides only this inference. */
export async function discoveryVisualSurfaceExclusions(db:DiscoveryDatabase,footprint:unknown,
  options:{allowInferred:boolean;reviewFlags?:readonly string[]}):Promise<string[]> {
  if(!options.allowInferred||options.reviewFlags?.includes("OBJECT_EXTENT_UNRESOLVED"))return [];
  const rows=await db.query<{id:string;kind:string}>(`WITH target AS (SELECT ST_GeomFromGeoJSON($1) g)
    SELECT h.id,h.kind FROM rockdev.discovery_current_visual_surfaces h CROSS JOIN target t
    WHERE h.footprint && t.g AND ST_Intersects(h.footprint,t.g)
      AND h.score>=.1 AND h.score>=2*h.rock_score AND NOT ('OBJECT_EXTENT_UNRESOLVED'=ANY(h.review_flags))
      AND ST_Area(ST_Intersection(h.footprint,t.g)::geography)
        /greatest(ST_Area(ST_Union(h.footprint,t.g)::geography),.01)>=.5
    ORDER BY h.score DESC,h.id LIMIT 64`,[JSON.stringify(footprint)]);
  return rows.rows.map(row=>`VISUAL_SURFACE_REVIEW_${row.kind}:${row.id}`);
}
