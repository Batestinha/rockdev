import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {canonicalJson,UuidSchema} from '@topomare/rockdev-contracts';
import {createDatabasePool,type DatabasePool} from '../services/api/src/database.js';
import {CollaborationService} from '../services/api/src/rockdev/collaboration-service.js';

export const HighballRepairInput=z.object({action:z.enum(['plan','apply']),photoId:UuidSchema,
  anchorId:UuidSchema,anchorName:z.string().min(1).max(300),actorId:UuidSchema,
  problemIds:z.array(UuidSchema).min(1).max(10),planSha256:z.string().regex(/^[a-f0-9]{64}$/u).optional()}).strict()
  .superRefine((input,ctx)=>{
    if(new Set(input.problemIds).size!==input.problemIds.length||input.problemIds.includes(input.anchorId))
      ctx.addIssue({code:'custom',message:'Targets must be distinct and exclude the anchor problem'});
    if(input.action==='apply'&&!input.planSha256)ctx.addIssue({code:'custom',message:'Apply requires the reviewed plan SHA-256'});
  });
type Input=z.infer<typeof HighballRepairInput>;
const digest=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
type Problem={id:string;line:Record<string,unknown>;characteristics:{key:string;[key:string]:unknown}[]};

/** Caller owns the enclosing transaction. Normal collaboration methods use
 * savepoints, so both requested removals and their audit/projections are atomic. */
