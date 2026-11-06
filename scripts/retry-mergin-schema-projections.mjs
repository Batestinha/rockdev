import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {z} from 'zod';

// An explicit operator request retries only unpublished schema-upgrade failures.
// Commitments, original attempts and the failed state remain in retained evidence.
const Request=z.object({operationId:z.string().uuid(),mutationIds:z.array(z.string().uuid()).min(1).max(2000)}).strict();
let client;
try{
  const path=process.env.ROCKDEV_DATABASE_URL_FILE;
  if(!path||!isAbsolute(path))throw Error('Private operator database file required');
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);let connectionString;
  try{const stat=await file.stat();if(!stat.isFile()||stat.size<1||stat.size>4096||(stat.mode&0o077)!==0)throw Error('Invalid database file');
    connectionString=(await file.readFile('utf8')).trim();}finally{await file.close();}
  const bytes=await readFile(process.argv[2]);if(bytes.length>100000)throw Error('Request too large');
  const request=Request.parse(JSON.parse(bytes.toString('utf8')));
  if(new Set(request.mutationIds).size!==request.mutationIds.length)throw Error('Duplicate mutation');
  const sha=createHash('sha256').update(JSON.stringify({...request,mutationIds:[...request.mutationIds].sort()})).digest('hex');
  client=new pg.Client({connectionString,connectionTimeoutMillis:5000,query_timeout:30000});await client.connect();
  await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='10s'");await client.query("SET LOCAL statement_timeout='25s'");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['mergin-schema-recovery:'+request.operationId]);
  const prior=(await client.query(`SELECT detail FROM rockdev.audit_events WHERE actor_service='mergin-schema-recovery'
    AND action='rockdev.service_projection.schema_recovered' AND target_id=$1`,[request.operationId])).rows;
  if(prior.length){
    if(prior.length!==1||prior[0].detail.requestSha256!==sha)throw Error('Recovery request changed');
    await client.query('COMMIT');console.log(JSON.stringify({operationId:request.operationId,replayed:true,retried:request.mutationIds.length}));
  }else{
    const rows=(await client.query(`SELECT mutation_id,state,failure_code,attempt_count,snapshot_sha256,target_project_id,
      native_version,native_receipt,verified_at FROM rockdev.service_projection_ledger_v6
      WHERE mutation_id=ANY($1::uuid[]) ORDER BY mutation_id FOR UPDATE`,[request.mutationIds])).rows;
    if(rows.length!==request.mutationIds.length||rows.some(r=>r.state!=='FAILED'||r.failure_code!=='field_schema_mismatch'||
      r.attempt_count>=1000||r.target_project_id!=='rockdev-field-v5'||r.native_version!==null||r.native_receipt!==null||r.verified_at!==null))
      throw Error('Only unpublished field-v5 schema failures with remaining attempts can be retried');
    await client.query(`INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
      VALUES('mergin-schema-recovery','rockdev.service_projection.schema_recovered','rockdev.service_projection_recovery',$1,$2)`,
      [request.operationId,JSON.stringify({requestSha256:sha,reason:'Quoted SQLite table from a retained stage upgrade',previous:rows})]);
    await client.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='PENDING',failure_code=NULL,
      next_attempt_at=clock_timestamp() WHERE mutation_id=ANY($1::uuid[])`,[request.mutationIds]);
    await client.query('COMMIT');console.log(JSON.stringify({operationId:request.operationId,replayed:false,retried:rows.length}));
  }
}catch(error){await client?.query('ROLLBACK').catch(()=>undefined);console.error(JSON.stringify({event:'mergin-schema-recovery-failed',
  code:typeof error?.code==='string'?error.code:'recovery_rejected'}));process.exitCode=1;}
finally{await client?.end();}
