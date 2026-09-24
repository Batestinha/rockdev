import {createHash} from "node:crypto";
import {canonicalJson} from "@topomare/rockdev-contracts";
import type {Pool,PoolClient} from "pg";
import {HttpPlatformMerginServiceWriterProvider} from "../platform-mergin-service-writer-provider.js";
import {MerginCeOfflinePublisherTransport,PublicationCommitUncertainError,TerminalPublicationError,
  merginProjectPublishLock} from "./mergin-offline-publisher.js";
import {ServiceProjectionSnapshotV6Schema,serviceProjectionMarkerBytes} from "./service-projection-v6.js";
import {CollaborationService} from "./collaboration-service.js";

type Claim={mutationId:string;projectId:string;projectPath:string;upstreamProjectId:string;
  actorUserId:string;snapshot:unknown;snapshotSha256:string;attemptCount:number};
export type ServiceProjectionResult={status:"IDLE"}|{status:"VERIFIED"|"RETRY"|"FAILED";
  mutationId:string;projectVersion?:number;failureCode?:string};

export class MerginServiceProjectionPublisher {
  constructor(private readonly pool:Pool,private readonly leases:HttpPlatformMerginServiceWriterProvider,
    private readonly transport:MerginCeOfflinePublisherTransport,
    private readonly workerId:string,private readonly recoverySeconds=300){}

