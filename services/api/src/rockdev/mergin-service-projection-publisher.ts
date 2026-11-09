import {createHash} from "node:crypto";
import {canonicalJson} from "@topomare/rockdev-contracts";
import type {Pool,PoolClient} from "pg";
import {HttpPlatformMerginServiceWriterProvider} from "../platform-mergin-service-writer-provider.js";
import {MerginCeOfflinePublisherTransport,PublicationCommitUncertainError,TerminalPublicationError,
  merginProjectPublishLock} from "./mergin-offline-publisher.js";
import {ServiceProjectionSnapshotV6Schema,serviceProjectionMarkerBytes,serviceProjectionMarkerPath} from "./service-projection-v6.js";

// Markers of verified publications leave the current field project in batches, carried by a
// later publication's own push: at least PRUNE_MINIMUM at a time (one full listing per batch),
// at most PRUNE_MAXIMUM, never the markers of the newest PRUNE_KEEP_VERSIONS versions.
// Enabled by the presence of rockdev.service_projection_marker_prunes (migration 388).
export const PRUNE_MINIMUM=200,PRUNE_MAXIMUM=1000,PRUNE_KEEP_VERSIONS=100;
type PruneCandidate={mutationId:string;path:string;size:number;checksum:string};
import {CollaborationService} from "./collaboration-service.js";

type Claim={mutationId:string;projectId:string;projectPath:string;upstreamProjectId:string;
  actorUserId:string|null;snapshot:unknown;snapshotSha256:string;attemptCount:number};
export type ServiceProjectionResult={status:"IDLE"}|{status:"VERIFIED"|"ECHO_VERIFIED"|"RETRY"|"FAILED";
  mutationId:string;projectVersion?:number;failureCode?:string};

export class MerginServiceProjectionPublisher {
  constructor(private readonly pool:Pool,private readonly leases:HttpPlatformMerginServiceWriterProvider,
    private readonly transport:MerginCeOfflinePublisherTransport,
    private readonly workerId:string,private readonly recoverySeconds=300){}

