import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import pg from 'pg';
import {z} from 'zod';

// Run only from the immutable operator image with an explicit, retained request.
// The database checks each original failure and the recovered owner dependency.
const Request=z.object({operations:z.array(z.object({operationId:z.string().uuid(),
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
    const {recovered}=(await client.query('SELECT rockdev.recover_native_owner_command($1,$2) recovered',
      [operation.operationId,operation.idempotencyKey])).rows[0];results.push({...operation,recovered});
  }
  await client.query('COMMIT');console.log(JSON.stringify({operation:'RECOVER_NATIVE_OWNER_COMMANDS',at:new Date().toISOString(),results}));
}catch(error){await client?.query('ROLLBACK').catch(()=>undefined);console.error(JSON.stringify({event:'native-owner-recovery-failed',
  code:typeof error?.code==='string'?error.code:'recovery_rejected'}));process.exitCode=1;}
finally{await client?.end();}
