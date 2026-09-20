import { DiscoveryScanPayloadSchema } from "@topomare/rockdev-contracts";
import { discoveryDigest,discoveryUuid,type DiscoveryDatabase } from "./discovery-support.js";
import { discoveryScanConfiguration } from "./discovery-scan-policy.js";
import {hasDynamicPriorityRules,refreshCellPriority} from './discovery-priority-service.js';

const currentHumanFind=`(NOT (j.payload->'configuration' ? 'humanFindBoulderId') OR EXISTS(
  SELECT 1 FROM rockdev.boulders b WHERE b.id::text=j.payload->'configuration'->>'humanFindBoulderId'
    AND b.geometry_revision::text=j.payload->'configuration'->>'humanFindGeometryRevision' AND b.tombstoned_at IS NULL))`;

const desiredSql=`WITH active AS (
  SELECT DISTINCT ON(a.modality) a.id,a.modality,m.artifact FROM rockdev.discovery_model_activations a
  LEFT JOIN rockdev.discovery_models m ON m.model_sha256=a.model_sha256 ORDER BY a.modality,a.created_at DESC,a.id DESC
), desired AS (
  SELECT j.*,CASE WHEN j.payload ? 'terrain' THEN
    coalesce((SELECT jsonb_build_object('lidar',artifact) FROM active WHERE modality='LIDAR' AND artifact IS NOT NULL),'{}'::jsonb)
    ELSE coalesce((SELECT jsonb_build_object('visual',artifact) FROM active WHERE modality='VISUAL' AND artifact IS NOT NULL),'{}'::jsonb) END desired_models,
    coalesce((SELECT id::text FROM active WHERE modality=CASE WHEN j.payload ? 'terrain' THEN 'LIDAR' ELSE 'VISUAL' END),'bootstrap') model_revision
  FROM rockdev.discovery_jobs j WHERE NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) AND j.kind='SCAN' AND j.state<>'NO_DATA' AND ${currentHumanFind}
), scans AS (
  SELECT j.*,j.payload||jsonb_build_object('models',j.desired_models,'configuration',
    coalesce(j.payload->'configuration','{}'::jsonb)||$1::jsonb||jsonb_build_object('modelRevision',model_revision)) desired_payload FROM desired j
)`;
export async function discoveryModelRevision(db:DiscoveryDatabase,modality:"LIDAR"|"VISUAL") {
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
      const core=(payload.terrain??payload.imagery)?.cell.bounds;
      if(core)await refreshCellPriority(db,Math.floor(core[0]/512),Math.floor(core[1]/512));
    }
  }
  return rows.rows.length;
}
