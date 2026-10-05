import {createHash,randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {canonicalJson,UuidSchema} from "@topomare/rockdev-contracts";
import {z} from "zod";
import type {PoolClient} from "pg";
import {createDatabasePool} from "../services/api/src/database.js";
import {reconcilePlaceGroups} from "../services/api/src/rockdev/place-grouping.js";

const cli=z.object({action:z.enum(["plan","apply"]),actor:UuidSchema,planSha256:z.string().regex(/^[a-f0-9]{64}$/u).optional()}).strict();
const [action,...pairs]=process.argv.slice(2),values:Record<string,string>={};
if(!action||pairs.length%2)throw Error("Usage: quarantine-e2e-places.ts plan|apply --actor UUID [--plan-sha256 SHA256]");
for(let index=0;index<pairs.length;index+=2){
  const key=pairs[index]!,value=pairs[index+1]!;
  if(!/^--(?:actor|plan-sha256)$/u.test(key)||!value||values[key])throw Error("Unknown, duplicate, or empty quarantine argument");
  values[key]=value;
}
const input=cli.parse({action,actor:values["--actor"],planSha256:values["--plan-sha256"]});
if(input.action==="apply"&&!input.planSha256)throw Error("Apply requires the exact reviewed plan SHA-256");
const digest=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const expected={boulders:39,activeBoulders:2,containers:21,protectedPhotos:43,topoLines:61,archiveReceipts:34,
  detectorOrScannerLinked:0,alreadyQuarantined:0};
const retiringSectorId="a58f23fd-9f47-468f-a48c-aebe9c44c672";
const preservedAreaId="1b4da912-8e9c-420f-b454-86d8a94ce7ba";

type BoulderFact={id:string;name:string;parentPlaceId:string|null;aggregateRevision:number;geometryRevision:number;
  lifecycle:string;archivedAt:string|null;createdBy:string;sourceKind:string;creationOrigin:string;originatingCandidateId:string|null};
type ContainerFact={id:string;kind:string;parentPlaceId:string|null;aggregateRevision:number;geometryRevision:number;
  groupingMode:string;sourceKind:string;createdBy:string;tombstonedAt:string|null;tombstoneReason:string|null};

async function buildPlan(client:PoolClient){
  const boulders=(await client.query<{
    id:string;name:string;parent_place_id:string|null;aggregate_revision:string;geometry_revision:string;
    standalone_lifecycle:string;archived_at:Date|null;created_by:string;source_kind:string;creation_origin:string;
    originating_candidate_id:string|null;
  }>(`SELECT id,name,parent_place_id,aggregate_revision::text,geometry_revision::text,standalone_lifecycle::text,
      archived_at,created_by,source_kind::text,creation_origin,originating_candidate_id
    FROM rockdev.boulders
    WHERE place_epoch=2 AND source_kind='DIRECT' AND creation_origin='DIRECT'
      AND name LIKE 'Rockdev E2E %'
    ORDER BY id`)).rows.map(row=>({id:row.id,name:row.name,parentPlaceId:row.parent_place_id,
      aggregateRevision:Number(row.aggregate_revision),geometryRevision:Number(row.geometry_revision),lifecycle:row.standalone_lifecycle,
      archivedAt:row.archived_at?.toISOString()??null,createdBy:row.created_by,sourceKind:row.source_kind,
      creationOrigin:row.creation_origin,originatingCandidateId:row.originating_candidate_id})) satisfies BoulderFact[];
  const ids=boulders.map(row=>row.id);
  const containers=ids.length?(await client.query<{
    id:string;kind:string;parent_id:string|null;aggregate_revision:string;geometry_revision:string;
    grouping_mode:string;source_kind:string;created_by:string;tombstoned_at:Date|null;tombstone_reason:string|null;
  }>(`WITH RECURSIVE fixture_boulders AS (SELECT unnest($1::uuid[]) id), fixture_actors AS (
      SELECT DISTINCT created_by FROM rockdev.boulders WHERE id=ANY($1::uuid[])
    ), ancestors(id,parent_id) AS (
      SELECT DISTINCT place.id,place.parent_id FROM fixture_boulders fixture JOIN rockdev.boulders boulder ON boulder.id=fixture.id
      JOIN rockdev.development_place_containers place ON place.id=boulder.parent_place_id
      UNION
      SELECT parent.id,parent.parent_id FROM rockdev.development_place_containers parent JOIN ancestors child
        ON child.parent_id=parent.id
    ), current_disposable AS (
      SELECT candidate.id FROM rockdev.development_place_containers candidate JOIN ancestors ON ancestors.id=candidate.id
      WHERE candidate.tombstoned_at IS NULL AND candidate.grouping_mode='AUTOMATIC'
        AND NOT EXISTS(WITH RECURSIVE subtree(id) AS (
          SELECT candidate.id UNION ALL SELECT child.id FROM rockdev.development_place_containers child
            JOIN subtree parent ON child.parent_id=parent.id WHERE child.tombstoned_at IS NULL)
          SELECT 1 FROM rockdev.boulders other JOIN subtree ON subtree.id=other.parent_place_id
          WHERE other.place_epoch=2 AND other.tombstoned_at IS NULL AND NOT(other.id=ANY($1::uuid[])))
    )
    SELECT candidate.id,candidate.kind::text,candidate.parent_id,candidate.aggregate_revision::text,
      candidate.geometry_revision::text,candidate.grouping_mode,candidate.source_kind::text,candidate.created_by,
      candidate.tombstoned_at,candidate.tombstone_reason
    FROM rockdev.development_place_containers candidate
    WHERE candidate.id IN (SELECT id FROM current_disposable) OR (
      candidate.tombstoned_at IS NOT NULL AND candidate.grouping_mode='AUTOMATIC' AND candidate.source_kind='DIRECT'
      AND candidate.eligible_leaf_count=0 AND candidate.created_by IN (SELECT created_by FROM fixture_actors)
      AND candidate.tombstone_reason='automatic_'||lower(candidate.kind::text)||'_retired')
    ORDER BY candidate.id`,[ids])).rows.map(row=>({id:row.id,kind:row.kind,parentPlaceId:row.parent_id,
      aggregateRevision:Number(row.aggregate_revision),geometryRevision:Number(row.geometry_revision),
      groupingMode:row.grouping_mode,sourceKind:row.source_kind,createdBy:row.created_by,
      tombstonedAt:row.tombstoned_at?.toISOString()??null,tombstoneReason:row.tombstone_reason})) satisfies ContainerFact[]:[];
  const containerIds=containers.map(row=>row.id),targetIds=[...ids,...containerIds];
  const retained=ids.length?(await client.query<{protected_photos:number;topo_lines:number;archive_receipts:number}>(`SELECT
      (SELECT count(*)::int FROM rockdev.photo_submissions submission JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id
        WHERE submission.boulder_id=ANY($1::uuid[])) protected_photos,
      (SELECT count(*)::int FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
        JOIN rockdev.protected_photos photo ON photo.id=document.photo_id JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
        WHERE submission.boulder_id=ANY($1::uuid[])) topo_lines,
      (SELECT count(*)::int FROM rockdev.live_e2e_fixture_archives receipt WHERE receipt.place_id=ANY($1::uuid[])) archive_receipts`,[ids])).rows[0]!:
    {protected_photos:0,topo_lines:0,archive_receipts:0};
  const promotionMembers=ids.length?await client.query<{snapshot_id:string;ordinal:number;aggregate_revision:string;geometry_revision:string;member_sha256:string}>(`
      SELECT snapshot_id,ordinal,aggregate_revision::text,geometry_revision::text,member_sha256
      FROM rockdev.place_promotion_snapshot_members_v2
      WHERE boulder_id=ANY($1::uuid[]) OR container_place_id=ANY($2::uuid[]) ORDER BY snapshot_id,ordinal`,[ids,containerIds]):{rows:[]};
  const catalogSubmissions=ids.length?await client.query<{id:string;snapshot_id:string;request_id:string;proposal_id:string;request_sha256:string;response_sha256:string}>(`
      SELECT DISTINCT submission.id,submission.snapshot_id,submission.request_id,submission.proposal_id,
        submission.request_sha256,submission.response_sha256
      FROM rockdev.place_promotion_snapshot_members_v2 member JOIN rockdev.place_catalog_submissions_v2 submission
        ON submission.snapshot_id=member.snapshot_id
      WHERE member.boulder_id=ANY($1::uuid[]) OR member.container_place_id=ANY($2::uuid[]) ORDER BY submission.id`,[ids,containerIds]):{rows:[]};
  const activeFieldLeases=ids.length?await client.query<{lease_id:string;record_kind:string;record_id:string;field_key:string;place_id:string;expires_at:Date}>(`
      SELECT lease_id,record_kind,record_id,field_key,place_id,expires_at FROM rockdev.collaboration_field_leases
      WHERE (record_id=ANY($1::uuid[]) OR place_id=ANY($1::uuid[])) AND expires_at>clock_timestamp() ORDER BY lease_id`,[targetIds]):{rows:[]};
  const activeTopoLeases=ids.length?await client.query<{id:string;launch_id:string;drawing_document_id:string;topo_line_id:string;actor_user_id:string;acquired_at:Date}>(`
      SELECT lease.id,lease.launch_id,lease.drawing_document_id,lease.topo_line_id,lease.actor_user_id,lease.acquired_at
      FROM rockdev.topo_editor_leases lease JOIN rockdev.drawing_documents document ON document.id=lease.drawing_document_id
      JOIN rockdev.protected_photos photo ON photo.id=document.photo_id JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      WHERE submission.boulder_id=ANY($1::uuid[]) AND lease.released_at IS NULL ORDER BY lease.id`,[ids]):{rows:[]};
  const linked=ids.length?Number((await client.query<{count:string}>(`SELECT count(DISTINCT boulder.id)::text count FROM rockdev.boulders boulder
    WHERE boulder.id=ANY($1::uuid[]) AND (boulder.originating_candidate_id IS NOT NULL OR boulder.creation_origin='DETECTOR'
      OR EXISTS(SELECT 1 FROM rockdev.discovery_boulder_links link WHERE link.boulder_id=boulder.id))`,[ids])).rows[0]!.count):0;
  const alreadyQuarantined=targetIds.length?Number((await client.query<{count:string}>(`SELECT count(*)::text count
    FROM rockdev.product_place_quarantine WHERE boulder_id=ANY($1::uuid[]) OR container_place_id=ANY($1::uuid[])`,[targetIds])).rows[0]!.count):0;
  const counts={boulders:boulders.length,activeBoulders:boulders.filter(row=>row.archivedAt===null).length,
    containers:containers.length,protectedPhotos:retained.protected_photos,
    topoLines:retained.topo_lines,archiveReceipts:retained.archive_receipts,detectorOrScannerLinked:linked,alreadyQuarantined};
  const mismatches=Object.entries(expected).filter(([key,value])=>counts[key as keyof typeof counts]!==value)
    .map(([key,value])=>`${key}: expected ${value}, found ${counts[key as keyof typeof counts]}`);
  const dependencyFacts={
    promotionMembers:promotionMembers.rows.map(row=>({snapshotId:row.snapshot_id,ordinal:row.ordinal,
      aggregateRevision:Number(row.aggregate_revision),geometryRevision:Number(row.geometry_revision),memberSha256:row.member_sha256})),
    catalogSubmissions:catalogSubmissions.rows.map(row=>({id:row.id,snapshotId:row.snapshot_id,requestId:row.request_id,
      proposalId:row.proposal_id,requestSha256:row.request_sha256,responseSha256:row.response_sha256})),
    activeFieldLeases:activeFieldLeases.rows.map(row=>({leaseId:row.lease_id,recordKind:row.record_kind,recordId:row.record_id,
      fieldKey:row.field_key,placeId:row.place_id,expiresAt:row.expires_at.toISOString()})),
    activeTopoLeases:activeTopoLeases.rows.map(row=>({id:row.id,launchId:row.launch_id,drawingDocumentId:row.drawing_document_id,
      topoLineId:row.topo_line_id,actorUserId:row.actor_user_id,acquiredAt:row.acquired_at.toISOString()})),
  };
  return {schemaVersion:1,contract:"topomare.rockdev.product-place-quarantine-plan.v1",selection:{namePrefix:"Rockdev E2E ",
    sourceKind:"DIRECT",creationOrigin:"DIRECT",includeTombstonedBoulders:true,
    containerRule:"current target-only ancestors plus retired automatic containers sharing fixture creator provenance"},
    boulders,containers,retainedEvidence:{protectedPhotos:retained.protected_photos,
    topoLines:retained.topo_lines,archiveReceipts:retained.archive_receipts},dependencies:dependencyFacts,
    preservedHierarchy:{areaId:preservedAreaId,retiringSectorId},counts,expectedBaseline:expected,baselineMatches:mismatches.length===0,mismatches};
}

const secret=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!secret)throw Error("Rockdev operator database URL file required");
const pool=createDatabasePool((await readFile(secret,"utf8")).trim()),client=await pool.connect();
try{
  await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
  await client.query("SET LOCAL statement_timeout='30s'");await client.query("SET LOCAL lock_timeout='5s'");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:e2e-place-quarantine',0))");
  let completed=false;
  if(input.action==="apply"){
    const receipt=(await client.query<{plan:unknown;applied_at:Date}>(`SELECT plan,applied_at FROM rockdev.product_place_quarantine_batches
      WHERE plan_sha256=$1`,[input.planSha256])).rows[0];
    if(receipt){await client.query("COMMIT");process.stdout.write(JSON.stringify({replayed:true,planSha256:input.planSha256,
      appliedAt:receipt.applied_at.toISOString(),plan:receipt.plan})+"\n");completed=true;}
  }
  if(!completed){
    const plan=await buildPlan(client),planSha256=digest(plan);
    if(input.action==="plan"){
      await client.query("ROLLBACK");process.stdout.write(JSON.stringify({...plan,planSha256})+"\n");
    }else{
      if(planSha256!==input.planSha256)throw Error(`Quarantine facts changed; current plan SHA-256 is ${planSha256}`);
      if(!plan.baselineMatches)throw Error(`Production baseline mismatch: ${plan.mismatches.join("; ")}`);
      if(plan.dependencies.activeFieldLeases.length||plan.dependencies.activeTopoLeases.length)throw Error("Active fixture leases block quarantine");
      for(const boulder of plan.boulders)await client.query(`INSERT INTO rockdev.product_place_quarantine
        (id,boulder_id,reason,provenance,quarantined_by) VALUES($1,$2,$3,$4::jsonb,$5)`,[randomUUID(),boulder.id,
        "Historical Rockdev E2E fixture; product-hidden with evidence retained",JSON.stringify({planSha256,kind:"BOULDER",fact:boulder}),input.actor]);
      for(const container of plan.containers)await client.query(`INSERT INTO rockdev.product_place_quarantine
        (id,container_place_id,reason,provenance,quarantined_by) VALUES($1,$2,$3,$4::jsonb,$5)`,[randomUUID(),container.id,
        "Disposable automatic hierarchy created only for Rockdev E2E fixtures",JSON.stringify({planSha256,kind:"CONTAINER",fact:container}),input.actor]);
      await client.query(`UPDATE rockdev.discovery_use_feedback feedback SET state='UNUSABLE',
        detail='Product-quarantined fixture evidence is retained but excluded from learning',updated_at=clock_timestamp()
        WHERE rockdev.discovery_object_is_product_quarantined(feedback.object_id)`);
      await reconcilePlaceGroups(client,input.actor,randomUUID());
      const verification=(await client.query<{unquarantined:number;sector_retired:boolean|null;area_preserved:boolean|null;
        protected_photos:number;topo_lines:number;archive_receipts:number}>(`SELECT
        (SELECT count(*)::int FROM rockdev.boulders boulder WHERE boulder.id=ANY($1::uuid[])
          AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)) unquarantined,
        (SELECT tombstoned_at IS NOT NULL FROM rockdev.development_place_containers WHERE id=$2) sector_retired,
        (SELECT tombstoned_at IS NULL AND NOT rockdev.product_place_is_quarantined(id,NULL)
          FROM rockdev.development_place_containers WHERE id=$3) area_preserved,
        (SELECT count(*)::int FROM rockdev.photo_submissions submission JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id
          WHERE submission.boulder_id=ANY($1::uuid[])) protected_photos,
        (SELECT count(*)::int FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
          JOIN rockdev.protected_photos photo ON photo.id=document.photo_id JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
          WHERE submission.boulder_id=ANY($1::uuid[])) topo_lines,
        (SELECT count(*)::int FROM rockdev.live_e2e_fixture_archives receipt WHERE receipt.place_id=ANY($1::uuid[])) archive_receipts`,
        [plan.boulders.map(row=>row.id),retiringSectorId,preservedAreaId])).rows[0]!;
      if(verification.unquarantined||verification.sector_retired!==true||verification.area_preserved!==true||
        verification.protected_photos!==expected.protectedPhotos||verification.topo_lines!==expected.topoLines||
        verification.archive_receipts!==expected.archiveReceipts)throw Error("Post-quarantine hierarchy or retained-evidence verification failed");
      await client.query(`INSERT INTO rockdev.product_place_quarantine_batches(plan_sha256,plan,applied_by) VALUES($1,$2::jsonb,$3)`,
        [planSha256,JSON.stringify(plan),input.actor]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.e2e_places.quarantined','rockdev.product_place_quarantine_batch',$2,$3::jsonb)`,
        [input.actor,randomUUID(),JSON.stringify({planSha256,counts:plan.counts,verification})]);
      await client.query("COMMIT");process.stdout.write(JSON.stringify({replayed:false,planSha256,verification})+"\n");
    }
  }
}catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
finally{client.release();await pool.end();}
