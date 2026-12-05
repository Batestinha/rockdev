/** Normal signed operator entry point; no migration is marked applied here. */
import pg from 'pg';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {readMigrationFiles} from './migration-files.js';
import {runSourceTopoPhotoIndex,verifySourceTopoIndexLedger,type SourceTopoIndexMode} from './source-topo-photo-index.js';

const mode=process.argv[2]??'plan';
if(process.argv.length>3||!['plan','build','drop-invalid'].includes(mode))throw Error('source_topo_index_mode_invalid');
const path=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!path||!isAbsolute(path))throw Error('ROCKDEV_DATABASE_URL_FILE is required');
const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
let databaseUrl:string;
try{
  const stat=await handle.stat();
  if(!stat.isFile()||stat.size<32||stat.size>4096||(stat.mode&0o077)!==0)throw Error('private_database_file_invalid');
  databaseUrl=(await handle.readFile('utf8')).trim();
}finally{await handle.close();}
const client=new pg.Client({connectionString:databaseUrl,application_name:'rockdev-source-photo-index-prebuild'});
let locked=false;
try{
  await client.connect();
  await client.query("SET search_path=pg_catalog; SET lock_timeout='5s'; SET statement_timeout='15min'");
  locked=Boolean((await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtext('rockdev-migrations')) locked")).rows[0]?.locked);
  if(!locked)throw Error('source_topo_index_migration_lane_busy');
  const current=(await client.query<{version:string;sha256:string}>('SELECT version,sha256 FROM rockdev.schema_migrations ORDER BY version')).rows;
  const applied=verifySourceTopoIndexLedger(await readMigrationFiles(),current);
  const result=await runSourceTopoPhotoIndex(client,mode as SourceTopoIndexMode,applied);
  process.stdout.write(JSON.stringify({contract:'rockdev.source-topo-photo-index-prebuild.v1',mode,...result})+'\n');
}catch(error){
  const code=error instanceof Error&&/^source_topo_index_[a-z_]+$/u.test(error.message)?error.message:'source_topo_index_operation_failed';
  const sqlstate=(error as {code?:unknown})?.code;
  process.stderr.write(JSON.stringify({contract:'rockdev.source-topo-photo-index-prebuild.v1',mode,code,
    ...(typeof sqlstate==='string'&&/^[0-9A-Z]{5}$/u.test(sqlstate)?{sqlstate}:{})})+'\n');
  process.exitCode=2;
}finally{
  if(locked)await client.query("SELECT pg_advisory_unlock(hashtext('rockdev-migrations'))").catch(()=>undefined);
  await client.end().catch(()=>undefined);
}
