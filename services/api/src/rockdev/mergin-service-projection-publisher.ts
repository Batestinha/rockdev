import {createHash,randomUUID} from "node:crypto";
import {canonicalJson} from "@topomare/rockdev-contracts";
import type {Pool,PoolClient} from "pg";
import {HttpPlatformMerginServiceWriterProvider} from "../platform-mergin-service-writer-provider.js";
import {MerginCeOfflinePublisherTransport,PublicationCommitUncertainError,SERVICE_PROJECTION_BATCH_MAXIMUM,
  TerminalPublicationError,merginProjectPublishLock} from "./mergin-offline-publisher.js";
import {ServiceProjectionSnapshotV6Schema,serviceProjectionMarkerBytes,serviceProjectionMarkerPath} from "./service-projection-v6.js";
import {CollaborationService} from "./collaboration-service.js";

// Markers of verified publications leave the current field project in batches, carried by a
// later publication's own push: at least PRUNE_MINIMUM at a time (one full listing per batch),
// at most PRUNE_MAXIMUM. The newest PRUNE_KEEP_MARKERS markers stay, and so does every marker
// of the newest PRUNE_KEEP_VERSIONS versions that still holds one of them: a version holds a
// whole batch, so counting versions alone would keep up to 100 batches of markers on devices.
// Enabled by the presence of rockdev.service_projection_marker_prunes (migration 388).
export const PRUNE_MINIMUM=200,PRUNE_MAXIMUM=1000,PRUNE_KEEP_VERSIONS=100,PRUNE_KEEP_MARKERS=100;
// One Mergin version publishes every ready pending entry of a project, up to this many entries
// and this many bytes of retained snapshots (migration 395).
export const BATCH_MAXIMUM=SERVICE_PROJECTION_BATCH_MAXIMUM,BATCH_SNAPSHOT_BYTES=4*1024*1024;
const SINGLE_ECHO_KIND="ROCKDEV_SERVICE_PROJECTION_NATIVE_V6",BATCH_ECHO_KIND="ROCKDEV_SERVICE_PROJECTION_BATCH_NATIVE_V6";
type PruneCandidate={mutationId:string;path:string;size:number;checksum:string};

type Member={mutationId:string;actorUserId:string|null;snapshot:unknown;snapshotSha256:string;
  attemptCount:number;ordinal:number};
// An unresolved (retry) claim is a batch whose push may have committed: exactly its members
// are retried, and nothing else is published to its project until it resolves.
type Claim={batchId:string;projectId:string;projectPath:string;upstreamProjectId:string;
  members:Member[];retry:boolean};
type Rejection={mutationId:string;error:unknown};
export type ServiceProjectionResult={status:"IDLE"}|{status:"VERIFIED"|"ECHO_VERIFIED"|"RETRY"|"FAILED";
  mutationId:string;projectVersion?:number;failureCode?:string;batchSize?:number};

export class ServiceProjectionBatchSchemaMissingError extends Error {
  override readonly name="ServiceProjectionBatchSchemaMissingError";
  constructor(){super("Service projection publication batches require migration 395");}
}

type CandidateRow={mutation_id:string;target_project_id:string;actor_user_id:string|null;snapshot:unknown;
  snapshot_sha256:string;attempt_count:number;record_kind:string;record_id:string;enqueue_order:string;
  project_path:string;upstream_project_id:string;priority:number;depth_order:number|null};
// The claim priority of one entry: deletions last (topo lines, then boulders, then containers),
// structural and baseline containers by depth, then their boulders, other structural entries,
// then field mutations; enqueue order breaks ties.
const CANDIDATE_COLUMNS=`ledger.mutation_id,coalesce(ledger.target_project_id,route.project_id) AS target_project_id,
  ledger.actor_user_id,ledger.snapshot,ledger.snapshot_sha256,ledger.attempt_count,ledger.record_kind,ledger.record_id,
  ledger.enqueue_order,project.project_path,project.upstream_project_id,
  CASE WHEN (ledger.snapshot#>>'{record,deleted}')::boolean THEN
      CASE ledger.snapshot->>'subjectKind' WHEN 'TOPO_LINE' THEN 10 WHEN 'BOULDER' THEN 11 ELSE 12 END
    WHEN ledger.origin IN ('BASELINE','STRUCTURAL') AND ledger.snapshot->>'subjectKind'='CONTAINER_PLACE' THEN 0
    WHEN ledger.origin IN ('BASELINE','STRUCTURAL') AND ledger.snapshot->>'subjectKind'='BOULDER' THEN 1
    WHEN ledger.origin IN ('BASELINE','STRUCTURAL') THEN 2 ELSE 3 END AS priority,
  CASE WHEN ledger.origin IN ('BASELINE','STRUCTURAL') THEN coalesce((ledger.snapshot#>>'{record,depth}')::int,container.depth)*
    CASE WHEN (ledger.snapshot#>>'{record,deleted}')::boolean THEN -1 ELSE 1 END END AS depth_order`;
const CANDIDATE_SOURCE=`FROM rockdev.service_projection_ledger_v6 ledger
  LEFT JOIN rockdev.development_place_containers container
    ON ledger.record_kind='PLACE' AND container.id=ledger.record_id
  LEFT JOIN LATERAL(SELECT route.project_id FROM rockdev.current_field_project_route route
    JOIN rockdev.mergin_projects selected ON selected.id=route.project_id
    WHERE route.accepts_new_work AND selected.enabled AND selected.field_schema_version='rockdev-field-v5'
    ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1) route
    ON ledger.target_project_id IS NULL
  JOIN rockdev.mergin_projects project ON project.id=coalesce(ledger.target_project_id,route.project_id)`;