  async runOnce():Promise<ServiceProjectionResult>{
    const echo=await this.acknowledgeNextEcho();
    if(echo)return echo;
    const dirtyAvailable=(await this.pool.query<{available:boolean}>(
      "SELECT to_regclass('rockdev.service_projection_dirty_v6') IS NOT NULL AS available")).rows[0]?.available;
    if(dirtyAvailable){
      const collaboration=new CollaborationService(this.pool);
      for(let index=0;index<128;index++){
        if(!await collaboration.enqueueNextStructuralProjection())break;
      }
      // New places can create their parent hierarchy in the same commit.
      // Publish only after every visible structural snapshot is queued.
      const remaining=(await this.pool.query(`SELECT 1 FROM rockdev.service_projection_dirty_v6
        WHERE processed_at IS NULL LIMIT 1`)).rows.length;
      if(remaining)return {status:"IDLE"};
    }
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
      const prune=await this.pruneCandidates(client,claim);
      const lease=await this.leases.lease(claim.projectId);
      await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET native_service_author=$2
        WHERE mutation_id=$1 AND state='PUBLISHING' AND lease_owner=$3`,
      [claim.mutationId,lease.login,this.workerId]);
      const publication=await this.transport.publishServiceProjection({projectPath:claim.projectPath,
        upstreamProjectId:claim.upstreamProjectId,credential:lease,snapshot,
        firstAttempt:claim.attemptCount===1,prune:prune.map(({path,size,checksum})=>({path,size,checksum}))});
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
        const byPath=new Map(prune.map(item=>[item.path,item]));
        for(const [paths,version] of [[publication.pruned??[],publication.projectVersion],[publication.absent??[],null]] as const)
          for(const path of paths){
            const item=byPath.get(path);
            if(!item)throw Error("Pruned marker was not a candidate");
            await client.query(`INSERT INTO rockdev.service_projection_marker_prunes(mutation_id,project_id,
              pruned_by_mutation_id,pruned_in_version,marker_path,marker_size,marker_sha1) VALUES($1,$2,$3,$4,$5,$6,$7)
              ON CONFLICT (mutation_id) DO NOTHING`,
            [item.mutationId,claim.projectId,claim.mutationId,version,item.path,item.size,item.checksum]);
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

  private async pruneCandidates(client:PoolClient,claim:Claim):Promise<PruneCandidate[]>{
    const available=(await client.query<{available:boolean}>(
      "SELECT to_regclass('rockdev.service_projection_marker_prunes') IS NOT NULL AS available")).rows[0]?.available;
    if(!available)return [];
    const rows=(await client.query<{mutation_id:string;snapshot:unknown}>(`
      SELECT ledger.mutation_id,ledger.snapshot FROM rockdev.service_projection_ledger_v6 ledger
      WHERE ledger.target_project_id=$1 AND ledger.state='VERIFIED' AND ledger.mutation_id<>$2
        AND ledger.native_version<=(SELECT max(native_version) FROM rockdev.service_projection_ledger_v6
          WHERE target_project_id=$1 AND state='VERIFIED')-$3
        AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_marker_prunes pruned WHERE pruned.mutation_id=ledger.mutation_id)
      ORDER BY ledger.native_version,ledger.mutation_id LIMIT $4`,
    [claim.projectId,claim.mutationId,PRUNE_KEEP_VERSIONS,PRUNE_MAXIMUM])).rows;
    if(rows.length<PRUNE_MINIMUM)return [];
    return rows.map(row=>{
      const bytes=serviceProjectionMarkerBytes(ServiceProjectionSnapshotV6Schema.parse(row.snapshot));
      return {mutationId:row.mutation_id,path:serviceProjectionMarkerPath(row.mutation_id),size:bytes.length,
        checksum:createHash("sha1").update(bytes).digest("hex")};
    });
  }

  private async acknowledgeNextEcho():Promise<ServiceProjectionResult|undefined>{
    const next=(await this.pool.query<{mutation_id:string;target_project_id:string;
      project_path:string;upstream_project_id:string;provider_namespace:string;
      native_version:string;actor_user_id:string|null;snapshot:unknown;snapshot_sha256:string;
      marker_sha256:string;native_service_author:string;native_receipt:unknown}>(`
      SELECT ledger.mutation_id,ledger.target_project_id,project.project_path,
        project.upstream_project_id,project.provider_namespace,ledger.native_version,
        ledger.actor_user_id,ledger.snapshot,ledger.snapshot_sha256,ledger.marker_sha256,
        ledger.native_service_author,ledger.native_receipt
      FROM rockdev.mergin_projects project
      JOIN rockdev.service_projection_ledger_v6 ledger
        ON ledger.target_project_id=project.id
        AND ledger.native_version=project.last_reconciled_version+1
      WHERE project.id='rockdev-field-v5' AND project.enabled AND ledger.state='VERIFIED'
      ORDER BY ledger.native_version LIMIT 1`)).rows[0];
    if(!next)return undefined;
    const snapshot=ServiceProjectionSnapshotV6Schema.parse(next.snapshot);
    const snapshotSha256=createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
    const markerSha256=createHash("sha256").update(serviceProjectionMarkerBytes(snapshot)).digest("hex");
    const retained=next.native_receipt as Record<string,unknown>|null;
    if(snapshot.mutationId!==next.mutation_id||snapshot.actorUserId!==next.actor_user_id||
      snapshotSha256!==next.snapshot_sha256||markerSha256!==next.marker_sha256||
      retained?.mutationId!==next.mutation_id||retained.projectVersion!==Number(next.native_version)||
      retained.snapshotSha256!==snapshotSha256||retained.markerSha256!==markerSha256||
      retained.nativeServiceAuthor!==next.native_service_author)
      throw Error("Service projection ledger receipt differs from committed snapshot");
    const lease=await this.leases.lease(next.target_project_id);
    if(lease.login!==next.native_service_author)
      throw Error("Service projection writer lease differs from native author");
    const evidence=await this.transport.verifyNativeServiceProjection({projectPath:next.project_path,
      upstreamProjectId:next.upstream_project_id,credential:lease,snapshot,
      projectVersion:Number(next.native_version)});
    if(evidence.marker.sha256!==next.marker_sha256||
      evidence.merginAuthor!==next.native_service_author)
      throw Error("Service projection native evidence differs from ledger");
    const recordedPrunes=(await this.pool.query<{marker_path:string;marker_size:number;marker_sha1:string}>(
      `SELECT marker_path,marker_size,marker_sha1 FROM rockdev.service_projection_marker_prunes
       WHERE pruned_by_mutation_id=$1 AND pruned_in_version=$2`,
      [next.mutation_id,Number(next.native_version)]).catch(()=>({rows:[]}))).rows;
    const recorded=recordedPrunes.map(row=>`${row.marker_path}|${row.marker_size}|${row.marker_sha1}`).sort().join("\n");
    const removed=evidence.prunedMarkers.map(item=>`${item.path}|${item.size}|${item.checksum}`).sort().join("\n");
    if(recorded!==removed)throw Error("Service projection removed markers differ from the recorded prunes");
    const payload={schemaVersion:1,provenanceKind:"ROCKDEV_SERVICE_PROJECTION_NATIVE_V6",
      providerNamespace:next.provider_namespace,projectId:next.target_project_id,
      upstreamProjectId:next.upstream_project_id,projectPath:next.project_path,
      projectVersion:evidence.projectVersion,previousProjectVersion:evidence.projectVersion-1,
      fieldSchemaVersion:"rockdev-field-v5",versionManifestSha256:evidence.versionManifestSha256,
      merginAuthor:evidence.merginAuthor,sourceGeoPackagePath:"rockdev.gpkg",
      sourceGeoPackageSize:evidence.sourceGeoPackageSize,
      sourceGeoPackageSha1:evidence.sourceGeoPackageSha1,
      sourceGeoPackageSha256:evidence.sourceGeoPackageSha256,sourceChangeKind:"UPDATED",
      ledgerId:next.mutation_id,snapshotSha256,markerSha256,
      publicationMarkers:[evidence.marker],prunedMarkers:evidence.prunedMarkers,changes:[]};
    const changesetSha256=createHash("sha256").update(canonicalJson(payload)).digest("hex");
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const cursor=(await client.query<{last_reconciled_version:string}>(
        "SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1 FOR UPDATE",
        [next.target_project_id])).rows[0];
      if(Number(cursor?.last_reconciled_version)!==evidence.projectVersion-1){
        await client.query("ROLLBACK");return undefined;
      }
      const ledger=(await client.query<{state:string;native_version:string;marker_sha256:string}>(
        `SELECT state,native_version,marker_sha256 FROM rockdev.service_projection_ledger_v6
         WHERE mutation_id=$1 FOR UPDATE`,[next.mutation_id])).rows[0];
      if(ledger?.state!=="VERIFIED"||Number(ledger.native_version)!==evidence.projectVersion||
        ledger.marker_sha256!==markerSha256)throw Error("Service projection ledger changed during echo verification");
      const batch=(await client.query<{id:string}>(`INSERT INTO rockdev.intake_batches(
        project_id,project_version,field_schema_version,changeset_sha256,
        version_manifest_sha256,source_geopackage_path,source_geopackage_size,
        source_geopackage_sha1,source_geopackage_sha256,source_change_kind,
        native_changeset_sha256,mergin_author,actor_user_id,payload,outcome,
        provenance_kind,change_count,applied_count,quarantined_count,finalized_at)
        VALUES($1,$2,'rockdev-field-v5',$3,$4,'rockdev.gpkg',$5,$6,$7,'UPDATED',NULL,
          $8,$9,$10::jsonb,'APPLIED','ROCKDEV_SERVICE_PROJECTION_NATIVE_V6',0,0,0,
          clock_timestamp()) RETURNING id`,[next.target_project_id,evidence.projectVersion,
          changesetSha256,evidence.versionManifestSha256,evidence.sourceGeoPackageSize,
          evidence.sourceGeoPackageSha1,evidence.sourceGeoPackageSha256,
          evidence.merginAuthor,next.actor_user_id,JSON.stringify(payload)])).rows[0];
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,
        target_type,target_id,detail) VALUES($1,'rockdev-service-projection-publisher',
        'rockdev.service_projection.native_echo_verified','rockdev.collaboration_mutation',$2,$3::jsonb)`,
      [next.actor_user_id,next.mutation_id,JSON.stringify({projectId:next.target_project_id,
        projectVersion:evidence.projectVersion,intakeBatchId:batch?.id,
        nativeManifestSha256:evidence.versionManifestSha256,
        sourceGeoPackageSha256:evidence.sourceGeoPackageSha256,markerSha256})]);
      await client.query("COMMIT");
      return {status:"ECHO_VERIFIED",mutationId:next.mutation_id,projectVersion:evidence.projectVersion};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  private async claim(client:PoolClient):Promise<Claim|undefined>{
    await client.query("BEGIN");let locked:string|undefined;
    try{
      await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='PENDING',
        lease_owner=NULL,lease_expires_at=NULL,next_attempt_at=clock_timestamp()
        WHERE state='PUBLISHING' AND lease_expires_at<clock_timestamp()`);
      // Every snapshot is the record's complete state at that mutation, so an
      // unpublished snapshot followed by a later one of the same record for
      // the same project has nothing left to say: publish the latest only.
      await client.query(`UPDATE rockdev.service_projection_ledger_v6 old SET state='SUPERSEDED',
        lease_owner=NULL,lease_expires_at=NULL,failure_code='superseded_by_later_snapshot'
        WHERE old.state='PENDING' AND EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 later
          WHERE later.record_kind=old.record_kind AND later.record_id=old.record_id
            AND later.target_project_id IS NOT DISTINCT FROM old.target_project_id
            AND later.state='PENDING' AND later.enqueue_order>old.enqueue_order)`);
      const result=await client.query<{mutation_id:string;target_project_id:string;actor_user_id:string|null;
        snapshot:unknown;snapshot_sha256:string;attempt_count:number;project_path:string;upstream_project_id:string}>(`
        SELECT ledger.mutation_id,coalesce(ledger.target_project_id,route.project_id) AS target_project_id,
          ledger.actor_user_id,ledger.snapshot,ledger.snapshot_sha256,ledger.attempt_count,
          project.project_path,project.upstream_project_id
        FROM rockdev.service_projection_ledger_v6 ledger
        LEFT JOIN rockdev.development_place_containers container
          ON ledger.record_kind='PLACE' AND container.id=ledger.record_id
        LEFT JOIN rockdev.boulders boulder
          ON ledger.record_kind='PLACE' AND boulder.id=ledger.record_id
        LEFT JOIN LATERAL(SELECT route.project_id FROM rockdev.current_field_project_route route
          JOIN rockdev.mergin_projects selected ON selected.id=route.project_id
          WHERE route.accepts_new_work AND selected.enabled AND selected.field_schema_version='rockdev-field-v5'
          ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1) route
          ON ledger.target_project_id IS NULL
        JOIN rockdev.mergin_projects project ON project.id=coalesce(ledger.target_project_id,route.project_id)
        WHERE ledger.state='PENDING' AND ledger.next_attempt_at<=clock_timestamp()
          AND project.enabled AND project.field_schema_version='rockdev-field-v5'
          AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 prior
            WHERE (prior.target_project_id=project.id OR prior.target_project_id IS NULL)
              AND prior.record_kind=ledger.record_kind AND prior.record_id=ledger.record_id
              AND prior.enqueue_order<ledger.enqueue_order
              AND prior.state IN ('PENDING','PUBLISHING','FAILED'))
          AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 active
            WHERE active.target_project_id=project.id AND active.state='PUBLISHING')
          AND NOT EXISTS(SELECT 1 FROM rockdev.subject_projection_work_v5 old JOIN rockdev.subject_projection_intents_v5 intent
            ON intent.id=old.intent_id WHERE intent.target_project_id=project.id
              AND old.status IN ('PUBLISHING','MERGIN_COMMITTED'))
        ORDER BY CASE WHEN (ledger.snapshot#>>'{record,deleted}')::boolean THEN
            CASE ledger.snapshot->>'subjectKind' WHEN 'TOPO_LINE' THEN 10 WHEN 'BOULDER' THEN 11 ELSE 12 END
          WHEN ledger.origin IN ('BASELINE','STRUCTURAL') AND ledger.snapshot->>'subjectKind'='CONTAINER_PLACE' THEN 0
          WHEN ledger.origin IN ('BASELINE','STRUCTURAL') AND ledger.snapshot->>'subjectKind'='BOULDER' THEN 1
          WHEN ledger.origin IN ('BASELINE','STRUCTURAL') THEN 2 ELSE 3 END,
          CASE WHEN ledger.origin IN ('BASELINE','STRUCTURAL') THEN coalesce((ledger.snapshot#>>'{record,depth}')::int,container.depth)*
            CASE WHEN (ledger.snapshot#>>'{record,deleted}')::boolean THEN -1 ELSE 1 END END NULLS LAST,
          ledger.enqueue_order FOR UPDATE OF ledger SKIP LOCKED LIMIT 1`);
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
