import {createHash,randomUUID} from "node:crypto";
import {canonicalJson} from "@topomare/rockdev-contracts";
import type {Pool,PoolClient} from "pg";
import type {MerginCredentialLeaseProvider} from "../platform-mergin-credential-lease-provider.js";
import {hasUnresolvedPlaceCommand} from "./mergin-publication-guards.js";
import {
  FieldSubjectProjectionSnapshotV5Schema,PublicationCommitUncertainError,TerminalPublicationError,
  merginProjectPublishLock,type FieldProjectionSnapshot,type MerginFieldProjectionTransport,type MerginOfflinePublication,
} from "./mergin-offline-publisher.js";

interface SubjectProjectionClaim {
  intentId:string;intentSha256:string;actorUserId:string;projectId:string;projectPath:string;upstreamProjectId:string;
  attemptNumber:number;attemptId:string;snapshot:FieldProjectionSnapshot;
}
export type MerginSubjectProjectionPublisherResult={status:"IDLE"}|{status:"PUBLISHED";projectionId:string;projectVersion:number}|
  {status:"RETRY"|"BLOCKED";projectionId:string;failureCode:string};

export class MerginSubjectProjectionPublisherService {
  constructor(private readonly pool:Pool,private readonly leases:MerginCredentialLeaseProvider,
    private readonly transport:MerginFieldProjectionTransport,private readonly options:{workerInstanceId:string;recoverySeconds?:number;
      retryBaseSeconds?:number;retryMaximumSeconds?:number}){}

  async runOnce():Promise<MerginSubjectProjectionPublisherResult> {
    const client=await this.pool.connect();let claim:SubjectProjectionClaim|undefined;let publicationReturned=false;
    try {
      if(!(await client.query<{available:boolean}>(`SELECT to_regclass('rockdev.subject_projection_intents_v5') IS NOT NULL
        AND to_regclass('rockdev.subject_projection_work_v5') IS NOT NULL AS available`)).rows[0]?.available)return {status:"IDLE"};
      const selected=await this.claim(client);if(!selected)return {status:"IDLE"};if("status" in selected)return selected;claim=selected;
      const lease=await this.leases.lease(claim.actorUserId,claim.projectId);
      const publication=await this.transport.publishProjection({projectPath:claim.projectPath,upstreamProjectId:claim.upstreamProjectId,
        credential:{login:lease.login,password:lease.password,expiresAt:lease.expiresAt},intentId:claim.intentId,
        intentSha256:claim.intentSha256,snapshot:claim.snapshot});
      publicationReturned=true;await this.complete(client,claim,publication);
      return {status:"PUBLISHED",projectionId:claim.intentId,projectVersion:publication.projectVersion};
    } catch(error) {
      if(!claim)throw error;
      if(publicationReturned||error instanceof PublicationCommitUncertainError)return {status:"RETRY",projectionId:claim.intentId,
        failureCode:"projection_commit_uncertain"};
      const terminal=error instanceof TerminalPublicationError||claim.attemptNumber>=1000;
      const code=error instanceof TerminalPublicationError?error.code:claim.attemptNumber>=1000?"projection_attempt_limit":retryCode(error);
      await (terminal?this.block(client,claim,code):this.retry(client,claim,code));
      return {status:terminal?"BLOCKED":"RETRY",projectionId:claim.intentId,failureCode:code};
    } finally {
      if(claim)await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",[merginProjectPublishLock(claim.projectId)]).catch(()=>undefined);
      client.release();
    }
  }