// Nothing else of the project is publishing: no other version of it, no subject projection.
const PROJECT_READY=`project.enabled AND project.field_schema_version='rockdev-field-v5'
  AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 active
    WHERE active.target_project_id=project.id AND active.state='PUBLISHING')
  AND NOT EXISTS(SELECT 1 FROM rockdev.subject_projection_work_v5 old JOIN rockdev.subject_projection_intents_v5 intent
    ON intent.id=old.intent_id WHERE intent.target_project_id=project.id
      AND old.status IN ('PUBLISHING','MERGIN_COMMITTED'))`;

// A parent waiting for a transport retry will be absent from this version.
// Keep children queued until the same project can publish their parent.
export const PARENT_AVAILABLE=`NOT EXISTS (
  SELECT 1 FROM rockdev.service_projection_ledger_v6 parent
  WHERE parent.record_kind='PLACE'
    AND parent.record_id=coalesce(ledger.snapshot#>>'{record,parent_feature_id}',ledger.snapshot#>>'{record,boulder_source_feature_id}')::uuid
    AND (parent.target_project_id=project.id OR parent.target_project_id IS NULL)
    AND parent.state='PENDING' AND parent.next_attempt_at>statement_timestamp()
    AND (ledger.snapshot#>>'{record,deleted}')::boolean IS NOT TRUE
    AND (parent.snapshot#>>'{record,deleted}')::boolean IS NOT TRUE)`;

// A failed insert may have preceded its parent. Only a new, verified native
// parent receipt can make that same immutable snapshot eligible again. Never
// replay superseded work, deletes, uncertain pushes, or committed children.
export const WAKE_CHILDREN=`UPDATE rockdev.service_projection_ledger_v6 child
  SET state='PENDING',next_attempt_at=clock_timestamp(),failure_code='parent_published'
  FROM rockdev.service_projection_ledger_v6 parent
  WHERE parent.mutation_id=ANY($1::uuid[]) AND parent.state='VERIFIED' AND parent.record_kind='PLACE'
    AND parent.target_project_id=child.target_project_id AND parent.native_version IS NOT NULL
    AND (parent.snapshot#>>'{record,deleted}')::boolean IS NOT TRUE
    AND coalesce(parent.snapshot#>>'{record,source_feature_id}',parent.snapshot#>>'{record,id}')=
        coalesce(child.snapshot#>>'{record,parent_feature_id}',child.snapshot#>>'{record,boulder_source_feature_id}')
    AND child.state='FAILED' AND child.failure_code='field_schema_rejected'
    AND child.publication_batch_id IS NULL AND child.native_version IS NULL AND child.native_receipt IS NULL
    AND child.verified_at IS NULL AND child.lease_owner IS NULL AND child.attempt_count<1000
    AND (child.snapshot#>>'{record,deleted}')::boolean IS NOT TRUE
    AND NOT EXISTS (SELECT 1 FROM rockdev.service_projection_ledger_v6 newer
      WHERE newer.record_kind=child.record_kind AND newer.record_id=child.record_id
        AND (newer.target_project_id IS NULL OR newer.target_project_id=child.target_project_id)
        AND newer.enqueue_order>child.enqueue_order)`;

const backoffSeconds=(attempts:number)=>Math.min(900,5*2**Math.min(8,Math.max(0,attempts-1)));
const failureCode=(error:unknown)=>error instanceof TerminalPublicationError?error.code:
  `retry_${error instanceof Error?error.constructor.name:"unknown"}`.toLowerCase().replaceAll(/[^a-z0-9_-]/gu,"_").slice(0,128);
const sha256=(bytes:string|Uint8Array)=>createHash("sha256").update(bytes).digest("hex");

/** The order in which publishing one entry at a time would have claimed these entries: the
 * highest-priority entry whose earlier entries of the same record are already published. */
export function applicationOrder<T extends {record_kind:string;record_id:string;enqueue_order:string;
  priority:number;depth_order:number|null}>(rows:readonly T[]):T[]{
  const sorted=[...rows].sort((left,right)=>left.priority-right.priority||
    (left.depth_order??Number.POSITIVE_INFINITY)-(right.depth_order??Number.POSITIVE_INFINITY)||
    Number(left.enqueue_order)-Number(right.enqueue_order));
  const record=(row:T)=>`${row.record_kind}:${row.record_id}`;
  const queues=new Map<string,number[]>();
  for(const row of sorted)queues.set(record(row),[...(queues.get(record(row))??[]),Number(row.enqueue_order)]);
  for(const queue of queues.values())queue.sort((left,right)=>left-right);
  const ordered:T[]=[];
  while(sorted.length){
    const index=sorted.findIndex(row=>queues.get(record(row))![0]===Number(row.enqueue_order));
    const [row]=sorted.splice(index,1);
    queues.get(record(row!))!.shift();ordered.push(row!);
  }
  return ordered;
}

export class MerginServiceProjectionPublisher {
  private batchSchema=false;
  constructor(private readonly pool:Pool,private readonly leases:HttpPlatformMerginServiceWriterProvider,
    private readonly transport:MerginCeOfflinePublisherTransport,
    private readonly workerId:string,private readonly recoverySeconds=300){}

  async runOnce():Promise<ServiceProjectionResult>{
    if(!await this.ledgerReady())return {status:"IDLE"};
    const echo=await this.acknowledgeNextEcho();
    if(echo)return echo;
    return this.publishNext();
  }

  /** Verifies the next native echo of the field project; undefined when none is due. */
  async verifyNextEcho():Promise<ServiceProjectionResult|undefined>{
    if(!await this.ledgerReady())return undefined;
    return this.acknowledgeNextEcho();
  }

