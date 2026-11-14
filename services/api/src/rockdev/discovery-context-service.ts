import { z } from "zod";
import { DiscoveryStoredObservationSchema, UuidSchema, type DiscoveryKind } from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { discoveryArtificialExclusions, discoveryGeology } from "./discovery-geology-service.js";
import { verifiedObservationGeology } from "./discovery-observation-geology.js";
import { discoveryUuid, type DiscoveryDatabase } from "./discovery-support.js";
import {polygonCandidateExclusions} from './discovery-polygon-policy.js';

// EXCEPT has the required NULL-equal identity semantics and cannot degenerate
// into a repeated full assessment scan when PostgreSQL underestimates the view.
// Compare keys before loading any geometry/JSON, including in an empty batch.
// Use the transactional key projection: index-only scans of full assessments
// can otherwise read hundreds of MB of evidence when heap visibility is cold.
const assessed=`SELECT candidate_id,observation_id,context_epoch FROM rockdev.discovery_context_assessment_keys
  WHERE context_epoch=(SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1)`;
const Options=z.object({limit:z.number().int().min(1).max(200).default(50),objectIds:z.array(UuidSchema).min(1).max(200).optional()}).strict();
type Target={candidate_id:string;object_id:string;observation_id:string|null;actor_user_id:string|null;observation:unknown;
  context_epoch:string;kind:DiscoveryKind;location:unknown;footprint:unknown;native_crs:string|null;payload:{sourceFace?:unknown;base?:unknown;reviewFlags?:string[];exclusionReasons?:string[]}};

/** Admission is read-only: no epoch, receipt, source download or worker job is created. */
// The EXCEPT hashes every current context key (about 41k rows). At the default 4 MB work_mem it spilled
// 3-6 MB of temporary files on every probe: the heavy-work scheduler asks about once a minute, which was
// about 35 GB a day of SSD writes for a yes/no answer (2026-11-10). The key set is a few MB, so give these
// statements room in memory. SET LOCAL only lasts for the caller's transaction.
const CONTEXT_KEYS_WORK_MEM="SET LOCAL work_mem='32MB'";

/** Call inside a transaction (discoveryTransaction), so SET LOCAL can raise work_mem for the probe only. */
export async function pendingDiscoveryContextRefresh(db:DiscoveryDatabase):Promise<boolean> {
  await db.query(CONTEXT_KEYS_WORK_MEM);
  return (await db.query<{pending:boolean}>(`SELECT EXISTS(
    SELECT candidate_id,observation_id,context_epoch FROM rockdev.discovery_context_target_ids
    EXCEPT ${assessed}) pending`)).rows[0]!.pending;
}

/** Call inside the caller's transaction. Source activation triggers take the
 * exclusive counterpart of this lock, so one epoch binds a consistent source
 * state throughout the bounded batch. A newer observation/candidate simply
 * prevents this immutable assessment from becoming the effective one. */