  async runOnce():Promise<ServiceProjectionResult>{
    const dirtyAvailable=(await this.pool.query<{available:boolean}>(
      "SELECT to_regclass('rockdev.service_projection_dirty_v6') IS NOT NULL AS available")).rows[0]?.available;
    if(dirtyAvailable)await new CollaborationService(this.pool).enqueueNextStructuralProjection();
    const client=await this.pool.connect();let claim:Claim|undefined;
    try{
      if(!(await client.query<{available:boolean}>(`SELECT to_regclass('rockdev.service_projection_ledger_v6') IS NOT NULL AS available`))
        .rows[0]?.available)return {status:"IDLE"};
      claim=await this.claim(client);
      if(!claim)return {status:"IDLE"};
      const snapshot=ServiceProjectionSnapshotV6Schema.parse(claim.snapshot);
      if(snapshot.mutationId!==claim.mutationId||snapshot.actorUserId!==claim.actorUserId||
        createHash("sha256").update(canonicalJson(snapshot)).digest("hex")!==claim.snapshotSha256)
        throw new TerminalPublicationError("service_projection_invalid","Retained snapshot digest differs");
      const lease=await this.leases.lease(claim.projectId);
      await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET native_service_author=$2
        WHERE mutation_id=$1 AND state='PUBLISHING' AND lease_owner=$3`,
      [claim.mutationId,lease.login,this.workerId]);
      const publication=await this.transport.publishServiceProjection({projectPath:claim.projectPath,
        upstreamProjectId:claim.upstreamProjectId,credential:lease,snapshot});
      await client.query("BEGIN");
      try{
        const receipt={schemaVersion:6,contract:"topomare.rockdev.service-projection-receipt.v6",
          mutationId:claim.mutationId,projectId:claim.projectId,projectVersion:publication.projectVersion,
          nativeServiceAuthor:publication.author,humanActorUserId:claim.actorUserId,
          snapshotSha256:claim.snapshotSha256,
          markerSha256:createHash("sha256").update(serviceProjectionMarkerBytes(snapshot)).digest("hex")};
        const result=await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='VERIFIED',
          native_service_author=$2,native_version=$3,native_receipt=$4::jsonb,verified_at=clock_timestamp(),
          lease_owner=NULL,lease_expires_at=NULL,failure_code=NULL
          WHERE mutation_id=$1 AND state='PUBLISHING' AND lease_owner=$5`,
        [claim.mutationId,publication.author,publication.projectVersion,JSON.stringify(receipt),this.workerId]);
        if(result.rowCount!==1){
          // Intake can verify the exact native marker before the publisher
          // persists its receipt. Both processes converge on one ledger row.
          const echo=(await client.query<{state:string;native_service_author:string;
            native_version:string;snapshot_sha256:string}>(`SELECT state,native_service_author,
            native_version,snapshot_sha256 FROM rockdev.service_projection_ledger_v6
            WHERE mutation_id=$1`,[claim.mutationId])).rows[0];
          if(echo?.state!=="VERIFIED"||echo.native_service_author!==publication.author||
            Number(echo.native_version)!==publication.projectVersion||
            echo.snapshot_sha256!==claim.snapshotSha256)
            throw Error("Service projection claim changed before receipt");
        }
        await client.query("COMMIT");
        return {status:"VERIFIED",mutationId:claim.mutationId,projectVersion:publication.projectVersion};
      }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    }catch(error){
      if(!claim)throw error;
      if(error instanceof PublicationCommitUncertainError)return {status:"RETRY",mutationId:claim.mutationId,
        failureCode:"publication_commit_uncertain"};
      const terminal=error instanceof TerminalPublicationError||claim.attemptCount>=1000;
      const code=error instanceof TerminalPublicationError?error.code:
        claim.attemptCount>=1000?"attempt_limit":`retry_${error instanceof Error?error.constructor.name:"unknown"}`
          .toLowerCase().replaceAll(/[^a-z0-9_-]/gu,"_").slice(0,128);
      const seconds=Math.min(900,5*2**Math.min(8,Math.max(0,claim.attemptCount-1)));
      await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state=$2,
        lease_owner=NULL,lease_expires_at=NULL,failure_code=$3,
        next_attempt_at=clock_timestamp()+($4::text||' seconds')::interval
        WHERE mutation_id=$1 AND state='PUBLISHING' AND lease_owner=$5`,
      [claim.mutationId,terminal?"FAILED":"PENDING",code,seconds,this.workerId]);
      return {status:terminal?"FAILED":"RETRY",mutationId:claim.mutationId,failureCode:code};
    }finally{
      if(claim)await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",
        [merginProjectPublishLock(claim.projectId)]).catch(()=>undefined);
      client.release();
    }
  }

  private async claim(client:PoolClient):Promise<Claim|undefined>{
    await client.query("BEGIN");let locked:string|undefined;
    try{
      await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='PENDING',
        lease_owner=NULL,lease_expires_at=NULL,next_attempt_at=clock_timestamp()
        WHERE state='PUBLISHING' AND lease_expires_at<clock_timestamp()`);
      const result=await client.query<{mutation_id:string;target_project_id:string;actor_user_id:string;
        snapshot:unknown;snapshot_sha256:string;attempt_count:number;project_path:string;upstream_project_id:string}>(`
        SELECT ledger.mutation_id,coalesce(ledger.target_project_id,route.project_id) AS target_project_id,
          ledger.actor_user_id,ledger.snapshot,ledger.snapshot_sha256,ledger.attempt_count,
          project.project_path,project.upstream_project_id
        FROM rockdev.service_projection_ledger_v6 ledger
        LEFT JOIN LATERAL(SELECT route.project_id FROM rockdev.current_field_project_route route
          JOIN rockdev.mergin_projects selected ON selected.id=route.project_id
          WHERE route.accepts_new_work AND selected.enabled AND selected.field_schema_version='rockdev-field-v5'
          ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1) route
          ON ledger.target_project_id IS NULL
        JOIN rockdev.mergin_projects project ON project.id=coalesce(ledger.target_project_id,route.project_id)
        WHERE ledger.state='PENDING' AND ledger.next_attempt_at<=clock_timestamp()
          AND project.enabled AND project.field_schema_version='rockdev-field-v5'
          AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 prior
            WHERE prior.target_project_id=project.id AND prior.enqueue_order<ledger.enqueue_order
              AND prior.state IN ('PENDING','PUBLISHING','FAILED'))
          AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 active
            WHERE active.target_project_id=project.id AND active.state='PUBLISHING')
          AND NOT EXISTS(SELECT 1 FROM rockdev.subject_projection_work_v5 old JOIN rockdev.subject_projection_intents_v5 intent
            ON intent.id=old.intent_id WHERE intent.target_project_id=project.id
              AND old.status IN ('PUBLISHING','MERGIN_COMMITTED'))
        ORDER BY ledger.enqueue_order FOR UPDATE OF ledger SKIP LOCKED LIMIT 1`);
      const row=result.rows[0];if(!row){await client.query("COMMIT");return undefined;}
      const lock=await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended($1::text,0)) locked",
        [merginProjectPublishLock(row.target_project_id)]);
      if(!lock.rows[0]?.locked){await client.query("ROLLBACK");return undefined;}
      locked=row.target_project_id;
      const updated=await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='PUBLISHING',
        target_project_id=$2,attempt_count=attempt_count+1,lease_owner=$3,
        lease_expires_at=clock_timestamp()+($4::text||' seconds')::interval,failure_code=NULL
        WHERE mutation_id=$1 AND state='PENDING'`,
      [row.mutation_id,row.target_project_id,this.workerId,this.recoverySeconds]);
      if(updated.rowCount!==1)throw Error("Service projection claim changed");
      await client.query("COMMIT");
      return {mutationId:row.mutation_id,projectId:row.target_project_id,projectPath:row.project_path,
        upstreamProjectId:row.upstream_project_id,actorUserId:row.actor_user_id,snapshot:row.snapshot,
        snapshotSha256:row.snapshot_sha256,attemptCount:row.attempt_count+1};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);
      if(locked)await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",
        [merginProjectPublishLock(locked)]).catch(()=>undefined);throw error;}
  }
}