export async function repairHighball(client:PoolClient,rawInput:unknown){
  const input=HighballRepairInput.parse(rawInput);
  const photo=(await client.query<{photo:Record<string,unknown>;place_id:string}>(`
    SELECT to_jsonb(photo) AS photo,submission.boulder_id AS place_id
    FROM rockdev.protected_photos photo JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
    WHERE photo.id=$1 AND photo.deleted_at IS NULL`,[input.photoId])).rows[0];
  if(!photo)throw Error('Exact active photo was not found');
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`rockdev:collaboration-structure:${photo.place_id}`]);
  const readProblems=async()=> (await client.query<Problem>(`
    SELECT line.id,to_jsonb(line) AS line,
      coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.key) FROM rockdev.subject_characteristics c
        WHERE c.subject_kind='TOPO_LINE' AND c.subject_id=line.id),'[]'::jsonb) AS characteristics
    FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    WHERE document.photo_id=$1 AND line.state='ACTIVE' AND line.archived_at IS NULL
    ORDER BY line.stable_code LIMIT 101 FOR UPDATE OF line`,[input.photoId])).rows;
  const before=await readProblems();
  if(before.length===101)throw Error('Photo exceeds the bounded repair limit');
  if(before[0]?.id!==input.anchorId||before[0].line.problem_name!==input.anchorName)
    throw Error('First problem does not match the exact photo anchor');
  if(input.problemIds.some(id=>!before.some(p=>p.id===id&&p.characteristics.some(c=>c.key==='HIGHBALL'&&c.status==='ACTIVE'))))
    throw Error('All exact target problems must belong to this photo and have an active Highball tag');
  const leases=(await client.query<{count:number}>(`SELECT count(*)::int AS count
    FROM rockdev.collaboration_field_leases WHERE record_id=ANY($1::uuid[]) AND expires_at>clock_timestamp()`,[before.map(p=>p.id)])).rows[0]!.count;
  if(leases)throw Error('An editor still holds a field on this photo');
  const failedFocus=(await client.query<{record_id:string;actor_user_id:string;occurred_at:Date;revision:string}>(`
    SELECT DISTINCT ON (event.record_id) event.record_id,event.actor_user_id,event.occurred_at,
      coalesce(revision.revision,1)::text AS revision
    FROM rockdev.collaboration_events event LEFT JOIN rockdev.collaboration_field_revisions revision
      ON revision.record_kind=event.record_kind AND revision.record_id=event.record_id AND revision.field_key=event.field_key
    WHERE event.record_id=ANY($1::uuid[]) AND event.record_kind='PROBLEM'
      AND event.field_key='CHARACTERISTIC_HIGHBALL' AND event.event_kind='FOCUS'
      AND NOT EXISTS(SELECT 1 FROM rockdev.collaboration_events committed
        WHERE committed.record_id=event.record_id AND committed.record_kind='PROBLEM'
          AND committed.field_key='CHARACTERISTIC_HIGHBALL' AND committed.event_kind='COMMIT')
    ORDER BY event.record_id,event.occurred_at DESC`,[input.problemIds])).rows;
  if(failedFocus.length!==input.problemIds.length||failedFocus.some(f=>f.actor_user_id!==input.actorId))
    throw Error('Each target must have an uncommitted Highball focus by the requesting actor');
  const plan={contract:'topomare.rockdev.highball-removal-repair.v1',photoId:input.photoId,
    anchorId:input.anchorId,anchorName:input.anchorName,actorId:input.actorId,
    problemIds:[...input.problemIds].sort(),photo:photo.photo,problems:before,
    failedFocus:failedFocus.map(f=>({...f,occurred_at:f.occurred_at.toISOString()}))};
  const planSha256=digest(plan);
  if(input.action==='plan')return {plan,planSha256};
  if(planSha256!==input.planSha256)throw Error('Repair baseline changed since the reviewed plan');
  let sequence=0;
  const scoped={query:async(sql:string,values?:unknown[])=>{
    if(sql==='BEGIN')return client.query(`SAVEPOINT highball_repair_${++sequence}`);
    if(sql==='COMMIT')return client.query(`RELEASE SAVEPOINT highball_repair_${sequence}`);
    if(sql==='ROLLBACK')return client.query(`ROLLBACK TO SAVEPOINT highball_repair_${sequence}`);
    return client.query(sql,values);
  },release:()=>undefined} as unknown as PoolClient;
  const pool={connect:async()=>scoped} as unknown as DatabasePool;
  const service=new CollaborationService(pool),mutations=[];
  for(const problemId of input.problemIds){
    const target={recordKind:'PROBLEM' as const,recordId:problemId,fieldKey:'CHARACTERISTIC_HIGHBALL'};
    const expected=Number(failedFocus.find(f=>f.record_id===problemId)!.revision);
    const lease=await service.acquire(input.actorId,target,{});
    assert.equal(lease.fieldRevision,expected,'Field revision changed');
    const mutationId=randomUUID();
    const result=await service.mutate(input.actorId,target,{mutationId,leaseId:lease.leaseId,expectedFieldRevision:expected,value:null});
    await service.release(input.actorId,target,lease.leaseId);
    mutations.push({problemId,mutationId,fieldRevision:result.fieldRevision});
  }
  const after=await readProblems();
  assert.deepEqual(after,before.map(p=>input.problemIds.includes(p.id)?{
    ...p,line:{...p.line,metadata_revision:Number(p.line.metadata_revision)+1},
    characteristics:p.characteristics.filter(c=>c.key!=='HIGHBALL')}:p),'Only the requested tags and target metadata revisions may change');
  const currentPhoto=(await client.query<{photo:Record<string,unknown>}>('SELECT to_jsonb(photo) AS photo FROM rockdev.protected_photos photo WHERE id=$1',[input.photoId])).rows[0]!.photo;
  assert.deepEqual(currentPhoto,photo.photo,'Protected media must be preserved');
  const receipt={contract:plan.contract,execution:'REVIEWED_IMAGE_OPERATOR',photoId:input.photoId,
    actorId:input.actorId,planSha256,beforeSha256:digest(before),afterSha256:digest(after),mutations};
  await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,target_type,target_id,detail)
    VALUES($1,'rockdev-reviewed-image-operator','problem.highball_removal_repair','protected_photo',$2,$3::jsonb)`,
  [input.actorId,input.photoId,JSON.stringify({...receipt,previousCharacteristics:before.filter(p=>input.problemIds.includes(p.id)).map(p=>({problemId:p.id,characteristics:p.characteristics}))})]);
  return {receipt,receiptSha256:digest(receipt)};
}

async function main(){
  const [action,...pairs]=process.argv.slice(2),values:Record<string,string>={};
  if(pairs.length%2)throw Error('Expected named argument pairs');
  for(let i=0;i<pairs.length;i+=2){const key=pairs[i]!,value=pairs[i+1]!;
    if(!/^--(?:photo|anchor|anchor-name|actor|problems|plan-sha256)$/u.test(key)||!value||values[key])throw Error('Unknown, empty or duplicate repair argument');
    values[key]=value;
  }
  const input=HighballRepairInput.parse({action,photoId:values['--photo'],anchorId:values['--anchor'],
    anchorName:values['--anchor-name'],actorId:values['--actor'],problemIds:values['--problems']?.split(','),planSha256:values['--plan-sha256']});
  const secret=process.env.ROCKDEV_DATABASE_URL_FILE;
  if(!secret)throw Error('Rockdev operator database URL file required');
  const pool=createDatabasePool((await readFile(secret,'utf8')).trim()),client=await pool.connect();
  try{
    await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='20s'");await client.query("SET LOCAL lock_timeout='5s'");
    const result=await repairHighball(client,input);
    await client.query(input.action==='plan'?'ROLLBACK':'COMMIT');process.stdout.write(JSON.stringify(result)+'\n');
  }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
  finally{client.release();await pool.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
