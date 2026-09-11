import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { canonicalJson, IsoDateTimeSchema, RockdevPlaceMerginCommandSchema, Sha256Schema, UuidSchema } from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import { merginProjectPublishLock, PublicationCommitUncertainError, TerminalPublicationError } from "./mergin-offline-publisher.js";
import { hasUnresolvedPlaceCommand } from "./mergin-publication-guards.js";
import { placeCommandMarkerBytes, validatePlaceCommandPublication, type MerginPlaceCommandTransport,
  type PlaceCommandPublication, type PlaceCommandPublicationInput } from "./mergin-place-command-transport.js";

const PermissionsSchema=z.object({view:z.boolean(),curate:z.boolean(),transition:z.boolean(),position:z.boolean()}).strict();
export const PlaceCommandPublicationAuthoritySchema=z.object({
  commandId:UuidSchema,actorUserId:UuidSchema,projectId:z.string().min(1).max(255),requestSha256:Sha256Schema,basisSha256:Sha256Schema,
  decisionId:UuidSchema,issuedAt:IsoDateTimeSchema,expiresAt:IsoDateTimeSchema,permissions:PermissionsSchema,
  credential:z.object({leaseId:UuidSchema,actorUserId:UuidSchema,projectId:z.string().min(1).max(255),
    login:z.string().min(1).max(255),password:z.string().min(32).max(4096),expiresAt:IsoDateTimeSchema}).strict(),
}).strict();
export type PlaceCommandPublicationAuthority=z.infer<typeof PlaceCommandPublicationAuthoritySchema>;
/** Must use the dedicated Platform command boundary, never a browser credential or the offline-sync lease purpose. */
export interface PlaceCommandExecutionAuthority {
  authorizePublication(input:PlaceCommandPublicationInput,signal:AbortSignal):Promise<PlaceCommandPublicationAuthority>;
}
export class PlaceCommandExecutionDenied extends Error {}
export type PlaceCommandPublisherResult={status:"IDLE"}|{status:"PUBLISHED";commandId:string;projectVersion:number}|
  {status:"RETRY"|"QUARANTINED"|"FAILED";commandId:string;failureCode:string};
interface Row {
  id:string;actor_user_id:string;container_place_id:string|null;boulder_id:string|null;place_kind:string;
  source_project_id:string;source_feature_id:string;request:unknown;request_sha256:string;basis:unknown;basis_sha256:string;result:unknown;
  created_at:Date;event_id:string;status:string;revision:string;recorded_at:Date;lease_expired:boolean;
  source_project_version:string|null;failure_code:string|null;project_path:string;upstream_project_id:string;
  parent_feature_id:string|null;
}
const hash=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const terminal=(code:string,message:string):never=>{throw new TerminalPublicationError(code,message);};
const select=`SELECT c.*,s.id AS event_id,s.status,s.revision,s.recorded_at,s.source_project_version,s.failure_code,
  s.lease_expires_at<=clock_timestamp() AS lease_expired,p.project_path,p.upstream_project_id,
  rockdev.place_mergin_command_expected_result(c) AS result,
  coalesce((SELECT parent.source_feature_id FROM rockdev.development_place_containers parent
    WHERE parent.id=(c.basis->>'parentId')::uuid AND parent.source_project_id=c.source_project_id),
    (SELECT intent.source_feature_id FROM rockdev.field_projection_intents intent
      JOIN rockdev.field_projection_work work ON work.intent_id=intent.id
      WHERE intent.container_place_id=(c.basis->>'parentId')::uuid AND intent.target_project_id=c.source_project_id
        AND work.status IN ('MERGIN_COMMITTED','APPLIED') ORDER BY intent.enqueue_order DESC LIMIT 1)) AS parent_feature_id
  FROM rockdev.place_mergin_commands c JOIN rockdev.current_place_mergin_command_status s ON s.command_id=c.id
  JOIN rockdev.mergin_projects p ON p.id=c.source_project_id`;

