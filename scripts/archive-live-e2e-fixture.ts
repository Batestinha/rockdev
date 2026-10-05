import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import {canonicalJson,UuidSchema} from '@topomare/rockdev-contracts';
import {createDatabasePool} from '../services/api/src/database.js';

const Cli=z.object({action:z.enum(['plan','apply']),cohort:UuidSchema,place:UuidSchema,actor:UuidSchema,
  name:z.string().regex(/^Rockdev E2E [\p{L}\p{N} ._:-]{1,180}$/u),
  revision:z.coerce.number().int().positive().safe(),
  evidenceKind:z.enum(['ARCHIVED_PROBLEMS','PHOTO_WITHOUT_PROBLEMS']).default('ARCHIVED_PROBLEMS'),
  planSha256:z.string().regex(/^[a-f0-9]{64}$/u).optional()}).strict();
const [action,...pairs]=process.argv.slice(2);
if(!action||pairs.length%2)throw Error('Usage: archive-live-e2e-fixture.ts plan|apply --cohort UUID --place UUID --actor UUID --name LABEL --revision N [--evidence-kind ARCHIVED_PROBLEMS|PHOTO_WITHOUT_PROBLEMS] [--plan-sha256 SHA256]');
const values:Record<string,string>={};
for(let i=0;i<pairs.length;i+=2){
  const key=pairs[i]!,value=pairs[i+1]!;
  if(!/^--(?:cohort|place|actor|name|revision|evidence-kind|plan-sha256)$/u.test(key)||!value||values[key])
    throw Error('Unknown, duplicate, or empty fixture archive argument');
  values[key]=value;
}
const input=Cli.parse({action,cohort:values['--cohort'],place:values['--place'],actor:values['--actor'],
  name:values['--name'],revision:values['--revision'],evidenceKind:values['--evidence-kind'],planSha256:values['--plan-sha256']});
if(input.action==='apply'&&!input.planSha256)throw Error('Apply requires the exact reviewed plan SHA-256');
const digest=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');

