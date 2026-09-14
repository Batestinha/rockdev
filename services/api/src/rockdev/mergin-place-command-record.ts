import { RockdevPlaceMerginCommandSchema } from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import { validatePlaceCommandPublication, type PlaceCommandPublicationInput } from "./mergin-place-command-transport.js";

export interface PlaceCommandRow {
  id:string;actor_user_id:string;container_place_id:string|null;boulder_id:string|null;place_kind:string;
  field_schema_version:string;source_project_id:string;source_feature_id:string;request:unknown;request_sha256:string;basis:unknown;basis_sha256:string;result:unknown;
  created_at:Date;event_id:string;status:string;revision:string;recorded_at:Date;lease_expired:boolean;
  source_project_version:string|null;failure_code:string|null;project_path:string;upstream_project_id:string;
  provider_namespace:string;mergin_username:string|null;parent_feature_id:string|null;
}

export const placeCommandSelect=`SELECT c.*,s.id AS event_id,s.status,s.revision,s.recorded_at,s.source_project_version,s.failure_code,
  s.lease_expires_at<=clock_timestamp() AS lease_expired,p.project_path,p.upstream_project_id,p.provider_namespace,a.mergin_username,
  rockdev.place_mergin_command_expected_result(c) AS result,
  coalesce((SELECT parent.source_feature_id FROM rockdev.development_place_containers parent
    WHERE parent.id=(c.basis->>'parentId')::uuid AND parent.source_project_id=c.source_project_id),
    (SELECT intent.source_feature_id FROM rockdev.field_projection_intents intent
      JOIN rockdev.field_projection_work work ON work.intent_id=intent.id
      WHERE intent.container_place_id=(c.basis->>'parentId')::uuid AND intent.target_project_id=c.source_project_id
        AND work.status IN ('MERGIN_COMMITTED','APPLIED') ORDER BY intent.enqueue_order DESC LIMIT 1)) AS parent_feature_id
  FROM rockdev.place_mergin_commands c JOIN rockdev.current_place_mergin_command_status s ON s.command_id=c.id
  JOIN rockdev.mergin_projects p ON p.id=c.source_project_id
  LEFT JOIN rockdev.mergin_account_projections a ON a.user_id=c.actor_user_id`;

/** Enabled command workers require the current ledger and its dedicated role before readiness. */
export async function assertMerginCommandDatabase(pool: DatabasePool): Promise<void> {
  const grants = {
    text: `SELECT current_user='rockdev_mergin_worker' AND bool_and(
      to_regclass(relation) IS NOT NULL
      AND has_table_privilege(current_user,to_regclass(relation),'SELECT')
      AND (NOT writable OR has_table_privilege(current_user,to_regclass(relation),'INSERT'))
      AND NOT has_table_privilege(current_user,to_regclass(relation),'UPDATE,DELETE,TRUNCATE')
    ) AS ready FROM (VALUES
      ('rockdev.place_mergin_commands',false),
      ('rockdev.current_place_mergin_command_status',false),
      ('rockdev.place_mergin_command_events',true),
      ('rockdev.place_mergin_command_receipts',true),
      ('rockdev.place_mergin_command_nonpublication_receipts',true)
    ) required(relation,writable)`,
    query_timeout: 15000,
  };
  const result = await pool.query<{ ready: boolean }>(grants);
  if (result.rows[0]?.ready !== true) throw new Error("Current Mergin command database is not ready");
  const schema = { text: `${placeCommandSelect} LIMIT 0`, query_timeout: 15000 };
  await pool.query(schema);
}

export function placeCommandPublicationInput(row:PlaceCommandRow):PlaceCommandPublicationInput {
  return validatePlaceCommandPublication({command:RockdevPlaceMerginCommandSchema.parse({schemaVersion:1,contract:"topomare.rockdev.place-mergin-command.v1",
    commandId:row.id,placeId:row.container_place_id??row.boulder_id,placeKind:row.place_kind,
    actor:{kind:"PLATFORM_USER",subject:row.actor_user_id},source:{projectId:row.source_project_id,featureId:row.source_feature_id,fieldSchemaVersion:row.field_schema_version},
    request:row.request,requestSha256:row.request_sha256,status:row.status,statusRevision:Number(row.revision),
    createdAt:row.created_at.toISOString(),statusAt:row.recorded_at.toISOString(),
    ...(row.failure_code===null?{}:{failureCode:row.failure_code}),...(row.source_project_version===null?{}:{sourceProjectVersion:Number(row.source_project_version)})}),
    basis:row.basis,basisSha256:row.basis_sha256,result:row.result,parentFeatureId:row.parent_feature_id});
}
