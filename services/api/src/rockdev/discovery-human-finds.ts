import { type DiscoverySourceRegistration } from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { discoveryUuid,type DiscoveryDatabase } from "./discovery-support.js";
const eligible=`FROM rockdev.boulders b JOIN rockdev.discovery_sources s ON ST_Covers(s.geography,b.location)
  JOIN rockdev.national_processing_control control ON control.territory=s.territory
  WHERE s.modality='LIDAR' AND ((SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton)<>'POINT_CLOUD_V1' OR s.manifest->>'format'='LAS_LAZ') AND b.place_epoch=2 AND b.location IS NOT NULL AND b.tombstoned_at IS NULL AND NOT control.paused
    AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_human_find_sources processed
      WHERE processed.boulder_id=b.id AND processed.geometry_revision=b.geometry_revision AND processed.source_sha256=s.manifest_sha256)`;
export async function pendingHumanFindSources(db:DiscoveryDatabase) {
  return (await db.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 ${eligible}) pending`)).rows[0]!.pending;
}
export type HumanFindScanCause={boulderId:string;geometryRevision:number};
export async function queueHumanFindSources(c:PoolClient,register:(input:DiscoverySourceRegistration,client:PoolClient,cause:HumanFindScanCause)=>Promise<unknown>) {
  const rows=await c.query<{boulder_id:string;geometry_revision:number;manifest_sha256:string;manifest:DiscoverySourceRegistration["source"];
    territory:DiscoverySourceRegistration["territory"];modality:DiscoverySourceRegistration["modality"];geography:DiscoverySourceRegistration["geography"]}>(`
    SELECT b.id boulder_id,b.geometry_revision,s.manifest_sha256,s.manifest,s.territory,s.modality,
      ST_AsGeoJSON(ST_Envelope(ST_Intersection(s.geography,ST_Buffer(b.location::geography,100)::geometry)))::jsonb geography
    ${eligible} ORDER BY b.updated_at DESC,b.id,s.manifest_sha256 LIMIT 8`);
  for(const row of rows.rows) {
    const objectId=discoveryUuid(`human-boulder:${row.boulder_id}`);
    await c.query(`INSERT INTO rockdev.discovery_objects(id,boulder_id,initial_kind,location,footprint)
      SELECT $1,b.id,'BOULDER',b.location,ST_Buffer(b.location::geography,2)::geometry FROM rockdev.boulders b
      WHERE b.id=$2 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_reviewed_objects WHERE place_id=b.id AND place_kind='BOULDER') AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_boulder_links WHERE boulder_id=b.id)
      ON CONFLICT DO NOTHING`,[objectId,row.boulder_id]);
    const retained=(await c.query<{id:string}>(`SELECT object_id id FROM rockdev.discovery_reviewed_objects WHERE place_id=$1 AND place_kind='BOULDER'
      UNION ALL SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1
      UNION ALL SELECT object_id id FROM rockdev.discovery_boulder_links WHERE boulder_id=$1 LIMIT 1`,[row.boulder_id])).rows[0]!;
    await register({source:row.manifest,territory:row.territory,modality:row.modality,geography:row.geography,priority:90},c,
      {boulderId:row.boulder_id,geometryRevision:Number(row.geometry_revision)});
    await c.query(`INSERT INTO rockdev.discovery_human_find_sources(boulder_id,geometry_revision,source_sha256,object_id)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[row.boulder_id,row.geometry_revision,row.manifest_sha256,retained.id]);
  }
  return rows.rows.length;
}