interface PlaceRow {
  id:string;name:string;created_by:string;source_kind:string;creation_origin:string;place_epoch:number;
  parent_place_id:string|null;standalone_lifecycle:string;aggregate_revision:string;
  archived_at:Date|null;tombstoned_at:Date|null;active_problems:number;protected_photos:number;
  archived_problems:number;total_problems:number;active_field_leases:number;active_topo_leases:number;
  promotion_members:number;catalog_submissions:number;
}
async function readPlace(client:PoolClient):Promise<PlaceRow>{
  const result=await client.query<PlaceRow>(`SELECT b.id,b.name,b.created_by,b.source_kind::text,b.creation_origin,
    b.place_epoch,b.parent_place_id,b.standalone_lifecycle::text,b.aggregate_revision::text,
    b.archived_at,b.tombstoned_at,rockdev.active_boulder_problem_count(b.id)::int active_problems,
    (SELECT count(*)::int FROM rockdev.photo_submissions s
      JOIN rockdev.protected_photos p ON p.submission_id=s.id WHERE s.boulder_id=b.id) protected_photos,
    (SELECT count(*)::int FROM rockdev.topo_lines line
      JOIN rockdev.drawing_documents d ON d.id=line.drawing_document_id
      JOIN rockdev.protected_photos p ON p.id=d.photo_id
      JOIN rockdev.photo_submissions s ON s.id=p.submission_id
      WHERE s.boulder_id=b.id AND line.archived_at IS NOT NULL) archived_problems,
    (SELECT count(*)::int FROM rockdev.topo_lines line
      JOIN rockdev.drawing_documents d ON d.id=line.drawing_document_id
      JOIN rockdev.protected_photos p ON p.id=d.photo_id
      JOIN rockdev.photo_submissions s ON s.id=p.submission_id
      WHERE s.boulder_id=b.id) total_problems,
    (SELECT count(*)::int FROM rockdev.collaboration_field_leases lease
      WHERE (lease.record_id=b.id OR lease.place_id=b.id) AND lease.expires_at>clock_timestamp()) active_field_leases,
    (SELECT count(*)::int FROM rockdev.topo_editor_leases lease
      JOIN rockdev.drawing_documents d ON d.id=lease.drawing_document_id
      JOIN rockdev.protected_photos p ON p.id=d.photo_id
      JOIN rockdev.photo_submissions s ON s.id=p.submission_id
      WHERE s.boulder_id=b.id AND lease.released_at IS NULL) active_topo_leases,
    (SELECT count(*)::int FROM rockdev.place_promotion_snapshot_members_v2 member
      WHERE member.boulder_id=b.id) promotion_members,
    (SELECT count(*)::int FROM rockdev.place_promotion_snapshot_members_v2 member
      JOIN rockdev.place_catalog_submissions_v2 submission ON submission.snapshot_id=member.snapshot_id
      WHERE member.boulder_id=b.id) catalog_submissions
    FROM rockdev.boulders b WHERE b.id=$1 AND b.place_epoch=2 FOR UPDATE`,[input.place]);
  const row=result.rows[0];
  if(!row)throw Error('Exact v2 Boulder fixture was not found');
  if(row.name!==input.name||row.created_by!==input.actor||row.source_kind!=='DIRECT'||
    row.creation_origin!=='DIRECT'||row.parent_place_id!==null||row.tombstoned_at||
    row.archived_at||row.standalone_lifecycle!=='BUSTED'||Number(row.aggregate_revision)!==input.revision)
    throw Error('Fixture identity, archive state, stage, or expected revision changed');
  if(row.active_problems!==0||row.active_field_leases!==0||row.active_topo_leases!==0||
    row.promotion_members!==0||row.catalog_submissions!==0||row.protected_photos<1||
    (input.evidenceKind==='ARCHIVED_PROBLEMS'?row.archived_problems<1:row.total_problems!==0))
    throw Error('Fixture evidence or archive preconditions are incomplete');
  return row;
}

