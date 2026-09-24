import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {isAbsolute} from "node:path";
import {randomUUID} from "node:crypto";
import pg from "pg";
import {canonicalJson} from "@topomare/rockdev-contracts";
import {CollaborationService} from "../services/api/src/rockdev/collaboration-service.js";

const action=process.argv[2];
if(!["audit","enqueue-baseline","supersede-v5"].includes(action??""))
  throw Error("Use audit, enqueue-baseline, or supersede-v5");
const file=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!file||!isAbsolute(file))throw Error("ROCKDEV_DATABASE_URL_FILE must be an absolute private file");
const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
const stat=await handle.stat();
if(!stat.isFile()||stat.size<32||stat.size>4096||(stat.mode&0o077)!==0)
  throw Error("Database URL file is not private and bounded");
const databaseUrl=(await handle.readFile("utf8")).trim();await handle.close();
const pool=new pg.Pool({connectionString:databaseUrl,max:2});
type Subject={kind:"PLACE"|"PROBLEM";id:string;revision:string;depth:number};
const subjects=async():Promise<Subject[]>=>{
  const rows=await pool.query<Subject>(`SELECT 'PLACE'::text kind,id,aggregate_revision::text revision,
      depth::integer depth FROM rockdev.development_place_containers
      WHERE tombstoned_at IS NULL AND lifecycle<>'ARCHIVED'
    UNION ALL SELECT 'PLACE',boulder.id,boulder.aggregate_revision::text,
      coalesce(parent.depth+1,1)::integer FROM rockdev.boulders boulder
      LEFT JOIN rockdev.development_place_containers parent ON parent.id=boulder.parent_place_id
      WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL AND boulder.archived_at IS NULL
    UNION ALL SELECT 'PROBLEM',line.id,line.metadata_revision::text,100
      FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
      JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
      JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      JOIN rockdev.boulders boulder ON boulder.id=submission.boulder_id
      WHERE line.state='ACTIVE' AND line.archived_at IS NULL
        AND document.state IN ('PENDING_PROVISION','ACTIVE') AND photo.deleted_at IS NULL
        AND boulder.tombstoned_at IS NULL AND boulder.archived_at IS NULL
      ORDER BY depth,kind,id`);
  return rows.rows;
};
const retiredSubjects=async(active:Subject[]):Promise<Subject[]>=>{
  const activeIds=new Set(active.map(subject=>`${subject.kind}:${subject.id}`));
  const rows=await pool.query<Subject>(`SELECT DISTINCT
      CASE WHEN intent.subject_kind='TOPO_LINE' THEN 'PROBLEM' ELSE 'PLACE' END kind,
      CASE intent.subject_kind
        WHEN 'TOPO_LINE' THEN intent.topo_line_id
        WHEN 'BOULDER' THEN intent.boulder_id
        ELSE intent.container_place_id END id,
      intent.subject_revision::text revision,
      CASE WHEN intent.subject_kind='TOPO_LINE' THEN 1000
        WHEN intent.subject_kind='BOULDER' THEN 500 ELSE coalesce(container.depth,0) END depth
    FROM rockdev.subject_projection_intents_v5 intent
    JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id
    LEFT JOIN rockdev.development_place_containers container ON container.id=intent.container_place_id
    WHERE work.status<>'APPLIED'`);
  const unique=new Map<string,Subject>();
  for(const row of rows.rows){const key=`${row.kind}:${row.id}`;
    if(!activeIds.has(key))unique.set(key,row);}
  return [...unique.values()].sort((left,right)=>right.depth-left.depth||left.id.localeCompare(right.id));
};
const route=async()=>{
  const rows=await pool.query<{id:string;registrar_user_id:string}>(`
    SELECT project.id,project.registrar_user_id FROM rockdev.current_field_project_route route
    JOIN rockdev.mergin_projects project ON project.id=route.project_id
    WHERE route.accepts_new_work AND project.enabled AND project.field_schema_version='rockdev-field-v5'
    ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1`);
  if(!rows.rows[0])throw Error("No active field-v5 project route");
  return rows.rows[0];
};
const inFlight=async()=>{
  const row=(await pool.query<{v5:string;offline:string;v6:string;commands:string}>(`
    SELECT (SELECT count(*) FROM rockdev.subject_projection_work_v5
      WHERE status IN ('PUBLISHING','MERGIN_COMMITTED'))::text v5,
      (SELECT count(*) FROM rockdev.offline_sync_batches
      WHERE stage IN ('PUBLISHING','MERGIN_COMMITTED','INTAKING'))::text offline,
      (SELECT count(*) FROM rockdev.service_projection_ledger_v6
      WHERE state='PUBLISHING')::text v6,
      (SELECT count(*) FROM rockdev.current_place_mergin_command_status
      WHERE status NOT IN ('applied','quarantined','failed'))::text commands`)).rows[0]!;
  return {v5:Number(row.v5),offline:Number(row.offline),uncertainV6:Number(row.v6),
    unresolvedCommands:Number(row.commands)};
};
const coverage=async(projectId:string,current:Subject[])=>{
  const rows=await pool.query<{record_kind:string;record_id:string;aggregate_revision:string}>(`
    SELECT record_kind,record_id,aggregate_revision FROM rockdev.service_projection_ledger_v6
    WHERE target_project_id=$1 AND state='VERIFIED'`,[projectId]);
  const covered=new Set(rows.rows.map(row=>`${row.record_kind}:${row.record_id}:${row.aggregate_revision}`));
  return current.filter(subject=>!covered.has(`${subject.kind}:${subject.id}:${subject.revision}`));
};
const retiredCoverage=async(projectId:string,retired:Subject[])=>{
  if(!retired.length)return [];
  const rows=await pool.query<{record_kind:string;record_id:string}>(`
    SELECT DISTINCT record_kind,record_id FROM rockdev.service_projection_ledger_v6
    WHERE target_project_id=$1 AND state='VERIFIED'
      AND (snapshot->'record'->>'deleted')::boolean=true`,[projectId]);
  const covered=new Set(rows.rows.map(row=>`${row.record_kind}:${row.record_id}`));
  return retired.filter(subject=>!covered.has(`${subject.kind}:${subject.id}`));
};
try{
  const project=await route(),current=await subjects(),retired=await retiredSubjects(current),flight=await inFlight();
  if(action==="audit"){
    const missing=await coverage(project.id,current),missingRetired=await retiredCoverage(project.id,retired);
    const old=(await pool.query<{status:string;count:string}>(`
      SELECT status::text,count(*)::text FROM rockdev.subject_projection_work_v5
      GROUP BY status ORDER BY status`)).rows;
    const unresolved=(await pool.query<{count:string}>(`
      SELECT count(*)::text FROM rockdev.subject_projection_work_v5 work
      LEFT JOIN rockdev.subject_projection_supersession_receipts_v6 receipt ON receipt.intent_id=work.intent_id
      WHERE work.status<>'APPLIED' AND receipt.intent_id IS NULL`)).rows[0]!.count;
    process.stdout.write(`${JSON.stringify({projectId:project.id,activeSubjects:current.length,
      retiredSubjectsWithOldWork:retired.length,
      missingVerifiedV6:missing.length,missingSample:missing.slice(0,10),inFlight:flight,
      missingRetiredV6Tombstones:missingRetired.length,
      missingRetiredSample:missingRetired.slice(0,10),
      unresolvedV5:Number(unresolved),v5Statuses:old})}\n`);
  }else{
    if(process.env.ROCKDEV_COLLABORATION_CUTOVER_FREEZE_CONFIRMED!=="1")
      throw Error("Set ROCKDEV_COLLABORATION_CUTOVER_FREEZE_CONFIRMED=1 only after writes and old publishers are frozen");
    if(flight.v5||flight.offline||flight.uncertainV6||flight.unresolvedCommands)
      throw Error("Uncertain or unresolved old work prevents cutover");
    if(action==="enqueue-baseline"){
      const service=new CollaborationService(pool),inserted={PLACE:0,PROBLEM:0};
      for(const subject of [...current,...retired]){
        if(await service.enqueueBaseline(subject.kind,subject.id,project.id,project.registrar_user_id))
          inserted[subject.kind]++;
      }
      process.stdout.write(`${JSON.stringify({projectId:project.id,inserted})}\n`);
    }else{
      const missing=await coverage(project.id,current);
      if(missing.length)throw Error(`${missing.length} current subjects lack verified v6 coverage`);
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:field-project-route',0))");
        const work=await client.query<{intent_id:string;subject_kind:string;subject_id:string;
          subject_revision:string;status:string}>(`SELECT work.intent_id,intent.subject_kind,
          CASE intent.subject_kind
            WHEN 'TOPO_LINE' THEN intent.topo_line_id
            WHEN 'BOULDER' THEN intent.boulder_id
            ELSE intent.container_place_id END subject_id,
          intent.subject_revision::text,work.status::text
          FROM rockdev.subject_projection_work_v5 work
          JOIN rockdev.subject_projection_intents_v5 intent ON intent.id=work.intent_id
          LEFT JOIN rockdev.subject_projection_supersession_receipts_v6 receipt ON receipt.intent_id=work.intent_id
          WHERE work.status<>'APPLIED' AND receipt.intent_id IS NULL
          ORDER BY intent.enqueue_order FOR UPDATE OF work`);
        const active=new Set(current.map(subject=>`${subject.kind}:${subject.id}`));
        for(const item of work.rows){
          if(["PUBLISHING","MERGIN_COMMITTED"].includes(item.status))throw Error("Old publisher work became in-flight");
          const kind=item.subject_kind==="TOPO_LINE"?"PROBLEM":"PLACE";
          const isActive=active.has(`${kind}:${item.subject_id}`);
          const ledger=(await client.query<{mutation_id:string;native_version:string}>(`
            SELECT mutation_id,native_version::text FROM rockdev.service_projection_ledger_v6
            WHERE target_project_id=$1 AND record_kind=$2 AND record_id=$3
              AND aggregate_revision >= $4 AND state='VERIFIED'
              AND (($5::boolean AND coalesce((snapshot->'record'->>'deleted')::boolean,false)=false)
                OR (NOT $5::boolean AND (snapshot->'record'->>'deleted')::boolean=true))
            ORDER BY aggregate_revision DESC,enqueue_order DESC LIMIT 1`,
          [project.id,kind,item.subject_id,item.subject_revision,isActive])).rows[0];
          if(!ledger)throw Error(`No verified v6 projection covers old intent ${item.intent_id}`);
          const reason=isActive?"CURRENT_STATE_VERIFIED":"SUBJECT_RETIRED";
          const receipt={schemaVersion:6,contract:"topomare.rockdev.v5-supersession.v6",
            receiptId:randomUUID(),intentId:item.intent_id,reason,deleted:!isActive,
            v6MutationId:ledger.mutation_id,v6ProjectVersion:Number(ledger.native_version)};
          await client.query(`INSERT INTO rockdev.subject_projection_supersession_receipts_v6
            (intent_id,ledger_mutation_id,reason,receipt,receipt_sha256)
            VALUES($1,$2,$3,$4::jsonb,rockdev.canonical_json_sha256($4::jsonb))`,
          [item.intent_id,ledger.mutation_id,reason,canonicalJson(receipt)]);
          await client.query(`UPDATE rockdev.subject_projection_work_v5 SET status='BLOCKED',
            blocked_reason=coalesce(blocked_reason,'superseded_by_v6'),lease_owner=NULL,
            lease_expires_at=NULL,updated_at=clock_timestamp() WHERE intent_id=$1`,[item.intent_id]);
        }
        await client.query("COMMIT");
        process.stdout.write(`${JSON.stringify({projectId:project.id,superseded:work.rowCount})}\n`);
      }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
      finally{client.release();}
    }
  }
}finally{await pool.end();}
