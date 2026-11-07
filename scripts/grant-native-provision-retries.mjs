import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import pg from 'pg';
import {z} from 'zod';

// Run only from the immutable operator image with an explicit, retained outage recovery request.
// The database preserves the exhausted policy and grants exactly one extra attempt.
const Request=z.object({evidenceSha256:z.string().regex(/^[a-f0-9]{64}$/u),reason:z.string().min(20).max(1000),operations:z.array(z.object({operationId:z.string().uuid(),
  idempotencyKey:z.string().min(1).max(240)}).strict()).min(1).max(50)}).strict();
let client;
try{
  const path=process.env.ROCKDEV_DATABASE_URL_FILE;
  if(!path||!isAbsolute(path))throw Error('Private operator database file required');
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);let connectionString;
  try{const stat=await file.stat();if(!stat.isFile()||stat.size<1||stat.size>4096||(stat.mode&0o077)!==0)throw Error('Invalid database file');
    connectionString=(await file.readFile('utf8')).trim();}finally{await file.close();}
  const bytes=await readFile(process.argv[2]);if(bytes.length>32768)throw Error('Request too large');
  const request=Request.parse(JSON.parse(bytes.toString('utf8')));
  client=new pg.Client({connectionString,connectionTimeoutMillis:5000,query_timeout:30000});await client.connect();
  await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='10s'");await client.query("SET LOCAL statement_timeout='25s'");
  const results=[];
  for(const operation of request.operations){
    const {recovered}=(await client.query('SELECT rockdev.grant_native_provision_retry($1,$2,$3,$4) recovered',
      [operation.operationId,operation.idempotencyKey,request.evidenceSha256,request.reason])).rows[0];results.push({...operation,recovered});
  }
  await client.query('COMMIT');console.log(JSON.stringify({operation:'GRANT_NATIVE_PROVISION_RETRIES',at:new Date().toISOString(),results}));
}catch(error){await client?.query('ROLLBACK').catch(()=>undefined);console.error(JSON.stringify({event:'native-provision-recovery-failed',
  code:typeof error?.code==='string'?error.code:'recovery_rejected'}));process.exitCode=1;}
finally{await client?.end();}
