import type {PoolClient} from 'pg';
import type {DiscoverySourceRegistrationSchema} from '@topomare/rockdev-contracts';
import type {z} from 'zod';

type Registration=z.input<typeof DiscoverySourceRegistrationSchema>;
type Target={source_sha256:string;manifest:Registration['source'];modality:Registration['modality'];territory:Registration['territory'];
  geography:Registration['geography'];priority:number;snapshot_id:string};

export async function pendingSettlementRescan(client:Pick<PoolClient,'query'>) {
  if((await client.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL OR rockdev.scanning_manual_only()')).rowCount)return false;
  const result=await client.query(`SELECT 1 FROM rockdev.discovery_sources source
    JOIN rockdev.geographic_search_snapshots snapshot ON snapshot.active
    WHERE source.modality='LIDAR' AND (EXISTS(SELECT 1 FROM rockdev.discovery_exclusion_features f WHERE f.snapshot_id=snapshot.snapshot_id
      AND f.kind='SETTLEMENT' AND f.properties->>'verifiedFootprint'='true' AND ST_Intersects(f.geometry,source.geography))
      OR EXISTS(SELECT 1 FROM rockdev.discovery_settlement_rescans previous
        WHERE previous.source_sha256=source.manifest_sha256 AND previous.snapshot_id<>snapshot.snapshot_id))
      AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_settlement_rescans done
        WHERE done.snapshot_id=snapshot.snapshot_id AND done.source_sha256=source.manifest_sha256) LIMIT 1`);
  return (result.rowCount??result.rows.length)>0;
}

/** A bounded batch: one source per scheduler pass, idempotent across workers. */
export async function queueSettlementRescan(client:Pick<PoolClient,'query'>,register:(input:Registration)=>Promise<unknown>) {
  if((await client.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL OR rockdev.scanning_manual_only()')).rowCount)return false;
  const result=await client.query<Target>(`WITH target AS (
    SELECT source.manifest_sha256 source_sha256,source.manifest,source.modality,source.territory,
      ST_AsGeoJSON(source.geography)::jsonb geography,
      coalesce((SELECT max(job.priority) FROM rockdev.discovery_jobs job WHERE job.kind='SCAN'
        AND coalesce(job.payload->'terrain'->>'sourceManifestSha256',job.payload->'imagery'->>'sourceManifestSha256')=source.manifest_sha256),0) priority,
      snapshot.snapshot_id FROM rockdev.discovery_sources source
    JOIN rockdev.geographic_search_snapshots snapshot ON snapshot.active
    WHERE source.modality='LIDAR' AND (EXISTS(SELECT 1 FROM rockdev.discovery_exclusion_features f WHERE f.snapshot_id=snapshot.snapshot_id
      AND f.kind='SETTLEMENT' AND f.properties->>'verifiedFootprint'='true' AND ST_Intersects(f.geometry,source.geography))
      OR EXISTS(SELECT 1 FROM rockdev.discovery_settlement_rescans previous
        WHERE previous.source_sha256=source.manifest_sha256 AND previous.snapshot_id<>snapshot.snapshot_id))
      AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_settlement_rescans done
        WHERE done.snapshot_id=snapshot.snapshot_id AND done.source_sha256=source.manifest_sha256)
    ORDER BY source.manifest_sha256 LIMIT 1
  ) SELECT * FROM target`);
  const target=result.rows[0];if(!target)return false;
  const lock=await client.query<{locked:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) locked",
    [`settlement-rescan:${target.snapshot_id}:${target.source_sha256}`]);
  if(lock.rows[0]?.locked===false)return false;
  // Source registration pins one immutable snapshot and retries if the
  // importer publishes a replacement while this bounded batch runs.
  const active=await client.query<{snapshot_id:string}>(
    'SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active LIMIT 1');
  if(active.rows[0]?.snapshot_id!==target.snapshot_id)return false;
  // Record old unleased work before registration: registration creates the
  // replacement jobs in this same transaction.
  const previous=await client.query<{id:string}>(`SELECT id FROM rockdev.discovery_jobs
    WHERE kind='SCAN' AND state IN ('QUEUED','SKIPPED','RUNNING') AND (lease_until IS NULL OR lease_until<clock_timestamp())
      AND coalesce(payload->'terrain'->>'sourceManifestSha256',payload->'imagery'->>'sourceManifestSha256')=$1`,[target.source_sha256]);
  await register({source:target.manifest,modality:target.modality,territory:target.territory,
    geography:target.geography,priority:target.priority});
  if(previous.rows.length)await client.query(`UPDATE rockdev.discovery_jobs SET state='CANCELLED',lease_id=NULL,lease_until=NULL,
      failure_code='SUPERSEDED_SETTLEMENT_MASK' WHERE id=ANY($1::uuid[]) AND state IN ('QUEUED','SKIPPED','RUNNING')
        AND (lease_until IS NULL OR lease_until<clock_timestamp())`,[previous.rows.map(row=>row.id)]);
  const stillActive=await client.query<{snapshot_id:string}>(
    'SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active LIMIT 1');
  if(stillActive.rows[0]?.snapshot_id!==target.snapshot_id)throw new Error('Mapped settlement snapshot changed during rescan; retry');
  await client.query('INSERT INTO rockdev.discovery_settlement_rescans(snapshot_id,source_sha256) VALUES($1,$2) ON CONFLICT DO NOTHING',
    [target.snapshot_id,target.source_sha256]);
  return true;
}
