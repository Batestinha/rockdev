import { z } from "zod";
import { DiscoveryStoredObservationSchema, UuidSchema, type DiscoveryKind } from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { discoveryArtificialExclusions, discoveryGeology } from "./discovery-geology-service.js";
import { verifiedObservationGeology } from "./discovery-observation-geology.js";
import { discoveryUuid, type DiscoveryDatabase } from "./discovery-support.js";
import {polygonCandidateExclusions} from './discovery-polygon-policy.js';

const missing=`NOT EXISTS(SELECT 1 FROM rockdev.discovery_context_assessments assessed
  WHERE assessed.candidate_id=target.candidate_id AND assessed.observation_id IS NOT DISTINCT FROM target.observation_id
    AND assessed.context_epoch=target.context_epoch)`;
const Options=z.object({limit:z.number().int().min(1).max(200).default(50),objectIds:z.array(UuidSchema).min(1).max(200).optional()}).strict();
type Target={candidate_id:string;object_id:string;observation_id:string|null;actor_user_id:string|null;observation:unknown;
  context_epoch:string;kind:DiscoveryKind;location:unknown;footprint:unknown;native_crs:string|null;payload:{sourceFace?:unknown;base?:unknown;reviewFlags?:string[];exclusionReasons?:string[]}};

/** Admission is read-only: no epoch, receipt, source download or worker job is created. */
export async function pendingDiscoveryContextRefresh(db:DiscoveryDatabase):Promise<boolean> {
  return (await db.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.discovery_context_targets target WHERE ${missing}) pending`)).rows[0]!.pending;
}

/** Call inside the caller's transaction. Source activation triggers take the
 * exclusive counterpart of this lock, so one epoch binds a consistent source
 * state throughout the bounded batch. A newer observation/candidate simply
 * prevents this immutable assessment from becoming the effective one. */
export async function refreshDiscoveryContexts(client:PoolClient,raw:{limit?:number;objectIds?:string[]}={}) {
  const options=Options.parse(raw);
  await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('rockdev:discovery-context-sources',0))");
  const epoch=(await client.query<{epoch:string}>("SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1")).rows[0]!.epoch;
  const rows=await client.query<Target>(`SELECT target.*,ST_AsGeoJSON(target.location)::jsonb location,
    ST_AsGeoJSON(target.footprint)::jsonb footprint,j.payload#>>'{terrain,source,nativeCrs}' native_crs
    FROM rockdev.discovery_context_targets target JOIN rockdev.discovery_candidates proposal ON proposal.id=target.candidate_id
    JOIN rockdev.discovery_jobs j ON j.id=proposal.job_id
    WHERE ($1::uuid[] IS NULL OR target.object_id=ANY($1)) AND ${missing}
    ORDER BY target.object_id LIMIT $2`,[options.objectIds??null,options.limit]);
  if(!rows.rows.length)return {refreshed:0,contextEpoch:epoch};
  const sources=(await client.query<{source_kind:string;snapshot_id:string;source_sha256:string}>(`SELECT 'GEOLOGY' source_kind,snapshot_id,source_sha256
    FROM rockdev.geology_snapshots WHERE active UNION ALL SELECT 'GEOGRAPHIC',snapshot_id,source_sha256 FROM rockdev.geographic_search_snapshots WHERE active
    UNION ALL SELECT 'ROAD_CORRIDOR',packet_sha256,source_sha256 FROM rockdev.discovery_current_road_corridor_packets
    ORDER BY source_kind,snapshot_id LIMIT 1001`)).rows;
  const sourceState={contextEpoch:epoch,snapshots:sources.slice(0,1000),truncated:sources.length>1000};
  let refreshed=0;
  for(const row of rows.rows) {
    const observation=row.observation_id?DiscoveryStoredObservationSchema.parse(row.observation):undefined;
    const observedGeology=observation&&observation.method!=="PLACE_STAGE"?await verifiedObservationGeology(client,row.actor_user_id!,observation):undefined;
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