/** Durable command execution. Canonical places change only in the separate intake transaction. */
export class MerginPlaceCommandPublisherService {
  private readonly options:{workerInstanceId:string;recoverySeconds:number;authorityTimeoutMs:number};
  constructor(private readonly pool:DatabasePool,private readonly authority:PlaceCommandExecutionAuthority,
    private readonly transport:MerginPlaceCommandTransport,options:{workerInstanceId:string;recoverySeconds?:number;authorityTimeoutMs?:number}) {
    this.options=z.object({workerInstanceId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/u),
      recoverySeconds:z.number().int().min(30).max(300).default(300),authorityTimeoutMs:z.number().int().min(250).max(10000).default(5000)}).strict().parse(options);
  }
  async runOnce(commandIdInput?:string):Promise<PlaceCommandPublisherResult> {
    const commandId=commandIdInput===undefined?null:UuidSchema.parse(commandIdInput),client=await this.pool.connect();
    let projectId:string|undefined,row:Row|undefined,claim:Row|undefined,publicationReturned=false,recovering=false;
    try {
      const available=await client.query<{available:boolean}>("SELECT to_regclass('rockdev.place_mergin_commands') IS NOT NULL AS available");
      if(!available.rows[0]?.available)return {status:"IDLE"};
      await this.begin(client);
      const candidates=await client.query<{id:string;source_project_id:string}>(`SELECT c.id,c.source_project_id
        FROM rockdev.place_mergin_commands c JOIN rockdev.current_place_mergin_command_status s ON s.command_id=c.id
        WHERE ($1::uuid IS NULL OR c.id=$1) AND (s.status='queued' OR (s.status='publishing' AND s.lease_expires_at<=clock_timestamp()))
          AND s.revision<9998
          AND NOT EXISTS(SELECT 1 FROM rockdev.place_mergin_commands other JOIN rockdev.current_place_mergin_command_status state ON state.command_id=other.id
            WHERE other.source_project_id=c.source_project_id AND other.id<>c.id AND state.status IN ('publishing','committed'))
          AND NOT EXISTS(SELECT 1 FROM rockdev.offline_sync_batches batch WHERE batch.project_id=c.source_project_id AND batch.stage='PUBLISHING')
          AND NOT EXISTS(SELECT 1 FROM rockdev.field_projection_work work JOIN rockdev.field_projection_intents intent ON intent.id=work.intent_id
            WHERE intent.target_project_id=c.source_project_id AND work.status='PUBLISHING')
          ORDER BY c.created_at,c.id LIMIT 32`,[commandId]);
      await client.query("COMMIT");
      for(const candidate of candidates.rows) {
        const locked=await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended($1::text,0)) AS locked",
          [merginProjectPublishLock(candidate.source_project_id)]);
        if(!locked.rows[0]?.locked)continue;
        projectId=candidate.source_project_id;
        await this.begin(client);
        const selected=(await client.query<Row>(`${select} WHERE c.id=$1`,[candidate.id])).rows[0];
        if(!selected||!(selected.status==="queued"||(selected.status==="publishing"&&selected.lease_expired))||Number(selected.revision)>=9998||
          await hasUnresolvedPlaceCommand(client,projectId,selected.id)||await this.otherPublisherBusy(client,projectId)) {
          await client.query("ROLLBACK");await this.unlock(client,projectId);projectId=undefined;continue;
        }
        row=selected;recovering=row.status==="publishing";
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:site-spatial-mutation',0))");
        const input=this.input(row);
        const expectedNativeLogin=await this.preflight(client,row,input);
        const authorized=await this.authorize(input);
        if(authorized.credential.login!==expectedNativeLogin)throw new Error("Command credential belongs to a different native actor");
        this.permissions(input,authorized,(await client.query<{assigned:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.place_field_assignments_v2
          WHERE coalesce(container_place_id,boulder_id)=$1 AND actor_user_id=$2 AND project_id=$3 AND source_feature_id=$4
            AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())) AS assigned`,
          [input.command.placeId,row.actor_user_id,projectId,row.source_feature_id])).rows[0]?.assigned===true);
        const detail={requestSha256:row.request_sha256,basisSha256:row.basis_sha256,recovery:recovering,
          authorization:{decisionId:authorized.decisionId,actorUserId:authorized.actorUserId,issuedAt:authorized.issuedAt,
            expiresAt:authorized.expiresAt,permissions:authorized.permissions},credentialLeaseId:authorized.credential.leaseId};
        const event=await this.event(client,row,"publishing",detail);
        claim={...row,event_id:event.id,revision:event.revision,recorded_at:event.recorded_at,status:"publishing",lease_expired:false};
        await client.query("COMMIT");
        const publication=await this.transport.publishCommand({...this.input(claim),projectPath:row.project_path,upstreamProjectId:row.upstream_project_id,
          credential:{login:authorized.credential.login,password:authorized.credential.password,expiresAt:authorized.credential.expiresAt}});
        publicationReturned=true;
        this.publication(input,authorized,publication);
        await this.complete(client,claim,publication,authorized.decisionId);
        return {status:"PUBLISHED",commandId:row.id,projectVersion:publication.projectVersion};
      }
      return {status:"IDLE"};
    } catch(error) {
      await client.query("ROLLBACK").catch(()=>undefined);
      if(!row)throw error;
      // After a previous or uncertain native attempt, only exact native evidence
      // can resolve the command. Revocation/outages never invent a failed commit.
      if(publicationReturned||recovering||error instanceof PublicationCommitUncertainError) {
        return {status:"RETRY",commandId:row.id,failureCode:"command_commit_recovery_required"};
      }
      const code=error instanceof PlaceCommandExecutionDenied?"permission_denied":error instanceof TerminalPublicationError?error.code:undefined;
      if(!code)return {status:"RETRY",commandId:row.id,failureCode:"command_publication_unavailable"};
      await this.begin(client);
      await this.event(client,claim??row,claim?"failed":"quarantined",{failureCode:code},code);
      await client.query("COMMIT");
      return {status:claim?"FAILED":"QUARANTINED",commandId:row.id,failureCode:code};
    } finally {
      let connectionError:Error|undefined;
      try {await client.query("ROLLBACK");if(projectId)await this.unlock(client,projectId);}
      catch(error) {connectionError=error instanceof Error?error:new Error("Command connection cleanup failed");}
      finally {client.release(connectionError);}
    }
  }
  private input(row:Row):PlaceCommandPublicationInput {
    return validatePlaceCommandPublication({command:RockdevPlaceMerginCommandSchema.parse({schemaVersion:1,contract:"topomare.rockdev.place-mergin-command.v1",
      commandId:row.id,placeId:row.container_place_id??row.boulder_id,placeKind:row.place_kind,
      actor:{kind:"PLATFORM_USER",subject:row.actor_user_id},source:{projectId:row.source_project_id,featureId:row.source_feature_id,fieldSchemaVersion:"rockdev-field-v2"},
      request:row.request,requestSha256:row.request_sha256,status:row.status,statusRevision:Number(row.revision),
      createdAt:row.created_at.toISOString(),statusAt:row.recorded_at.toISOString(),
      ...(row.failure_code===null?{}:{failureCode:row.failure_code}),...(row.source_project_version===null?{}:{sourceProjectVersion:Number(row.source_project_version)})}),
      basis:row.basis,basisSha256:row.basis_sha256,result:row.result,parentFeatureId:row.parent_feature_id});
  }
  private async preflight(client:PoolClient,row:Row,input:PlaceCommandPublicationInput) {
    const current=await client.query<{allowed:boolean}>("SELECT rockdev.lock_place_command_source($1,$2,$3) AS allowed",
      [row.source_project_id,row.actor_user_id,input.command.request.expectedSourceProjectVersion]);
    if(!current.rows[0]?.allowed)terminal("mergin_source_unavailable","Current accepted source, membership or source version changed");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`rockdev:place-mergin-command:${input.command.placeId}`]);
    await client.query(`SELECT id FROM rockdev.${row.boulder_id?"boulders":"development_place_containers"} WHERE id=$1 FOR UPDATE`,[input.command.placeId]);
    const basis=(await client.query<{basis:unknown}>("SELECT rockdev.place_mergin_command_basis($1,$2) AS basis",[row.container_place_id,row.boulder_id])).rows[0]?.basis;
    if(hash(basis)!==row.basis_sha256)terminal("command_basis_stale","Canonical source or revisions changed since command admission");
    const request=input.command.request;
    if(request.operation==="CONTAINER_GEOMETRY"||request.operation==="BOULDER_POSITION") {
      const blocked=(await client.query<{blocked:boolean}>("SELECT rockdev.v2_place_has_blocked_ancestor($1) AS blocked",
        [request.operation==="CONTAINER_GEOMETRY"?input.command.placeId:input.basis.parentId])).rows[0]?.blocked;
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
        [input.command.placeId,request.footprint,request.labelPoint]);
      const row=coverage.rows[0];
      if(!row||row.count>5000)return terminal("geometry_scope_too_large","Current geometry scope exceeds its complete validation bound");
      if(!row.covers)terminal("invalid_geometry","Requested footprint no longer covers current descendants");
    }
    const account=await client.query<{mergin_username:string}>("SELECT mergin_username FROM rockdev.mergin_account_projections WHERE user_id=$1 AND active",[row.actor_user_id]);
    if(account.rows.length!==1)terminal("mergin_source_unavailable","Native command actor is no longer available");
    return account.rows[0]!.mergin_username;
  }
  private async authorize(input:PlaceCommandPublicationInput):Promise<PlaceCommandPublicationAuthority> {
    const signal=AbortSignal.timeout(this.options.authorityTimeoutMs);
    let abort:()=>void=()=>undefined;
    const timeout=new Promise<never>((_resolve,reject)=>{abort=()=>reject(new Error("Command authority timed out"));signal.addEventListener("abort",abort,{once:true});});
    let result:PlaceCommandPublicationAuthority;
    try {result=PlaceCommandPublicationAuthoritySchema.parse(await Promise.race([this.authority.authorizePublication(input,signal),timeout]));}
    finally {signal.removeEventListener("abort",abort);}
    const now=Date.now(),issued=Date.parse(result.issuedAt),expires=Date.parse(result.expiresAt),credentialExpires=Date.parse(result.credential.expiresAt);
    if(result.commandId!==input.command.commandId||result.actorUserId!==input.command.actor.subject||result.projectId!==input.command.source.projectId||
      result.requestSha256!==input.command.requestSha256||result.basisSha256!==input.basisSha256||
      result.credential.actorUserId!==result.actorUserId||result.credential.projectId!==result.projectId||
      issued>now+30000||expires<=now+5000||expires-issued>120000||expires<=issued||credentialExpires<=now+5000||credentialExpires>expires) {
      throw new Error("Command execution authority is stale or belongs to different work");
    }
    return result;
  }
  private permissions(input:PlaceCommandPublicationInput,authority:PlaceCommandPublicationAuthority,assigned:boolean) {
    const p=authority.permissions,op=input.command.request.operation;
    if(!p.view||(op==="RENAME"&&!p.curate&&!assigned)||(op==="LIFECYCLE"&&!p.transition)||(op==="CONTAINER_GEOMETRY"&&!p.curate)||
      (op==="BOULDER_POSITION"&&(!p.position||(input.basis.kind==="BOULDER"&&input.basis.location!==null&&!p.curate)))) {
      throw new PlaceCommandExecutionDenied("Current command execution permission was denied");
    }
  }
  private publication(input:PlaceCommandPublicationInput,authority:PlaceCommandPublicationAuthority,result:PlaceCommandPublication) {
    if(result.projectVersion!==input.command.request.expectedSourceProjectVersion+1||result.author!==authority.credential.login||
      result.markerSha256!==createHash("sha256").update(placeCommandMarkerBytes(input)).digest("hex")||hash(result.observedState)!==hash(input.result)||
      !Sha256Schema.safeParse(result.sourceGeoPackageSha256).success||typeof result.recovered!=="boolean") {
      throw new PublicationCommitUncertainError("Returned publication does not bind the exact command",undefined);
    }
  }
  private async complete(client:PoolClient,claim:Row,publication:PlaceCommandPublication,decisionId:string) {
    await this.begin(client);
    const event=await this.event(client,claim,"committed",{authorizationDecisionId:decisionId,nativeAuthor:publication.author,recovered:publication.recovered},undefined,publication.projectVersion);
    await client.query(`INSERT INTO rockdev.place_mergin_command_receipts(id,command_id,event_id,stage,source_project_version,
      source_geopackage_sha256,marker_sha256,observed_state,observed_state_sha256)
      VALUES($1,$2,$3,'PUBLICATION',$4,$5,$6,$7,$8)`,[randomUUID(),claim.id,event.id,publication.projectVersion,
      publication.sourceGeoPackageSha256,publication.markerSha256,publication.observedState,hash(publication.observedState)]);
    await client.query("COMMIT");
  }
  private async event(client:PoolClient,row:Row,status:"publishing"|"committed"|"failed"|"quarantined",detail:unknown,failure?:string,version?:number) {
    const result=await client.query<{id:string;revision:string;recorded_at:Date}>(`INSERT INTO rockdev.place_mergin_command_events
      (id,command_id,revision,previous_event_id,status,actor_service,lease_owner,lease_expires_at,source_project_version,failure_code,detail,detail_sha256)
      VALUES($1,$2,$3,$4,$5,'mergin-command-publisher',$6,CASE WHEN $6::text IS NULL THEN NULL ELSE clock_timestamp()+make_interval(secs=>$7) END,$8,$9,$10,$11)
      RETURNING id,revision,recorded_at`,[randomUUID(),row.id,Number(row.revision)+1,row.event_id,status,
      status==="publishing"?this.options.workerInstanceId:null,this.options.recoverySeconds,version??null,failure??null,detail,hash(detail)]);
    if(!result.rows[0])throw new Error("Command event was not retained");return result.rows[0];
  }
  private async otherPublisherBusy(client:PoolClient,projectId:string) {
    const result=await client.query<{busy:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.offline_sync_batches WHERE project_id=$1 AND stage='PUBLISHING')
      OR EXISTS(SELECT 1 FROM rockdev.field_projection_work w JOIN rockdev.field_projection_intents i ON i.id=w.intent_id
        WHERE i.target_project_id=$1 AND w.status='PUBLISHING') AS busy`,[projectId]);
    return result.rows[0]?.busy!==false;
  }
  private async begin(client:PoolClient) {await client.query("BEGIN");await client.query("SET LOCAL statement_timeout='15s'");await client.query("SET LOCAL lock_timeout='5s'");}
  private async unlock(client:PoolClient,projectId:string) {await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",[merginProjectPublishLock(projectId)]);}
}
