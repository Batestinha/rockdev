import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { canonicalJson, IsoDateTimeSchema, Sha256Schema, UuidSchema } from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import { merginProjectPublishLock, PublicationCommitUncertainError, TerminalPublicationError } from "./mergin-offline-publisher.js";
import { hasUnresolvedPlaceCommand } from "./mergin-publication-guards.js";
import { placeCommandMarkerBytes, type MerginPlaceCommandTransport,
  type PlaceCommandPublication, type PlaceCommandPublicationInput } from "./mergin-place-command-transport.js";
import { placeCommandSelect as select, placeCommandPublicationInput, type PlaceCommandRow as Row } from "./mergin-place-command-record.js";
import { hasCurrentPlaceCommandAssignment, placeCommandPermissionAllowed, recheckPlaceCommandSource } from "./mergin-place-command-preconditions.js";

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
const hash=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");

/** Durable command execution. Canonical places change only in the separate intake transaction. */
export class MerginPlaceCommandPublisherService {
  private afterProjectId:string|null=null;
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
          ORDER BY CASE WHEN $2::text IS NULL OR c.source_project_id>$2 THEN 0 ELSE 1 END,
            c.source_project_id,c.created_at,c.id LIMIT 32`,[commandId,commandId===null?this.afterProjectId:null]);
      await client.query("COMMIT");
      for(const candidate of candidates.rows) {
        if(commandId===null)this.afterProjectId=candidate.source_project_id;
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
        const expectedNativeLogin=await recheckPlaceCommandSource(client,input);
        const authorized=await this.authorize(input);
        if(authorized.credential.login!==expectedNativeLogin)throw new Error("Command credential belongs to a different native actor");
        if(!placeCommandPermissionAllowed(input,authorized.permissions,await hasCurrentPlaceCommandAssignment(client,input))) {
          throw new PlaceCommandExecutionDenied("Current command execution permission was denied");
        }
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
    return placeCommandPublicationInput(row);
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