  /**
   * Publishes the next ready batch without verifying an echo first. The worker verifies echoes
   * on their own cadence, so a backlog of echoes (or one that cannot be verified) never holds
   * publication back.
   */
  async publishNext():Promise<ServiceProjectionResult>{
    if(!await this.ledgerReady())return {status:"IDLE"};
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
    const client=await this.pool.connect();let claim:Claim|undefined,committed=false;
    try{
      claim=await this.claim(client);
      if(!claim)return {status:"IDLE"};
      const invalid:Rejection[]=[];
      for(const member of claim.members){
        try{
          const snapshot=ServiceProjectionSnapshotV6Schema.parse(member.snapshot);
          if(snapshot.mutationId!==member.mutationId||snapshot.actorUserId!==member.actorUserId||
            sha256(canonicalJson(snapshot))!==member.snapshotSha256)
            invalid.push({mutationId:member.mutationId,error:new TerminalPublicationError("service_projection_invalid",
              "Retained snapshot digest differs")});
        }catch(error){invalid.push({mutationId:member.mutationId,error});}
      }
      // A retried batch may already be in Mergin: it is never split before a listing proves otherwise.
      const before=(rejected:Rejection[])=>claim!.retry?this.settleFailure(client,claim!,rejected[0]!.error):
        this.settleRejected(client,claim!,rejected);
      if(invalid.length)return await before(invalid);
      const fullListing=claim.retry||claim.members.some(member=>member.attemptCount>1);
      // A full listing is read anyway on a retry, so it removes whatever markers are due.
      const prune=await this.pruneCandidates(client,claim.projectId,fullListing?1:PRUNE_MINIMUM);
      const lease=await this.leases.lease(claim.projectId);
      const ids=claim.members.map(member=>member.mutationId);
      const authored=await client.query<{mutation_id:string}>(`UPDATE rockdev.service_projection_ledger_v6
        SET native_service_author=$2 WHERE mutation_id=ANY($1::uuid[]) AND state='PUBLISHING' AND lease_owner=$3
          AND (native_service_author IS NULL OR native_service_author=$2) RETURNING mutation_id`,
      [ids,lease.login,this.workerId]);
      if(authored.rows.length!==ids.length)
        return await before(ids.filter(id=>!authored.rows.some(row=>row.mutation_id===id))
          .map(mutationId=>({mutationId,error:new Error("Service writer differs from the entry's native author")})));
      const publication=await this.transport.publishServiceProjectionBatch({projectPath:claim.projectPath,
        upstreamProjectId:claim.upstreamProjectId,credential:lease,
        snapshots:claim.members.map(member=>ServiceProjectionSnapshotV6Schema.parse(member.snapshot)),
        firstAttempt:!fullListing,prune:prune.map(({path,size,checksum})=>({path,size,checksum}))});
      // REJECTED follows a listing without any member's marker (on a retry too): nothing committed.
      if(publication.status==="REJECTED")return await this.settleRejected(client,claim,publication.rejected);
      if(publication.status==="CONFLICT")return await this.settleConflict(client,claim,publication.conflicts);
      if(publication.status==="RETAINED")return await this.settleRetained(client,claim,publication.retained);
      committed=true;
      return await this.recordPublication(client,claim,publication,prune);
    }catch(error){
      if(!claim)throw error;
      // The members stay PUBLISHING under this batch; after the lease they are retried as one.
      if(committed||error instanceof PublicationCommitUncertainError)return {status:"RETRY",
        mutationId:claim.members[0]!.mutationId,failureCode:committed?"publication_receipt_failed":"publication_commit_uncertain",
        ...this.size(claim)};
      return await this.settleFailure(client,claim,error);
    }finally{
      if(claim)await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",
        [merginProjectPublishLock(claim.projectId)]).catch(()=>undefined);
      client.release();
    }
  }

  private size(claim:Claim){return claim.members.length>1?{batchSize:claim.members.length}:{};}

  private async ledgerReady():Promise<boolean>{
    if(this.batchSchema)return true;
    const row=(await this.pool.query<{ledger:boolean;batches:boolean}>(`SELECT
      to_regclass('rockdev.service_projection_ledger_v6') IS NOT NULL AS ledger,
      EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('rockdev.service_projection_ledger_v6')
        AND attname='publication_batch_ordinal' AND NOT attisdropped) AS batches`)).rows[0];
    if(!row?.ledger)return false;
    if(!row.batches)throw new ServiceProjectionBatchSchemaMissingError();
    this.batchSchema=true;return true;
  }

  private async recordPublication(client:PoolClient,claim:Claim,publication:{status:"PUBLISHED"|"COMMITTED";
    projectVersion:number;author:string;pruned:string[];absent:string[]},prune:PruneCandidate[]):Promise<ServiceProjectionResult>{
    const batched=claim.members.length>1,ids=claim.members.map(member=>member.mutationId);
    const receipts=claim.members.map(member=>JSON.stringify({schemaVersion:6,
      contract:"topomare.rockdev.service-projection-receipt.v6",mutationId:member.mutationId,projectId:claim.projectId,
      projectVersion:publication.projectVersion,nativeServiceAuthor:publication.author,humanActorUserId:member.actorUserId,
      snapshotSha256:member.snapshotSha256,
      markerSha256:sha256(serviceProjectionMarkerBytes(ServiceProjectionSnapshotV6Schema.parse(member.snapshot))),
      ...(batched?{publicationBatchId:claim.batchId,publicationBatchOrdinal:member.ordinal,
        publicationBatchSize:claim.members.length}:{})}));
    await client.query("BEGIN");
    try{
      const verified=await client.query<{mutation_id:string}>(`UPDATE rockdev.service_projection_ledger_v6 ledger
        SET state='VERIFIED',native_service_author=$2,native_version=$3,native_receipt=member.receipt,
          verified_at=clock_timestamp(),lease_owner=NULL,lease_expires_at=NULL,failure_code=NULL
        FROM unnest($1::uuid[],$4::jsonb[]) AS member(id,receipt)
        WHERE ledger.mutation_id=member.id AND ledger.state='PUBLISHING' AND ledger.lease_owner=$5
          AND ledger.publication_batch_id=$6
        RETURNING ledger.mutation_id`,
      [ids,publication.author,publication.projectVersion,receipts,this.workerId,claim.batchId]);
      if(verified.rows.length!==ids.length){
        // Intake can verify the exact native marker before the publisher
        // persists its receipt. Both processes converge on one ledger row.
        const missing=claim.members.filter(member=>!verified.rows.some(row=>row.mutation_id===member.mutationId));
        const echoes=(await client.query<{mutation_id:string;state:string;native_service_author:string;
          native_version:string;snapshot_sha256:string}>(`SELECT mutation_id,state,native_service_author,
          native_version,snapshot_sha256 FROM rockdev.service_projection_ledger_v6
          WHERE mutation_id=ANY($1::uuid[])`,[missing.map(member=>member.mutationId)])).rows;
        for(const member of missing){
          const echo=echoes.find(row=>row.mutation_id===member.mutationId);
          if(echo?.state!=="VERIFIED"||echo.native_service_author!==publication.author||
            Number(echo.native_version)!==publication.projectVersion||echo.snapshot_sha256!==member.snapshotSha256)
            throw Error("Service projection claim changed before receipt");
        }
      }
      if(claim.members.some(member=>(member.snapshot as {recordKind:string}).recordKind==="PLACE"))
        await client.query(WAKE_CHILDREN,[ids]);
      const byPath=new Map(prune.map(item=>[item.path,item]));
      const recorded:Array<[PruneCandidate,number|null]>=[];
      for(const [paths,version] of [[publication.pruned,publication.projectVersion],[publication.absent,null]] as const)
        for(const path of paths){
          // A commit found on retry may have removed markers another claim chose.
          const item=byPath.get(path)??(publication.status==="COMMITTED"&&version!==null?
            await this.verifiedMarker(client,claim.projectId,path):undefined);
          if(!item)throw Error("Pruned marker was not a candidate");
          recorded.push([item,version]);
        }
      if(recorded.length)await client.query(`INSERT INTO rockdev.service_projection_marker_prunes(mutation_id,project_id,
        pruned_by_mutation_id,pruned_in_version,marker_path,marker_size,marker_sha1)
        SELECT item.mutation_id,$1,$2,item.version,item.path,item.size,item.sha1
        FROM unnest($3::uuid[],$4::bigint[],$5::text[],$6::int[],$7::text[]) AS item(mutation_id,version,path,size,sha1)
        ON CONFLICT (mutation_id) DO NOTHING`,
      [claim.projectId,ids[0],recorded.map(([item])=>item.mutationId),recorded.map(([,version])=>version),
        recorded.map(([item])=>item.path),recorded.map(([item])=>item.size),recorded.map(([item])=>item.checksum)]);
      await client.query("COMMIT");
      return {status:"VERIFIED",mutationId:ids[0]!,projectVersion:publication.projectVersion,...this.size(claim)};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
  }

  private async verifiedMarker(client:PoolClient,projectId:string,path:string):Promise<PruneCandidate|undefined>{
    const mutationId=/^service-projections-v6\/([0-9a-f-]{36})\.json$/u.exec(path)?.[1];
    if(!mutationId||serviceProjectionMarkerPath(mutationId)!==path)return undefined;
    const row=(await client.query<{snapshot:unknown}>(`SELECT snapshot FROM rockdev.service_projection_ledger_v6
      WHERE mutation_id=$1 AND target_project_id=$2 AND state='VERIFIED'`,[mutationId,projectId])).rows[0];
    if(!row)return undefined;
    const bytes=serviceProjectionMarkerBytes(ServiceProjectionSnapshotV6Schema.parse(row.snapshot));
    return {mutationId,path,size:bytes.length,checksum:createHash("sha1").update(bytes).digest("hex")};
  }

  // Members that cannot be published take their own outcome, as they would have alone; the rest
  // return to PENDING untouched and form the next batch. When every member fails, the cause is
  // the batch rather than its members: only the first takes the failure, as one-at-a-time would.
  private async settleRejected(client:PoolClient,claim:Claim,rejected:readonly Rejection[]):Promise<ServiceProjectionResult>{
    const ordered=claim.members.flatMap(member=>rejected.filter(item=>item.mutationId===member.mutationId)
      .slice(0,1).map(item=>({member,error:item.error})));
    const blamed=claim.members.length>1&&ordered.length===claim.members.length?ordered.slice(0,1):ordered;
    const first=blamed[0]!,terminal=(item:typeof first)=>item.error instanceof TerminalPublicationError||
      item.member.attemptCount>=1000;
    const code=(item:typeof first)=>item.error instanceof TerminalPublicationError?item.error.code:
      item.member.attemptCount>=1000?"attempt_limit":failureCode(item.error);
    await client.query("BEGIN");
    try{
      for(const item of blamed)await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state=$2,
        lease_owner=NULL,lease_expires_at=NULL,failure_code=$3,publication_batch_id=NULL,publication_batch_ordinal=NULL,
        next_attempt_at=clock_timestamp()+($4::text||' seconds')::interval
        WHERE mutation_id=$1 AND state='PUBLISHING' AND lease_owner=$5`,
      [item.member.mutationId,terminal(item)?"FAILED":"PENDING",code(item),backoffSeconds(item.member.attemptCount),this.workerId]);
      await this.release(client,claim.members.filter(member=>!blamed.some(item=>item.member===member)));
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    return {status:terminal(first)?"FAILED":"RETRY",mutationId:first.member.mutationId,failureCode:code(first),...this.size(claim)};
  }

  // Unpublished members go back as they were: no attempt spent, ready now.
  private async release(client:PoolClient,members:readonly Member[]){
    if(members.length)await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='PENDING',
      lease_owner=NULL,lease_expires_at=NULL,attempt_count=greatest(attempt_count-1,0),next_attempt_at=clock_timestamp(),
      failure_code='batch_member_released',publication_batch_id=NULL,publication_batch_ordinal=NULL
      WHERE mutation_id=ANY($1::uuid[]) AND state='PUBLISHING' AND lease_owner=$2`,
    [members.map(member=>member.mutationId),this.workerId]);
  }

  // A marker of the same path with other bytes is already in Mergin. A fresh batch fails only
  // those members; a retried batch may have committed some of its markers, so it fails whole.
  private async settleConflict(client:PoolClient,claim:Claim,conflicts:readonly string[]):Promise<ServiceProjectionResult>{
    if(!claim.retry)return this.settleRejected(client,claim,conflicts.map(mutationId=>({mutationId,
      error:new TerminalPublicationError("publication_marker_conflict","Service projection marker differs")})));
    return this.failWhole(client,claim,"publication_marker_conflict");
  }

  // Some members' markers are in Mergin from an earlier push that may have committed (one
  // entry at a time, before batches). Each such member becomes its own unresolved batch, found
  // in its exact version on the next cycle; the others are released.
  private async settleRetained(client:PoolClient,claim:Claim,retained:readonly string[]):Promise<ServiceProjectionResult>{
    if(claim.retry)return this.failWhole(client,claim,"publication_batch_partial");
    await client.query("BEGIN");
    try{
      for(const mutationId of retained)await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='PENDING',
        lease_owner=NULL,lease_expires_at=NULL,attempt_count=greatest(attempt_count-1,0),next_attempt_at=clock_timestamp(),
        failure_code=NULL,publication_batch_id=$2,publication_batch_ordinal=0
        WHERE mutation_id=$1 AND state='PUBLISHING' AND lease_owner=$3`,[mutationId,randomUUID(),this.workerId]);
      await this.release(client,claim.members.filter(member=>!retained.includes(member.mutationId)));
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    return {status:"RETRY",mutationId:retained[0]!,failureCode:"publication_marker_retained",...this.size(claim)};
  }

  private async failWhole(client:PoolClient,claim:Claim,code:string):Promise<ServiceProjectionResult>{
    await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='FAILED',lease_owner=NULL,
      lease_expires_at=NULL,failure_code=$2 WHERE mutation_id=ANY($1::uuid[]) AND state='PUBLISHING' AND lease_owner=$3`,
    [claim.members.map(member=>member.mutationId),code,this.workerId]);
    return {status:"FAILED",mutationId:claim.members[0]!.mutationId,failureCode:code,...this.size(claim)};
  }

  // A failure of the whole publication before Mergin could commit it. Each member backs off by
  // its own attempts, as it would have alone. A terminal failure of a fresh batch fails only its
  // first member (the rest are released); a retried batch fails or waits as one, keeping its id.
  private async settleFailure(client:PoolClient,claim:Claim,error:unknown):Promise<ServiceProjectionResult>{
    const terminal=error instanceof TerminalPublicationError,code=failureCode(error);
    const lead=claim.members[0]!,ids=claim.members.map(member=>member.mutationId);
    if(claim.retry&&(terminal||claim.members.some(member=>member.attemptCount>=1000)))
      return this.failWhole(client,claim,terminal?code:"attempt_limit");
    if(terminal)return this.settleRejected(client,claim,[{mutationId:lead.mutationId,error}]);
    // A retried batch waits as one (its members are claimed together); fresh members each by their own attempts.
    const together=backoffSeconds(Math.max(...claim.members.map(member=>member.attemptCount)));
    await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET
      state=CASE WHEN attempt_count>=1000 THEN 'FAILED' ELSE 'PENDING' END,
      failure_code=CASE WHEN attempt_count>=1000 THEN 'attempt_limit' ELSE $2 END,
      lease_owner=NULL,lease_expires_at=NULL,
      publication_batch_id=CASE WHEN $4 THEN publication_batch_id END,
      publication_batch_ordinal=CASE WHEN $4 THEN publication_batch_ordinal END,
      next_attempt_at=clock_timestamp()+((CASE WHEN $4 THEN $5::int
        ELSE least(900,5*power(2,least(8,greatest(0,attempt_count-1))))::int END)::text||' seconds')::interval
      WHERE mutation_id=ANY($1::uuid[]) AND state='PUBLISHING' AND lease_owner=$3`,
    [ids,code,this.workerId,claim.retry,together]);
    const limited=lead.attemptCount>=1000;
    return {status:limited?"FAILED":"RETRY",mutationId:lead.mutationId,failureCode:limited?"attempt_limit":code,
      ...this.size(claim)};
  }

  private async pruneCandidates(client:PoolClient,projectId:string,minimum:number):Promise<PruneCandidate[]>{
    const available=(await client.query<{available:boolean}>(
      "SELECT to_regclass('rockdev.service_projection_marker_prunes') IS NOT NULL AS available")).rows[0]?.available;
    if(!available)return [];
    const rows=(await client.query<{mutation_id:string;snapshot:unknown}>(`
      WITH newest AS (SELECT native_version FROM rockdev.service_projection_ledger_v6
        WHERE target_project_id=$1 AND state='VERIFIED' AND native_version IS NOT NULL
        ORDER BY native_version DESC LIMIT $3),
      kept AS (SELECT greatest(min(native_version),max(native_version)-$2+1) AS from_version FROM newest)
      SELECT ledger.mutation_id,ledger.snapshot FROM rockdev.service_projection_ledger_v6 ledger,kept
      WHERE ledger.target_project_id=$1 AND ledger.state='VERIFIED' AND ledger.native_version<kept.from_version
        AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_marker_prunes pruned WHERE pruned.mutation_id=ledger.mutation_id)
      ORDER BY ledger.native_version,ledger.mutation_id LIMIT $4`,
    [projectId,PRUNE_KEEP_VERSIONS,PRUNE_KEEP_MARKERS,PRUNE_MAXIMUM])).rows;
    if(rows.length<minimum)return [];
    return rows.map(row=>{
      const bytes=serviceProjectionMarkerBytes(ServiceProjectionSnapshotV6Schema.parse(row.snapshot));
      return {mutationId:row.mutation_id,path:serviceProjectionMarkerPath(row.mutation_id),size:bytes.length,
        checksum:createHash("sha1").update(bytes).digest("hex")};
    });
  }

  // The next native version after the intake cursor, verified as a unit: every verified entry
  // recorded in it, replayed in publication order on the prior GeoPackage.
  private async acknowledgeNextEcho():Promise<ServiceProjectionResult|undefined>{
    const project=(await this.pool.query<{id:string;project_path:string;upstream_project_id:string;
      provider_namespace:string;last_reconciled_version:string}>(`SELECT id,project_path,upstream_project_id,
      provider_namespace,last_reconciled_version FROM rockdev.mergin_projects
      WHERE id='rockdev-field-v5' AND enabled`)).rows[0];
    if(!project)return undefined;
    const projectVersion=Number(project.last_reconciled_version)+1;
    const rows=(await this.pool.query<{mutation_id:string;actor_user_id:string|null;snapshot:unknown;
      snapshot_sha256:string;marker_sha256:string;native_service_author:string;native_receipt:unknown;
      publication_batch_id:string|null;publication_batch_ordinal:number|null}>(`
      SELECT mutation_id,actor_user_id,snapshot,snapshot_sha256,marker_sha256,native_service_author,native_receipt,
        publication_batch_id,publication_batch_ordinal
      FROM rockdev.service_projection_ledger_v6
      WHERE target_project_id=$1 AND state='VERIFIED' AND native_version=$2
      ORDER BY publication_batch_ordinal NULLS LAST,enqueue_order LIMIT $3`,
    [project.id,projectVersion,BATCH_MAXIMUM+1])).rows;
    if(!rows.length)return undefined;
    const batched=rows.length>1,batchId=rows[0]!.publication_batch_id;
    if(rows.length>BATCH_MAXIMUM||batched&&(!batchId||rows.some(row=>row.publication_batch_id!==batchId)||
      new Set(rows.map(row=>row.publication_batch_ordinal)).size!==rows.length))
      throw Error("Service projection version is shared by unrelated mutations");
    const author=rows[0]!.native_service_author;
    const members=rows.map(row=>{
      const snapshot=ServiceProjectionSnapshotV6Schema.parse(row.snapshot);
      const snapshotSha256=sha256(canonicalJson(snapshot)),markerSha256=sha256(serviceProjectionMarkerBytes(snapshot));
      const retained=row.native_receipt as Record<string,unknown>|null;
      if(snapshot.mutationId!==row.mutation_id||snapshot.actorUserId!==row.actor_user_id||
        snapshotSha256!==row.snapshot_sha256||markerSha256!==row.marker_sha256||
        retained?.mutationId!==row.mutation_id||retained.projectVersion!==projectVersion||
        retained.snapshotSha256!==snapshotSha256||retained.markerSha256!==markerSha256||
        retained.nativeServiceAuthor!==row.native_service_author||row.native_service_author!==author||
        batched&&(retained.publicationBatchId!==batchId||retained.publicationBatchOrdinal!==row.publication_batch_ordinal||
          retained.publicationBatchSize!==rows.length))
        throw Error("Service projection ledger receipt differs from committed snapshot");
      return {row,snapshot,snapshotSha256,markerSha256};
    });
    const lease=await this.leases.lease(project.id);
    if(lease.login!==author)throw Error("Service projection writer lease differs from native author");
    const evidence=await this.transport.verifyNativeServiceProjectionBatch({projectPath:project.project_path,
      upstreamProjectId:project.upstream_project_id,credential:lease,
      snapshots:members.map(member=>member.snapshot),projectVersion});
    if(evidence.merginAuthor!==author||evidence.markers.length!==members.length||
      evidence.markers.some((marker,index)=>marker.ledgerId!==members[index]!.row.mutation_id||
        marker.sha256!==members[index]!.markerSha256))
      throw Error("Service projection native evidence differs from ledger");
    const ids=members.map(member=>member.row.mutation_id);
    const recordedPrunes=(await this.pool.query<{marker_path:string;marker_size:number;marker_sha1:string}>(
      `SELECT marker_path,marker_size,marker_sha1 FROM rockdev.service_projection_marker_prunes
       WHERE pruned_by_mutation_id=ANY($1::uuid[]) AND pruned_in_version=$2`,
      [ids,projectVersion]).catch(()=>({rows:[]}))).rows;
    const recorded=recordedPrunes.map(row=>`${row.marker_path}|${row.marker_size}|${row.marker_sha1}`).sort().join("\n");
    const removed=evidence.prunedMarkers.map(item=>`${item.path}|${item.size}|${item.checksum}`).sort().join("\n");
    if(recorded!==removed)throw Error("Service projection removed markers differ from the recorded prunes");
    const lead=members[0]!;
    const payload={schemaVersion:1,provenanceKind:batched?BATCH_ECHO_KIND:SINGLE_ECHO_KIND,
      providerNamespace:project.provider_namespace,projectId:project.id,
      upstreamProjectId:project.upstream_project_id,projectPath:project.project_path,
      projectVersion:evidence.projectVersion,previousProjectVersion:evidence.projectVersion-1,
      fieldSchemaVersion:"rockdev-field-v5",versionManifestSha256:evidence.versionManifestSha256,
      merginAuthor:evidence.merginAuthor,sourceGeoPackagePath:"rockdev.gpkg",
      sourceGeoPackageSize:evidence.sourceGeoPackageSize,
      sourceGeoPackageSha1:evidence.sourceGeoPackageSha1,
      sourceGeoPackageSha256:evidence.sourceGeoPackageSha256,sourceChangeKind:"UPDATED",
      ...(batched?{publicationBatchId:batchId}:{ledgerId:lead.row.mutation_id,snapshotSha256:lead.snapshotSha256,
        markerSha256:lead.markerSha256}),
      publicationMarkers:evidence.markers,prunedMarkers:evidence.prunedMarkers,changes:[]};
    const changesetSha256=sha256(canonicalJson(payload));
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const cursor=(await client.query<{last_reconciled_version:string}>(
        "SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1 FOR UPDATE",
        [project.id])).rows[0];
      if(Number(cursor?.last_reconciled_version)!==evidence.projectVersion-1){
        await client.query("ROLLBACK");return undefined;
      }
      const ledger=(await client.query<{mutation_id:string;state:string;native_version:string;marker_sha256:string}>(
        `SELECT mutation_id,state,native_version,marker_sha256 FROM rockdev.service_projection_ledger_v6
         WHERE mutation_id=ANY($1::uuid[]) FOR UPDATE`,[ids])).rows;
      if(ledger.length!==members.length||members.some(member=>{
        const row=ledger.find(item=>item.mutation_id===member.row.mutation_id);
        return row?.state!=="VERIFIED"||Number(row.native_version)!==evidence.projectVersion||
          row.marker_sha256!==member.markerSha256;
      }))throw Error("Service projection ledger changed during echo verification");
      const batch=(await client.query<{id:string}>(`INSERT INTO rockdev.intake_batches(
        project_id,project_version,field_schema_version,changeset_sha256,
        version_manifest_sha256,source_geopackage_path,source_geopackage_size,
        source_geopackage_sha1,source_geopackage_sha256,source_change_kind,
        native_changeset_sha256,mergin_author,actor_user_id,payload,outcome,
        provenance_kind,change_count,applied_count,quarantined_count,finalized_at)
        VALUES($1,$2,'rockdev-field-v5',$3,$4,'rockdev.gpkg',$5,$6,$7,'UPDATED',NULL,
          $8,$9,$10::jsonb,'APPLIED',$11,0,0,0,
          clock_timestamp()) RETURNING id`,[project.id,evidence.projectVersion,
          changesetSha256,evidence.versionManifestSha256,evidence.sourceGeoPackageSize,
          evidence.sourceGeoPackageSha1,evidence.sourceGeoPackageSha256,
          evidence.merginAuthor,batched?null:lead.row.actor_user_id,JSON.stringify(payload),payload.provenanceKind])).rows[0];
      for(const member of members)await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,
        target_type,target_id,detail) VALUES($1,'rockdev-service-projection-publisher',
        'rockdev.service_projection.native_echo_verified','rockdev.collaboration_mutation',$2,$3::jsonb)`,
      [member.row.actor_user_id,member.row.mutation_id,JSON.stringify({projectId:project.id,
        projectVersion:evidence.projectVersion,intakeBatchId:batch?.id,
        nativeManifestSha256:evidence.versionManifestSha256,
        sourceGeoPackageSha256:evidence.sourceGeoPackageSha256,markerSha256:member.markerSha256,
        ...(batched?{publicationBatchId:batchId,publicationBatchSize:members.length}:{})})]);
      await client.query("COMMIT");
      return {status:"ECHO_VERIFIED",mutationId:lead.row.mutation_id,projectVersion:evidence.projectVersion,
        ...(batched?{batchSize:members.length}:{})};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  private async claim(client:PoolClient):Promise<Claim|undefined>{
    await client.query("BEGIN");let locked:string|undefined;
    try{
      // An expired lease returns its members to PENDING. They keep their batch: the push
      // may have committed, so they are retried together before anything else.
      await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='PENDING',
        lease_owner=NULL,lease_expires_at=NULL,next_attempt_at=clock_timestamp()
        WHERE state='PUBLISHING' AND lease_expires_at<clock_timestamp()`);
      // Every snapshot is the record's complete state at that mutation, so an
      // unpublished snapshot followed by a later one of the same record for
      // the same project has nothing left to say: publish the latest only.
      // An entry of an unresolved batch may already be in Mergin and is never superseded.
      await client.query(`UPDATE rockdev.service_projection_ledger_v6 old SET state='SUPERSEDED',
        lease_owner=NULL,lease_expires_at=NULL,failure_code='superseded_by_later_snapshot'
        WHERE old.state='PENDING' AND old.publication_batch_id IS NULL
          AND EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 later
          WHERE later.record_kind=old.record_kind AND later.record_id=old.record_id
            AND later.target_project_id IS NOT DISTINCT FROM old.target_project_id
            AND later.state='PENDING' AND later.enqueue_order>old.enqueue_order)`);
      const plan=await this.unresolvedBatch(client)??await this.freshBatch(client);
      if(!plan){await client.query("COMMIT");return undefined;}
      const lock=await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended($1::text,0)) locked",
        [merginProjectPublishLock(plan.projectId)]);
      if(!lock.rows[0]?.locked){await client.query("ROLLBACK");return undefined;}
      locked=plan.projectId;
      const updated=await client.query(`UPDATE rockdev.service_projection_ledger_v6 ledger SET state='PUBLISHING',
        target_project_id=$1,attempt_count=ledger.attempt_count+1,lease_owner=$2,
        lease_expires_at=clock_timestamp()+($3::text||' seconds')::interval,failure_code=NULL,
        publication_batch_id=$4,publication_batch_ordinal=member.ordinal
        FROM unnest($5::uuid[],$6::int[]) AS member(id,ordinal)
        WHERE ledger.mutation_id=member.id AND ledger.state='PENDING'`,
      [plan.projectId,this.workerId,this.recoverySeconds,plan.batchId,plan.members.map(member=>member.mutationId),
        plan.members.map(member=>member.ordinal)]);
      if(updated.rowCount!==plan.members.length)throw Error("Service projection claim changed");
      await client.query("COMMIT");
      return {...plan,members:plan.members.map(member=>({...member,attemptCount:member.attemptCount+1}))};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);
      if(locked)await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",
        [merginProjectPublishLock(locked)]).catch(()=>undefined);throw error;}
  }

  // The oldest batch whose push may have committed, with exactly its members, once all are due.
  private async unresolvedBatch(client:PoolClient):Promise<Claim|undefined>{
    const head=(await client.query<{publication_batch_id:string}>(`SELECT ledger.publication_batch_id
      FROM rockdev.service_projection_ledger_v6 ledger
      JOIN rockdev.mergin_projects project ON project.id=ledger.target_project_id
      WHERE ledger.state='PENDING' AND ledger.publication_batch_id IS NOT NULL AND ${PROJECT_READY}
      GROUP BY ledger.publication_batch_id HAVING bool_and(ledger.next_attempt_at<=clock_timestamp())
      ORDER BY min(ledger.enqueue_order) LIMIT 1`)).rows[0];
    if(!head)return undefined;
    const rows=(await client.query<CandidateRow&{state:string;publication_batch_ordinal:number}>(`
      SELECT ${CANDIDATE_COLUMNS},ledger.state,ledger.publication_batch_ordinal
      ${CANDIDATE_SOURCE}
      WHERE ledger.publication_batch_id=$1 ORDER BY ledger.publication_batch_ordinal
      FOR UPDATE OF ledger`,[head.publication_batch_id])).rows;
    if(!rows.length||rows.length>BATCH_MAXIMUM||rows.some(row=>row.state!=="PENDING"||
      row.target_project_id!==rows[0]!.target_project_id)||
      new Set(rows.map(row=>row.publication_batch_ordinal)).size!==rows.length){
      // Only an operator can split a batch (for example by retrying some of its failed members).
      // Its pending members cannot be proven against one version any more: they fail, visibly,
      // instead of holding every later publication of the project.
      await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='FAILED',
        failure_code='publication_batch_inconsistent' WHERE publication_batch_id=$1 AND state='PENDING'`,
      [head.publication_batch_id]);
      return this.unresolvedBatch(client);
    }
    const first=rows[0]!;
    return {batchId:head.publication_batch_id,projectId:first.target_project_id,projectPath:first.project_path,
      upstreamProjectId:first.upstream_project_id,retry:true,members:rows.map(row=>({mutationId:row.mutation_id,
        actorUserId:row.actor_user_id,snapshot:row.snapshot,snapshotSha256:row.snapshot_sha256,
        attemptCount:row.attempt_count,ordinal:row.publication_batch_ordinal}))};
  }

  // Every ready pending entry of the head entry's project that today's one-at-a-time claim
  // could take, in the order it would take them: an entry joins only when each earlier
  // unpublished entry of its record (pending or publishing) is itself in the batch. A FAILED entry is
  // terminal and every snapshot is the record's complete state, so it never holds back a later one
  // (2026-11-09: 678 corrected problems sat behind schema-rejected priors until superseded by hand).
  private async freshBatch(client:PoolClient):Promise<Claim|undefined>{
    const direct=(await client.query<CandidateRow>(`SELECT ${CANDIDATE_COLUMNS} ${CANDIDATE_SOURCE}
      WHERE ledger.state='PENDING' AND ledger.next_attempt_at<=clock_timestamp() AND ledger.publication_batch_id IS NULL AND ${PARENT_AVAILABLE}
        AND ${PROJECT_READY}
        AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 held
          WHERE held.target_project_id=project.id AND held.state='PENDING' AND held.publication_batch_id IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 prior
          WHERE (prior.target_project_id=project.id OR prior.target_project_id IS NULL)
            AND prior.record_kind=ledger.record_kind AND prior.record_id=ledger.record_id
            AND prior.enqueue_order<ledger.enqueue_order
            AND prior.state IN ('PENDING','PUBLISHING'))
      ORDER BY priority,depth_order NULLS LAST,ledger.enqueue_order
      FOR UPDATE OF ledger SKIP LOCKED LIMIT $1`,[BATCH_MAXIMUM])).rows;
    const head=direct[0];
    if(!head)return undefined;
    const candidates=direct.filter(row=>row.target_project_id===head.target_project_id);
    // Later entries of a record whose earlier entries are all in the batch (for example a
    // route-addressed entry followed by a project-addressed one) follow them in it.
    for(let round=0;round<4&&candidates.length<BATCH_MAXIMUM;round++){
      const chained=(await client.query<CandidateRow>(`SELECT ${CANDIDATE_COLUMNS} ${CANDIDATE_SOURCE}
        WHERE ledger.state='PENDING' AND ledger.next_attempt_at<=clock_timestamp() AND ledger.publication_batch_id IS NULL AND ${PARENT_AVAILABLE}
          AND project.id=$1 AND ledger.mutation_id<>ALL($2::uuid[])
          AND (ledger.record_kind,ledger.record_id) IN (SELECT kind,id FROM unnest($3::text[],$4::uuid[]) AS member(kind,id))
          AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 prior
            WHERE (prior.target_project_id=project.id OR prior.target_project_id IS NULL)
              AND prior.record_kind=ledger.record_kind AND prior.record_id=ledger.record_id
              AND prior.enqueue_order<ledger.enqueue_order
              AND prior.state IN ('PENDING','PUBLISHING')
              AND prior.mutation_id<>ALL($2::uuid[]))
        ORDER BY ledger.enqueue_order FOR UPDATE OF ledger SKIP LOCKED`,
      [head.target_project_id,candidates.map(row=>row.mutation_id),candidates.map(row=>row.record_kind),
        candidates.map(row=>row.record_id)])).rows;
      if(!chained.length)break;
      candidates.push(...chained);
    }
    const members:CandidateRow[]=[];let bytes=0;
    for(const row of applicationOrder(candidates)){
      const size=Buffer.byteLength(JSON.stringify(row.snapshot));
      if(members.length>=BATCH_MAXIMUM||members.length&&bytes+size>BATCH_SNAPSHOT_BYTES)break;
      members.push(row);bytes+=size;
    }
    return {batchId:randomUUID(),projectId:head.target_project_id,projectPath:head.project_path,
      upstreamProjectId:head.upstream_project_id,retry:false,members:members.map((row,ordinal)=>({
        mutationId:row.mutation_id,actorUserId:row.actor_user_id,snapshot:row.snapshot,
        snapshotSha256:row.snapshot_sha256,attemptCount:row.attempt_count,ordinal}))};
  }
}
