import type {PoolClient} from 'pg';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {learningEligibility} from '@topomare/rockexplorer/climbing/learning';
import {discoveryDigest,discoveryUuid,type DiscoveryDatabase} from './discovery-support.js';

export async function writeCorePointEvidence(c:PoolClient,record:ClimbingRecord,available:boolean){
  if(!['BOULDER'].includes(record.kind)){
    await c.query('UPDATE rockdev.discovery_core_learning_evidence SET active=false WHERE place_id=$1 AND active',[record.id]);return;
  }
  const support=learningEligibility(record),location=record.spatial.point;
  await c.query(`INSERT INTO rockdev.discovery_core_learning_evidence(place_id,record_revision,evidence_sha256,active,kind,location,support)
    VALUES($1,$2,$3,$4,$5,CASE WHEN $6::jsonb IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($6),4326) END,$7)
    ON CONFLICT(place_id) DO UPDATE SET record_revision=excluded.record_revision,evidence_sha256=excluded.evidence_sha256,
      active=excluded.active,kind=excluded.kind,location=excluded.location,support=excluded.support`,
    [record.id,record.revision,discoveryDigest({support,available,kind:record.kind,location}),available&&support.eligible,record.kind,
      location?JSON.stringify(location):null,JSON.stringify(support)]);
  // Same group as pointLearningGroup(); kept at first assignment so a moved place cannot change partition.
  if(available&&support.eligible)await c.query(`INSERT INTO rockdev.discovery_core_learning_groups_v2(place_id,spatial_group)
    SELECT $1,'EPSG:3763:2km:'||floor(ST_X(point)/2000)::int||':'||floor(ST_Y(point)/2000)::int
    FROM (SELECT ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($2),4326),3763) point) p ON CONFLICT(place_id) DO NOTHING`,[record.id,JSON.stringify(location)]);
}

type Partition=(x:number,y:number)=>{group:string;partition:'TRAIN'|'VALIDATION'|'TEST'|'BUFFER'};
/** An automatic association needs exactly one current containing candidate and
 * exactly one established place. Nearby points alone never assign identity.
 * Misses and ambiguous matches retain their source evidence without features. */
