import { createHash } from "node:crypto";
import { canonicalJson } from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { TerminalPublicationError } from "./mergin-offline-publisher.js";
import type { PlaceCommandPublicationInput } from "./mergin-place-command-transport.js";

const terminal=(code:string,message:string):never=>{throw new TerminalPublicationError(code,message);};

/** Caller holds the shared spatial mutation lock and the project's publication lock. */
export async function recheckPlaceCommandSource(client:PoolClient,input:PlaceCommandPublicationInput):Promise<string> {
  const {command}=input,boulder=input.basis.kind==="BOULDER";
  const current=await client.query<{allowed:boolean}>("SELECT rockdev.lock_place_command_source($1,$2,$3) AS allowed",
    [command.source.projectId,command.actor.subject,command.request.expectedSourceProjectVersion]);
  if(!current.rows[0]?.allowed)terminal("mergin_source_unavailable","Current accepted source, membership or source version changed");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`rockdev:place-mergin-command:${command.placeId}`]);
  const basis=(await client.query<{basis:unknown}>(`SELECT CASE WHEN source_kind='MERGIN' AND tombstoned_at IS NULL
    ${boulder?"AND place_epoch=2 AND archived_at IS NULL":""}
    THEN rockdev.place_mergin_command_basis($2,$3) ELSE NULL END AS basis
    FROM rockdev.${boulder?"boulders":"development_place_containers"} WHERE id=$1 FOR UPDATE`,
    [command.placeId,boulder?null:command.placeId,boulder?command.placeId:null])).rows[0]?.basis;
  if(basis===undefined||basis===null||createHash("sha256").update(canonicalJson(basis)).digest("hex")!==input.basisSha256) {
    terminal("command_basis_stale","Canonical source or revisions changed since command admission");
  }
  const request=command.request;
  if(request.operation==="CONTAINER_GEOMETRY"||request.operation==="BOULDER_POSITION") {
    const blocked=(await client.query<{blocked:boolean}>("SELECT rockdev.v2_place_has_blocked_ancestor($1) AS blocked",
      [request.operation==="CONTAINER_GEOMETRY"?command.placeId:input.basis.parentId])).rows[0]?.blocked;
    if(blocked!==false)terminal("blocked_ancestor","Place ancestry no longer allows geometry changes");
  }
  if(request.operation==="CONTAINER_GEOMETRY") {
    const coverage=await client.query<{count:number;covers:boolean}>(`WITH RECURSIVE hierarchy(id,depth) AS (
      SELECT $1::uuid,0 UNION ALL SELECT c.id,h.depth+1 FROM rockdev.development_place_containers c JOIN hierarchy h ON c.parent_id=h.id
      WHERE c.tombstoned_at IS NULL AND h.depth<32), descendants AS MATERIALIZED(SELECT id FROM hierarchy LIMIT 5001),
      locations AS MATERIALIZED(SELECT b.location FROM rockdev.boulders b WHERE b.place_epoch=2 AND b.parent_place_id IN(SELECT id FROM descendants)
        AND b.tombstoned_at IS NULL AND b.archived_at IS NULL AND b.location IS NOT NULL LIMIT 5001)
      SELECT ((SELECT count(*) FROM descendants)+(SELECT count(*) FROM locations))::int AS count,
        coalesce((SELECT bool_and(ST_Covers(rockdev.place_command_geometry($2,'Polygon'),location)) FROM locations),true)
        AND ST_Covers(rockdev.place_command_geometry($2,'Polygon'),rockdev.place_command_geometry($3,'Point')) AS covers`,
      [command.placeId,request.footprint,request.labelPoint]);
    const row=coverage.rows[0];
    if(!row||row.count>5000)terminal("geometry_scope_too_large","Current geometry scope exceeds its complete validation bound");
    if(!row!.covers)terminal("invalid_geometry","Requested footprint no longer covers current descendants");
  }
  const account=await client.query<{mergin_username:string}>("SELECT mergin_username FROM rockdev.mergin_account_projections WHERE user_id=$1 AND active",[command.actor.subject]);
  if(account.rows.length!==1)terminal("mergin_source_unavailable","Native command actor is no longer available");
  return account.rows[0]!.mergin_username;
}

export async function hasCurrentPlaceCommandAssignment(client:PoolClient,input:PlaceCommandPublicationInput):Promise<boolean> {
  const {command}=input;
  const assigned=await client.query(`SELECT id FROM rockdev.place_field_assignments_v2
    WHERE coalesce(container_place_id,boulder_id)=$1 AND actor_user_id=$2 AND project_id=$3 AND source_feature_id=$4
      AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp()) LIMIT 1 FOR SHARE`,
    [command.placeId,command.actor.subject,command.source.projectId,command.source.featureId]);
  return assigned.rows.length===1;
}

export function placeCommandPermissionAllowed(input:PlaceCommandPublicationInput,p:{view:boolean;curate:boolean;transition:boolean;position:boolean},assigned:boolean):boolean {
  const op=input.command.request.operation;
  return p.view&&!(op==="RENAME"&&!p.curate&&!assigned)&&!(op==="LIFECYCLE"&&!p.transition)&&!(op==="CONTAINER_GEOMETRY"&&!p.curate)&&
    !(op==="BOULDER_POSITION"&&(!p.position||(input.basis.kind==="BOULDER"&&input.basis.location!==null&&!p.curate)));
}