const secret=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!secret)throw Error('Rockdev operator database URL file required');
const pool=createDatabasePool((await readFile(secret,'utf8')).trim());
const client=await pool.connect();
try{
  await client.query('BEGIN');
  await client.query("SET LOCAL statement_timeout='20s'");
  await client.query("SET LOCAL lock_timeout='5s'");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
  const prior=await client.query<{receipt:unknown;receipt_sha256:string}>(
    'SELECT receipt,receipt_sha256 FROM rockdev.live_e2e_fixture_archives WHERE place_id=$1',[input.place]);
  if(prior.rows[0]){
    const receipt=z.object({cohortId:UuidSchema,placeId:UuidSchema,actorUserId:UuidSchema,
      name:z.string(),evidenceKind:z.enum(['ARCHIVED_PROBLEMS','PHOTO_WITHOUT_PROBLEMS']).optional()}).passthrough().parse(prior.rows[0].receipt);
    if(receipt.cohortId!==input.cohort||receipt.placeId!==input.place||
      receipt.actorUserId!==input.actor||receipt.name!==input.name||
      (receipt.evidenceKind??'ARCHIVED_PROBLEMS')!==input.evidenceKind)
      throw Error('Fixture archive receipt belongs to another exact cohort or actor');
    if(input.action==='plan')throw Error('Fixture has already been archived');
    await client.query('COMMIT');
    process.stdout.write(JSON.stringify({replayed:true,receiptSha256:prior.rows[0].receipt_sha256,
      receipt:prior.rows[0].receipt})+'\n');
  }else{
    const row=await readPlace(client);
    const plan={schemaVersion:1,contract:'topomare.rockdev.live-e2e-fixture-archive-plan.v1',
      cohortId:input.cohort,placeId:input.place,actorUserId:input.actor,name:row.name,
      aggregateRevision:Number(row.aggregate_revision),protectedPhotos:row.protected_photos,
      archivedProblems:row.archived_problems,activeProblems:row.active_problems,
      activeFieldLeases:row.active_field_leases,activeTopoLeases:row.active_topo_leases,
      promotionMembers:row.promotion_members,catalogSubmissions:row.catalog_submissions,
      ...(input.evidenceKind==='PHOTO_WITHOUT_PROBLEMS'?{evidenceKind:input.evidenceKind,totalProblems:row.total_problems}:{})};
    const sha256=digest(plan);
    if(input.action==='plan'){
      await client.query('ROLLBACK');
      process.stdout.write(JSON.stringify({...plan,planSha256:sha256})+'\n');
    }else{
      if(sha256!==input.planSha256)throw Error('Fixture archive plan changed');
      const reason=`Rockdev live E2E cohort ${input.cohort} completed; protected media and drawing evidence retained`;
      const changed=await client.query<{archived_at:Date;aggregate_revision:string}>(
        `UPDATE rockdev.boulders SET archived_at=clock_timestamp(),archived_by=$2,
          archive_reason=$3,aggregate_revision=aggregate_revision+1
          WHERE id=$1 RETURNING archived_at,aggregate_revision::text`,[input.place,input.actor,reason]);
      const next=changed.rows[0];
      if(!next||Number(next.aggregate_revision)!==input.revision+1)throw Error('Boulder archive revision failed');
      const receipt={schemaVersion:1,contract:'topomare.rockdev.live-e2e-fixture-archive.v1',
        cohortId:input.cohort,placeId:input.place,actorUserId:input.actor,name:row.name,
        previousAggregateRevision:input.revision,archivedAggregateRevision:Number(next.aggregate_revision),
        protectedPhotos:row.protected_photos,archivedProblems:row.archived_problems,
        archiveReason:reason,archivedAt:next.archived_at.toISOString(),planSha256:sha256,
        ...(input.evidenceKind==='PHOTO_WITHOUT_PROBLEMS'?{evidenceKind:input.evidenceKind,totalProblems:row.total_problems}:{})};
      await client.query(`INSERT INTO rockdev.live_e2e_fixture_archives
        (id,cohort_id,place_id,actor_user_id,previous_aggregate_revision,archived_aggregate_revision,
          receipt,receipt_sha256) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
        [randomUUID(),input.cohort,input.place,input.actor,input.revision,Number(next.aggregate_revision),
          JSON.stringify(receipt),digest(receipt)]);
      await client.query(`INSERT INTO rockdev.product_place_quarantine
        (id,boulder_id,reason,provenance,quarantined_by) VALUES($1,$2,$3,$4::jsonb,$5)
        ON CONFLICT(boulder_id) WHERE boulder_id IS NOT NULL DO NOTHING`,[randomUUID(),input.place,
        `Rockdev live E2E cohort ${input.cohort} completed; protected evidence retained`,
        JSON.stringify({cohortId:input.cohort,placeId:input.place,archiveReceiptSha256:digest(receipt)}),input.actor]);
      await client.query(`UPDATE rockdev.discovery_use_feedback feedback SET state='UNUSABLE',
        detail='Product-quarantined fixture evidence is retained but excluded from learning',updated_at=clock_timestamp()
        WHERE rockdev.discovery_object_is_product_quarantined(feedback.object_id)`);
      const remaining=Number((await client.query<{count:string}>(`SELECT count(*)::text count FROM rockdev.boulders boulder
        WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL AND boulder.name LIKE 'Rockdev E2E %'
          AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)`)).rows[0]!.count);
      if(remaining)throw Error(`${remaining} unquarantined Rockdev E2E place(s) remain; release gate failed`);
      await client.query('COMMIT');
      process.stdout.write(JSON.stringify({replayed:false,receiptSha256:digest(receipt),receipt})+'\n');
    }
  }
}catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
finally{client.release();await pool.end();}