export async function corePointInputs(db:DiscoveryDatabase,kind:'BOULDER',partition:Partition){
  const rows=(await db.query(`SELECT evidence.place_id,evidence.record_revision,evidence.evidence_sha256,evidence.support,
    ST_X(ST_Transform(evidence.location,3763)) x,ST_Y(ST_Transform(evidence.location,3763)) y,
    ST_AsGeoJSON(evidence.location)::jsonb location,candidates.items,core.aliases,retained.spatial_group retained_group,
    ARRAY(SELECT DISTINCT resolution.job_id FROM rockdev.discovery_scan_resolutions resolution
      JOIN rockdev.discovery_jobs job ON job.id=resolution.job_id
      WHERE resolution.kind='SCAN' AND job.state='COMPLETED' AND job.payload#>>'{terrain,source,format}'='LAS_LAZ'
        AND rockdev.discovery_resolution_valid(resolution) AND ST_Covers(resolution.assessed,evidence.location)
      ORDER BY resolution.job_id LIMIT 1025) assessed_jobs
    FROM rockdev.discovery_core_learning_current evidence JOIN rockdev.climbing_cache core ON core.id=evidence.place_id
    JOIN rockdev.discovery_core_learning_groups_v2 retained ON retained.place_id=evidence.place_id
    CROSS JOIN LATERAL(SELECT coalesce(jsonb_agg(to_jsonb(candidate)),'[]') items FROM (
      SELECT DISTINCT ON(candidate.object_id) candidate.id,candidate.object_id,candidate.job_id,candidate.source_sha256,
        rockdev.discovery_point_features(candidate.payload) features,candidate.score,
        (SELECT count(*)::int FROM rockdev.discovery_core_learning_current other WHERE rockdev.current_physical_kind(other.kind)=$1
          AND other.location && candidate.footprint AND ST_Covers(candidate.footprint,other.location)) containing_places,
        EXISTS(SELECT 1 FROM rockdev.discovery_point_examples old WHERE old.object_id=candidate.object_id
          AND old.spatial_group<>('EPSG:3763:2km:'||floor(ST_X(ST_Transform(evidence.location,3763))/2000)::int||':'||floor(ST_Y(ST_Transform(evidence.location,3763))/2000)::int)) relocated,
        coalesce(review.place_id,link.boulder_id,physical.boulder_id)::text linked_place
      FROM rockdev.discovery_candidates candidate JOIN rockdev.discovery_objects physical ON physical.id=candidate.object_id
      LEFT JOIN rockdev.discovery_reviewed_objects review ON review.object_id=candidate.object_id AND review.place_kind='BOULDER'
      LEFT JOIN rockdev.discovery_boulder_links link ON link.object_id=candidate.object_id
      JOIN rockdev.discovery_jobs job ON job.id=candidate.job_id
      WHERE rockdev.current_physical_kind(candidate.kind)=$1 AND candidate.engine='POINT_CLOUD_V1' AND NOT candidate.excluded
        AND candidate.payload#>>'{measurementStatus,contract}'='topomare.rockdev.point-measurement-status.v2'
        AND job.state='COMPLETED' AND rockdev.discovery_scan_evidence_valid(job.payload)
        AND candidate.footprint && evidence.location AND ST_Covers(candidate.footprint,evidence.location)
        AND NOT rockdev.discovery_object_is_product_quarantined(candidate.object_id)
        AND NOT rockdev.discovery_candidate_is_superseded(candidate.id)
      ORDER BY candidate.object_id,candidate.created_at DESC,candidate.id DESC LIMIT 65) candidate) candidates
    -- Canary cells judge the scanner; a ranker that learnt them would make that check meaningless.
    WHERE rockdev.current_physical_kind(evidence.kind)=$1 AND NOT rockdev.discovery_in_canary_cell(evidence.location) ORDER BY evidence.place_id LIMIT 4096`,[kind])).rows;
  const examples=[],unmatched=[];
  for(const row of rows){
    const group=partition(Number(row.x),Number(row.y)),items=row.items as {id:string;object_id:string;job_id:string;source_sha256:string;
      features:number[]|null;score:number;containing_places:number;relocated:boolean;linked_place:string|null}[];
    const candidate=items.length===1?items[0]:undefined;
    const aliases=row.aliases as string[];
    if(!candidate||candidate.containing_places!==1||candidate.relocated||row.retained_group!==group.group||!candidate.features||
      candidate.linked_place&&candidate.linked_place!==row.place_id&&!aliases?.includes(candidate.linked_place)){
      unmatched.push({placeId:row.place_id,recordRevision:Number(row.record_revision),evidenceSha256:row.evidence_sha256,
        evidence:row.support.evidence,location:row.location,spatialGroup:group.group,partition:group.partition,
        status:items.length===0?(row.assessed_jobs.length?'MISSING_DETECTION' as const:'WAITING_SOURCE' as const):'AMBIGUOUS_MATCH' as const,
        assessedScanJobIds:row.assessed_jobs.slice(0,1024),assessmentHistoryTruncated:row.assessed_jobs.length>1024});continue;
    }
    examples.push({id:discoveryUuid('core-learning:'+row.place_id+':'+row.evidence_sha256+':'+candidate.id),
      object_id:candidate.object_id,physical_place_id:row.place_id,candidate_id:candidate.id,source_sha256:candidate.source_sha256,
      feature_schema:'point-measurements-v2' as const,kind,presence:true,spatial_group:group.group,partition:group.partition,
      features:candidate.features,baseline_score:candidate.score,
      coreEvidence:{placeId:row.place_id,recordRevision:Number(row.record_revision),evidenceSha256:row.evidence_sha256,
        evidenceId:row.support.evidence.id,evidenceRevision:row.support.evidence.revision,scanJobId:candidate.job_id}});
  }
  return {examples,unmatched};
}