  private async claim(client:PoolClient):Promise<SubjectProjectionClaim|{status:"BLOCKED";projectionId:string;failureCode:string}|undefined> {
    let lockedProject:string|undefined;await client.query("BEGIN");
    try {
      await client.query(`UPDATE rockdev.subject_projection_work_v5 SET status='PENDING',lease_owner=NULL,lease_expires_at=NULL,
        next_attempt_at=clock_timestamp(),updated_at=clock_timestamp() WHERE status='PUBLISHING' AND lease_expires_at<clock_timestamp()`);
      const result=await client.query<{intent_id:string;intent_sha256:string;assigned_actor_user_id:string;target_project_id:string;
        project_path:string;upstream_project_id:string;last_reconciled_version:string;attempt_count:number;subject_snapshot:unknown}>(`
        SELECT intent.id intent_id,intent.intent_sha256,intent.assigned_actor_user_id,intent.target_project_id,
          project.project_path,project.upstream_project_id,project.last_reconciled_version,work.attempt_count,intent.subject_snapshot
        FROM rockdev.subject_projection_work_v5 work JOIN rockdev.subject_projection_intents_v5 intent ON intent.id=work.intent_id
        JOIN rockdev.mergin_projects project ON project.id=intent.target_project_id
        WHERE work.status='PENDING' AND work.next_attempt_at<=clock_timestamp() AND project.enabled
          AND project.last_reconciled_version>=0
          AND project.field_schema_version='rockdev-field-v5' AND intent.field_schema_version='rockdev-field-v5'
          AND NOT EXISTS(SELECT 1 FROM rockdev.subject_projection_work_v5 active JOIN rockdev.subject_projection_intents_v5 active_intent
            ON active_intent.id=active.intent_id WHERE active_intent.target_project_id=intent.target_project_id AND active.status='PUBLISHING')
          AND NOT EXISTS(SELECT 1 FROM rockdev.field_projection_work active JOIN rockdev.field_projection_intents active_intent
            ON active_intent.id=active.intent_id WHERE active_intent.target_project_id=intent.target_project_id AND active.status='PUBLISHING')
          AND NOT EXISTS(SELECT 1 FROM rockdev.offline_sync_batches batch WHERE batch.project_id=intent.target_project_id AND batch.stage='PUBLISHING')
          AND NOT EXISTS(SELECT 1 FROM rockdev.place_mergin_commands command JOIN rockdev.current_place_mergin_command_status state
            ON state.command_id=command.id WHERE command.source_project_id=intent.target_project_id AND state.status IN ('publishing','committed'))
          AND NOT EXISTS(SELECT 1 FROM rockdev.subject_projection_intents_v5 earlier JOIN rockdev.subject_projection_work_v5 earlier_work
            ON earlier_work.intent_id=earlier.id WHERE earlier.target_project_id=intent.target_project_id
              AND earlier.subject_kind=intent.subject_kind AND earlier.source_feature_id=intent.source_feature_id
              AND earlier.subject_revision<intent.subject_revision AND earlier_work.status NOT IN ('MERGIN_COMMITTED','APPLIED'))
          AND ((intent.subject_snapshot->>'subjectKind'='PLACE' AND ((intent.subject_snapshot->>'parentFeatureId') IS NULL OR EXISTS(
              SELECT 1 FROM rockdev.development_place_containers parent WHERE parent.source_project_id=intent.target_project_id
                AND parent.source_feature_id=(intent.subject_snapshot->>'parentFeatureId')::uuid AND parent.tombstoned_at IS NULL)
              OR EXISTS(SELECT 1 FROM rockdev.subject_projection_intents_v5 parent_intent JOIN rockdev.subject_projection_work_v5 parent_work
                ON parent_work.intent_id=parent_intent.id WHERE parent_intent.target_project_id=intent.target_project_id
                  AND parent_intent.source_feature_id=(intent.subject_snapshot->>'parentFeatureId')::uuid
                  AND parent_work.status IN ('MERGIN_COMMITTED','APPLIED'))))
            OR (intent.subject_snapshot->>'subjectKind'='PROBLEM' AND (EXISTS(
              SELECT 1 FROM rockdev.boulders boulder WHERE boulder.source_project_id=intent.target_project_id
                AND boulder.source_feature_id=(intent.subject_snapshot->>'boulderFeatureId')::uuid AND boulder.tombstoned_at IS NULL)
              OR EXISTS(SELECT 1 FROM rockdev.subject_projection_intents_v5 boulder_intent JOIN rockdev.subject_projection_work_v5 boulder_work
                ON boulder_work.intent_id=boulder_intent.id WHERE boulder_intent.target_project_id=intent.target_project_id
                  AND boulder_intent.source_feature_id=(intent.subject_snapshot->>'boulderFeatureId')::uuid
                  AND boulder_work.status IN ('MERGIN_COMMITTED','APPLIED')))))
        ORDER BY CASE intent.subject_kind WHEN 'CONTAINER_PLACE' THEN 0 WHEN 'BOULDER' THEN 1 ELSE 2 END,intent.enqueue_order
        FOR UPDATE OF work SKIP LOCKED LIMIT 1`);
      const row=result.rows[0];if(!row){await client.query("COMMIT");return undefined;}
      const lock=await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended($1::text,0)) locked",
        [merginProjectPublishLock(row.target_project_id)]);
      if(!lock.rows[0]?.locked){await client.query("ROLLBACK");return undefined;}lockedProject=row.target_project_id;
      if(await hasUnresolvedPlaceCommand(client,row.target_project_id)){await client.query("ROLLBACK");
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",[merginProjectPublishLock(row.target_project_id)]);
        lockedProject=undefined;return undefined;}
      const attemptNumber=row.attempt_count+1,parsed=FieldSubjectProjectionSnapshotV5Schema.safeParse(row.subject_snapshot);
      if(!parsed.success||digest(parsed.data)!==row.intent_sha256||parsed.data.projectionIntentId!==row.intent_id||attemptNumber>1000) {
        const code=attemptNumber>1000?"projection_attempt_limit":"projection_intent_invalid",attemptId=randomUUID();
        await client.query(`INSERT INTO rockdev.subject_projection_attempts_v5(id,intent_id,attempt_number,worker_instance_id,
          project_version_observed,input_sha256) VALUES($1,$2,$3,$4,$5,$6)`,[attemptId,row.intent_id,Math.min(attemptNumber,1000),
          this.options.workerInstanceId,Number(row.last_reconciled_version),row.intent_sha256]);
        await client.query(`UPDATE rockdev.subject_projection_work_v5 SET status='BLOCKED',attempt_count=$2,blocked_reason=$3,
          lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE intent_id=$1`,[row.intent_id,Math.min(attemptNumber,1000),code]);
        const receipt={schemaVersion:5,contract:"topomare.rockdev.subject-projection-receipt.v5",projectionIntentId:row.intent_id,
          attemptNumber:Math.min(attemptNumber,1000),outcome:"BLOCKED",sanitizedReason:code};
        await this.receipt(client,{intentId:row.intent_id,attemptId} as SubjectProjectionClaim,"BLOCKED",receipt,null,code);
        await client.query("COMMIT");await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",
          [merginProjectPublishLock(row.target_project_id)]);lockedProject=undefined;
        return {status:"BLOCKED",projectionId:row.intent_id,failureCode:code};
      }
      const attemptId=randomUUID();
      await client.query(`UPDATE rockdev.subject_projection_work_v5 SET status='PUBLISHING',attempt_count=$2,lease_owner=$3,
        lease_expires_at=clock_timestamp()+($4::text||' seconds')::interval,blocked_reason=NULL,updated_at=clock_timestamp()
        WHERE intent_id=$1 AND status='PENDING'`,[row.intent_id,attemptNumber,this.options.workerInstanceId,this.options.recoverySeconds??300]);
      await client.query(`INSERT INTO rockdev.subject_projection_attempts_v5(id,intent_id,attempt_number,worker_instance_id,
        project_version_observed,input_sha256) VALUES($1,$2,$3,$4,$5,$6)`,[attemptId,row.intent_id,attemptNumber,
        this.options.workerInstanceId,Number(row.last_reconciled_version),row.intent_sha256]);
      await client.query("COMMIT");return {intentId:row.intent_id,intentSha256:row.intent_sha256,actorUserId:row.assigned_actor_user_id,
        projectId:row.target_project_id,projectPath:row.project_path,upstreamProjectId:row.upstream_project_id,
        attemptNumber,attemptId,snapshot:parsed.data};
    } catch(error){await client.query("ROLLBACK").catch(()=>undefined);if(lockedProject)await client.query(
      "SELECT pg_advisory_unlock(hashtextextended($1::text,0))",[merginProjectPublishLock(lockedProject)]).catch(()=>undefined);throw error;}
  }

  private async complete(client:PoolClient,claim:SubjectProjectionClaim,publication:MerginOfflinePublication) {
    await client.query("BEGIN");try{const changed=await client.query(`UPDATE rockdev.subject_projection_work_v5
      SET status='MERGIN_COMMITTED',mergin_project_version=$2,committed_at=clock_timestamp(),lease_owner=NULL,lease_expires_at=NULL,
        blocked_reason=NULL,updated_at=clock_timestamp() WHERE intent_id=$1 AND status='PUBLISHING' AND lease_owner=$3`,
      [claim.intentId,publication.projectVersion,this.options.workerInstanceId]);if(changed.rowCount!==1)throw Error("subject projection completion became stale");
      const receipt={schemaVersion:5,contract:"topomare.rockdev.subject-projection-receipt.v5",projectionIntentId:claim.intentId,
        attemptNumber:claim.attemptNumber,outcome:"MERGIN_COMMITTED",merginProjectVersion:publication.projectVersion,publicationAuthor:publication.author};
      await this.receipt(client,claim,"MERGIN_COMMITTED",receipt,publication.projectVersion,null);await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}}
  private async retry(client:PoolClient,claim:SubjectProjectionClaim,code:string) {const seconds=Math.min(this.options.retryMaximumSeconds??900,
    (this.options.retryBaseSeconds??5)*2**Math.min(20,Math.max(0,claim.attemptNumber-1)));await client.query("BEGIN");try{
      await client.query(`UPDATE rockdev.subject_projection_work_v5 SET status='PENDING',next_attempt_at=clock_timestamp()+($2::text||' seconds')::interval,
        lease_owner=NULL,lease_expires_at=NULL,blocked_reason=NULL,updated_at=clock_timestamp() WHERE intent_id=$1 AND status='PUBLISHING'`,[claim.intentId,seconds]);
      const receipt={schemaVersion:5,contract:"topomare.rockdev.subject-projection-receipt.v5",projectionIntentId:claim.intentId,
        attemptNumber:claim.attemptNumber,outcome:"RETRY",sanitizedReason:code,retryAfterSeconds:seconds};
      await this.receipt(client,claim,"RETRY",receipt,null,code);await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}}
  private async block(client:PoolClient,claim:SubjectProjectionClaim,code:string) {await client.query("BEGIN");try{
      await client.query(`UPDATE rockdev.subject_projection_work_v5 SET status='BLOCKED',blocked_reason=$2,lease_owner=NULL,
        lease_expires_at=NULL,updated_at=clock_timestamp() WHERE intent_id=$1 AND status='PUBLISHING'`,[claim.intentId,code]);
      const receipt={schemaVersion:5,contract:"topomare.rockdev.subject-projection-receipt.v5",projectionIntentId:claim.intentId,
        attemptNumber:claim.attemptNumber,outcome:"BLOCKED",sanitizedReason:code};await this.receipt(client,claim,"BLOCKED",receipt,null,code);
      await client.query("COMMIT");}catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}}
  private async receipt(client:PoolClient,claim:Pick<SubjectProjectionClaim,"intentId"|"attemptId">,outcome:string,receipt:unknown,
    version:number|null,reason:string|null){await client.query(`INSERT INTO rockdev.subject_projection_receipts_v5
      (id,attempt_id,intent_id,outcome,mergin_project_version,sanitized_reason,receipt,receipt_sha256)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8) ON CONFLICT(attempt_id,outcome) DO NOTHING`,[randomUUID(),claim.attemptId,
      claim.intentId,outcome,version,reason,JSON.stringify(receipt),digest(receipt)]);}
}

const digest=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const retryCode=(error:unknown)=>`retry_${(error instanceof Error?error.constructor.name:"unexpected").toLowerCase()
  .replaceAll(/[^a-z0-9_-]/gu,"_").slice(0,100)}`;