export async function refreshDiscoveryContexts(client:PoolClient,raw:{limit?:number;objectIds?:string[]}={}) {
  const options=Options.parse(raw);
  await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('rockdev:discovery-context-sources',0))");
  await client.query(CONTEXT_KEYS_WORK_MEM);
  const epoch=(await client.query<{epoch:string}>("SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1")).rows[0]!.epoch;
  const rows=await client.query<Target>(`WITH missing AS MATERIALIZED (
    SELECT candidate_id,observation_id,context_epoch FROM rockdev.discovery_context_target_ids
    WHERE ($1::uuid[] IS NULL OR object_id=ANY($1)) EXCEPT ${assessed}
  ), pending AS MATERIALIZED (
    SELECT missing.*,proposal.object_id FROM missing
    JOIN rockdev.discovery_candidates proposal ON proposal.id=missing.candidate_id
    ORDER BY proposal.object_id LIMIT $2
  ) SELECT target.*,rockdev.current_physical_kind(coalesce(o.observation->>'kind',proposal.kind)) kind,proposal.payload,
    o.actor_user_id,o.observation,ST_AsGeoJSON(proposal.location)::jsonb location,
    ST_AsGeoJSON(proposal.footprint)::jsonb footprint,j.payload#>>'{terrain,source,nativeCrs}' native_crs
    FROM pending target JOIN rockdev.discovery_candidates proposal ON proposal.id=target.candidate_id
    JOIN rockdev.discovery_jobs j ON j.id=proposal.job_id
    LEFT JOIN rockdev.discovery_observations o ON o.id=target.observation_id
    ORDER BY target.object_id`,[options.objectIds??null,options.limit]);
  if(!rows.rows.length)return {refreshed:0,contextEpoch:epoch};
  const sources=(await client.query<{source_kind:string;snapshot_id:string;source_sha256:string}>(`SELECT 'GEOLOGY' source_kind,snapshot_id,source_sha256
    FROM rockdev.geology_snapshots WHERE active UNION ALL SELECT 'GEOGRAPHIC',snapshot_id,source_sha256 FROM rockdev.geographic_search_snapshots WHERE active
    UNION ALL SELECT 'ROAD_CORRIDOR',packet_sha256,source_sha256 FROM rockdev.discovery_current_road_corridor_packets
    ORDER BY source_kind,snapshot_id LIMIT 1001`)).rows;
  const sourceState={contextEpoch:epoch,snapshots:sources.slice(0,1000),truncated:sources.length>1000};
  let refreshed=0;
  for(const row of rows.rows) {
    const observation=row.observation_id?DiscoveryStoredObservationSchema.parse(row.observation):undefined;
    const observedGeology=observation&&observation.method!=="PLACE_STAGE"&&observation.method!=="CATALOG_SOURCE"?await verifiedObservationGeology(client,row.actor_user_id!,observation):undefined;
    const footprint=observation?.footprint??row.footprint,sourceFace=row.payload.sourceFace??null,base=row.payload.base??null;
    const location=observation?.location??row.location;
    const geology=await discoveryGeology(client,row.kind==="BOULDER"?footprint:sourceFace??footprint,row.kind,observedGeology);
    const exclusions=await discoveryArtificialExclusions(client,footprint,row.kind,sourceFace,base,location,{allowInferred:observation?.presence!=="PRESENT"});
    if(row.native_crs)exclusions.push(...await polygonCandidateExclusions(client,sourceFace??footprint,row.native_crs));

    // Source/context refresh cannot clear unresolved geometry or other physical
    // exclusions already established by native inference.
    const retained=(row.payload.exclusionReasons??[]).filter(reason=>!reason.startsWith("ARTIFICIAL_")&&!reason.startsWith("ROAD_CORRIDOR_")&&!reason.startsWith("VISUAL_SURFACE_REVIEW_")&&!reason.startsWith("EXPLICIT_AREA_EXCLUSION:")&&!reason.startsWith('SCAN_POLICY_GEOLOGY:'));
    if(row.payload.reviewFlags?.includes("OBJECT_EXTENT_UNRESOLVED"))retained.push("OBJECT_EXTENT_UNRESOLVED");
    const reasons=[...new Set([...retained,...exclusions])].slice(0,64);
    const id=discoveryUuid(`discovery-context:${row.candidate_id}:${row.observation_id??"unreviewed"}:${epoch}`);
    const result=await client.query(`INSERT INTO rockdev.discovery_context_assessments(id,object_id,candidate_id,observation_id,context_epoch,
      kind,geology,geological_gate,exclusion_reasons,excluded,score_adjustment,source_state)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,[id,row.object_id,row.candidate_id,row.observation_id,epoch,
        row.kind,JSON.stringify(geology.assessment),JSON.stringify(geology.gate),reasons,reasons.length>0,
        geology.rankingAdjustment,JSON.stringify(sourceState)]);
    refreshed+=result.rowCount??0;
  }
  return {refreshed,contextEpoch:epoch};
}
