import { DiscoveryScanPayloadSchema } from "@topomare/rockdev-contracts";
import { discoveryDigest,discoveryUuid,type DiscoveryDatabase } from "./discovery-support.js";
import { discoveryScanConfiguration } from "./discovery-scan-policy.js";
import {hasDynamicPriorityRules,refreshCellPriority} from './discovery-priority-service.js';

const currentHumanFind=`(NOT (j.payload->'configuration' ? 'humanFindBoulderId') OR EXISTS(
  SELECT 1 FROM rockdev.boulders b WHERE b.id::text=j.payload->'configuration'->>'humanFindBoulderId'
    AND b.geometry_revision::text=j.payload->'configuration'->>'humanFindGeometryRevision' AND b.tombstoned_at IS NULL))`;

const desiredSql=`WITH active AS (
  SELECT DISTINCT ON(a.modality) a.id,a.modality,m.artifact FROM rockdev.discovery_model_activations a
  LEFT JOIN rockdev.discovery_models m ON m.model_sha256=a.model_sha256 WHERE a.modality='LIDAR' ORDER BY a.modality,a.created_at DESC,a.id DESC
), desired AS (
  SELECT j.*,coalesce((SELECT jsonb_build_object('lidar',artifact) FROM active WHERE artifact IS NOT NULL),'{}'::jsonb) desired_models,
    coalesce((SELECT id::text FROM active),'bootstrap') model_revision
  FROM rockdev.discovery_jobs j WHERE NOT rockdev.scanning_manual_only() AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) AND j.kind='SCAN' AND j.payload ? 'terrain' AND NOT (j.payload ? 'imagery') AND j.payload->'terrain' ? 'scanPolicyMask' AND j.state<>'NO_DATA' AND ${currentHumanFind}
), scans AS (
  SELECT j.*,j.payload||jsonb_build_object('models',j.desired_models,'configuration',
    coalesce(j.payload->'configuration','{}'::jsonb)||$1::jsonb||jsonb_build_object('modelRevision',model_revision)) desired_payload FROM desired j
)`;
/** A human find adds no evidence of its own: any scan of the same cell, source
 * and scanner revision serves it through the post-scan place match. Keep one
 * scan per cell (finished, then live, then the selection's own, then the most
 * advanced) and cancel the human-find duplicates nobody is running. */
export const coveredHumanFindSql=`WITH scans AS (
  SELECT j.id,j.state,j.lease_until,j.queued_at,(j.payload->'configuration' ? 'humanFindBoulderId') human,
    j.payload#>'{terrain,cell,bounds}' cell,j.payload#>>'{terrain,sourceManifestSha256}' manifest,
    j.payload#>>'{configuration,scannerRevision}' scanner,
    coalesce((j.runtime_progress->>'completedSteps')::numeric/nullif((j.runtime_progress->>'totalSteps')::numeric,0),0) progress
  FROM rockdev.discovery_jobs j WHERE j.kind='SCAN' AND j.state IN ('COMPLETED','NO_DATA','QUEUED','RUNNING')
    AND j.payload#>>'{terrain,source,format}'='LAS_LAZ'
), targets AS (SELECT DISTINCT cell,manifest,scanner FROM scans WHERE human AND state IN ('QUEUED','RUNNING')
), ranked AS (
  SELECT s.id,s.human,row_number() OVER (PARTITION BY s.cell,s.manifest,s.scanner ORDER BY (s.state IN ('COMPLETED','NO_DATA')) DESC,
    (s.state='RUNNING' AND s.lease_until>=clock_timestamp()) DESC,s.human,s.progress DESC,s.queued_at,s.id) position
  FROM scans s JOIN targets t ON t.cell=s.cell AND t.manifest=s.manifest AND t.scanner IS NOT DISTINCT FROM s.scanner
)
UPDATE rockdev.discovery_jobs j SET state='CANCELLED',failure_code='covered_by_cell_scan',lease_id=NULL,lease_until=NULL
FROM ranked r WHERE j.id=r.id AND r.position>1 AND r.human AND j.state IN ('QUEUED','RUNNING')
  AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())`;
export async function discoveryModelRevision(db:DiscoveryDatabase,modality:"LIDAR") {
  return (await db.query<{id:string}>("SELECT id FROM rockdev.discovery_model_activations WHERE modality=$1 ORDER BY created_at DESC,id DESC LIMIT 1",[modality])).rows[0]?.id??"bootstrap";
}
export async function pendingDiscoveryReconciliation(db:DiscoveryDatabase) {
  const result=await db.query<{pending:boolean}>(`${desiredSql} SELECT EXISTS(SELECT 1 FROM scans j
    WHERE j.payload<>j.desired_payload AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_jobs n WHERE n.kind='SCAN' AND n.payload=j.desired_payload)) pending`,[JSON.stringify(discoveryScanConfiguration)]);
  return result.rows[0]!.pending;
}
export async function reconcileDiscoveryScans(db:DiscoveryDatabase) {
  await db.query(`UPDATE rockdev.discovery_jobs j SET state='CANCELLED',failure_code='human_find_changed',lease_id=NULL,lease_until=NULL
    WHERE j.kind='SCAN' AND j.state IN ('QUEUED','RUNNING') AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp()) AND NOT ${currentHumanFind}`);
  await db.query(coveredHumanFindSql);
  await db.query(`${desiredSql} UPDATE rockdev.discovery_jobs j SET state='CANCELLED',failure_code='model_evidence_changed',lease_id=NULL,lease_until=NULL
    FROM scans s WHERE j.id=s.id AND j.state IN ('QUEUED','RUNNING') AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp()) AND s.payload<>s.desired_payload`,[JSON.stringify(discoveryScanConfiguration)]);
  const rows=await db.query<{desired_payload:unknown;territory:string;priority:number}>(`${desiredSql}
    SELECT DISTINCT ON(j.desired_payload) j.desired_payload,j.territory,j.priority FROM scans j
    WHERE j.payload<>j.desired_payload
      AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_jobs n WHERE n.kind='SCAN' AND n.payload=j.desired_payload)
    ORDER BY j.desired_payload,j.priority DESC LIMIT 32`,[JSON.stringify(discoveryScanConfiguration)]);
  const refreshPriority=rows.rows.length>0&&await hasDynamicPriorityRules(db);
  for(const row of rows.rows) {
    const payload=DiscoveryScanPayloadSchema.parse(row.desired_payload),sha=discoveryDigest({kind:"SCAN",payload});
    await db.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
      VALUES($1,$2,'SCAN',$3,$2,$4,$5) ON CONFLICT DO NOTHING`,[discoveryUuid(sha),sha,JSON.stringify(payload),row.territory,row.priority]);
    if(refreshPriority&&row.territory==='MAINLAND'){
      const core=payload.terrain?.cell.bounds;
      if(core)await refreshCellPriority(db,Math.floor(core[0]/512),Math.floor(core[1]/512));
    }
  }
  return rows.rows.length;
}
