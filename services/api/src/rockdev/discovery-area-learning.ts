import type {PoolClient} from 'pg';
import type {AreaLearningSupport} from '@topomare/rockexplorer/climbing/learning';
import {WeakAreaBagSchema,type WeakAreaBag} from '@topomare/rockexplorer/climbing/weak-area-learning';
import {areaFitsPointLearningGroup} from './discovery-point-learning.js';
import {discoveryDigest,type DiscoveryDatabase} from './discovery-support.js';

/** Store a derived learning input; the cited source revision or development
 * decision remains the authority. A withdrawn source is never an absence label. */
export async function writeAreaLearningEvidence(c:PoolClient,placeId:string,evidenceKey:string,support:AreaLearningSupport){
  const region=support.eligible?support.region:null,sha=discoveryDigest(support);
  await c.query(`WITH shape AS (SELECT CASE WHEN $4::jsonb IS NULL THEN NULL
    WHEN $4->>'type'='STATED_AREA' THEN ST_SetSRID(ST_GeomFromGeoJSON($4->'polygon'),4326)
    ELSE ST_Buffer(ST_SetSRID(ST_GeomFromGeoJSON($4->'point'),4326)::geography,($4->>'radiusMetres')::float)::geometry END geometry),
    input AS (SELECT place.id,place.feature_kind,
      $5::boolean AND place.standalone_lifecycle='DEVELOPMENT_ADVANCED' AND place.tombstoned_at IS NULL AND place.archived_at IS NULL
      AND (place.location IS NULL OR ST_Covers(shape.geometry,place.location)) active,shape.geometry
      FROM rockdev.boulders place CROSS JOIN shape WHERE place.id=$1)
    INSERT INTO rockdev.discovery_area_learning_evidence(place_id,evidence_key,evidence_sha256,kind,active,region,support)
    SELECT id::text,$2,$3,feature_kind,coalesce(active,false),geometry,$6 FROM input
    ON CONFLICT(place_id,evidence_key) DO UPDATE SET evidence_sha256=excluded.evidence_sha256,kind=excluded.kind,
      active=excluded.active,region=excluded.region,support=excluded.support,updated_at=clock_timestamp()`,
    [placeId,evidenceKey,sha,region?JSON.stringify(region):null,support.eligible,JSON.stringify(support)]);
}

type Partition=(x:number,y:number)=>{group:string;partition:'TRAIN'|'VALIDATION'|'TEST'|'BUFFER'};
/** Complete scan coverage is required before assigning a positive *bag* to its
 * candidates. Empty bags and incomplete coverage stay in evidence for evaluation
 * and source acquisition; neither creates negative or individual positive labels. */
export async function pointAreaBags(db:DiscoveryDatabase,kind:'BOULDER',partition:Partition,precisePlaceIds:string[]=[]):Promise<WeakAreaBag[]>{
  const rows=(await db.query(`WITH evidence AS (
    SELECT DISTINCT ON(e.place_id) e.*,ST_Transform(e.region,3763) projected
    FROM rockdev.discovery_area_learning_current e
    WHERE (rockdev.current_physical_kind(e.kind)=$1 OR $1='BOULDER' AND e.kind IN('SECTOR','AREA')) AND NOT e.place_id=ANY($2::text[])
      AND NOT rockdev.discovery_in_canary_cell(ST_PointOnSurface(e.region))
      -- Bound the work to areas a valid scan has at least partly assessed; full coverage is checked below.
      AND EXISTS(SELECT 1 FROM rockdev.discovery_scan_resolutions resolution JOIN rockdev.discovery_jobs job ON job.id=resolution.job_id
        WHERE resolution.kind='SCAN' AND job.state='COMPLETED' AND job.payload#>>'{terrain,source,format}'='LAS_LAZ'
          AND resolution.assessed && e.region AND ST_Intersects(resolution.assessed,e.region) AND rockdev.discovery_resolution_valid(resolution))
    ORDER BY e.place_id,ST_Area(e.region::geography),e.evidence_key LIMIT 64)
    SELECT e.place_id,e.evidence_key,e.evidence_sha256,e.kind,e.support#>>'{confidenceLevel}' confidence,
      ST_XMin(e.projected) west,ST_YMin(e.projected) south,ST_XMax(e.projected) east,ST_YMax(e.projected) north,
      candidates.items,candidates.n,dependencies.job_ids
    FROM evidence e
    JOIN LATERAL(SELECT ST_UnaryUnion(ST_Collect(resolution.assessed)) geometry,array_agg(DISTINCT job.id ORDER BY job.id) job_ids FROM rockdev.discovery_scan_resolutions resolution
      JOIN rockdev.discovery_jobs job ON job.id=resolution.job_id
      WHERE job.state='COMPLETED' AND job.kind='SCAN' AND job.payload#>>'{terrain,source,format}'='LAS_LAZ'
        AND resolution.kind='SCAN' AND rockdev.discovery_resolution_valid(resolution)
        AND ST_Intersects(resolution.core,e.region) AND ST_Intersects(resolution.assessed,e.region)) coverage
      ON ST_Covers(coverage.geometry,e.region)
    CROSS JOIN LATERAL(SELECT count(*) n,array_agg(DISTINCT candidate.job_id) job_ids,jsonb_agg(jsonb_build_object('id',candidate.id,'sourceSha256',candidate.source_sha256,
      'features',rockdev.discovery_point_features(candidate.payload)) ORDER BY candidate.id) items
      FROM (SELECT DISTINCT ON(candidate.object_id) candidate.* FROM rockdev.discovery_candidates candidate
        JOIN rockdev.discovery_jobs job ON job.id=candidate.job_id
        WHERE candidate.engine='POINT_CLOUD_V1' AND rockdev.current_physical_kind(candidate.kind)=$1 AND NOT candidate.excluded
          AND candidate.payload#>>'{measurementStatus,contract}'='topomare.rockdev.point-measurement-status.v2'
          AND job.state='COMPLETED' AND rockdev.discovery_scan_evidence_valid(job.payload)
          AND ST_Covers(e.region,candidate.location) AND rockdev.discovery_point_features(candidate.payload) IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_coverage superseded WHERE superseded.candidate_id=candidate.id)
          AND NOT rockdev.discovery_object_is_product_quarantined(candidate.object_id)
        ORDER BY candidate.object_id,candidate.created_at DESC,candidate.id LIMIT 513) candidate) candidates
    CROSS JOIN LATERAL(SELECT ARRAY(SELECT DISTINCT job FROM unnest(coverage.job_ids||coalesce(candidates.job_ids,'{}'::uuid[])) job ORDER BY job) job_ids) dependencies
    WHERE candidates.n<=512 AND cardinality(dependencies.job_ids)<=1024`,[kind,precisePlaceIds])).rows;
  return rows.map(row=>{
    const bounds={west:Number(row.west),south:Number(row.south),east:Number(row.east),north:Number(row.north)},
      x=(bounds.west+bounds.east)/2,y=(bounds.south+bounds.north)/2,assigned=partition(x,y);
    return WeakAreaBagSchema.parse({placeId:row.place_id,evidenceKey:row.evidence_key,evidenceSha256:row.evidence_sha256,kind:row.kind,
      spatialGroup:assigned.group,partition:areaFitsPointLearningGroup(bounds)?assigned.partition:'BUFFER',
      confidenceLevel:row.confidence===null?null:Number(row.confidence),scanJobIds:row.job_ids,candidates:row.items??[]});
  });
}
