// Read-only recovery metadata for migrations 277/278. No application rows are exported.
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import pg from 'pg';
const filename=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!filename||!isAbsolute(filename))throw Error('Private Rockdev database credential file required');
const file=await open(filename,constants.O_RDONLY|constants.O_NOFOLLOW);let connectionString;
try{const info=await file.stat();if(!info.isFile()||info.size<32||info.size>4096||(info.mode&0o077)!==0)throw Error('Invalid private credential file');
  connectionString=(await file.readFile('utf8')).trim();}finally{await file.close();}
const client=new pg.Client({connectionString});
try{
 await client.connect();await client.query('BEGIN READ ONLY');await client.query("SET LOCAL statement_timeout='10s'");
 const migrations=(await client.query('SELECT version,sha256 FROM rockdev.schema_migrations ORDER BY version LIMIT 1000')).rows;
 const constraints=(await client.query('SELECT c.conname,pg_get_constraintdef(c.oid) AS definition,c.conrelid::regclass::text AS relation FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname=$1 AND c.conname=ANY($2::text[])',
  ['rockdev',['national_map_pack_requests_current_plan','national_map_pack_publications_current_manifest']])).rows;
 const functions=(await client.query('SELECT p.proname,pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname=ANY($2::text[])',
  ['rockdev',['guard_map_pack_authoring_network','guard_map_pack_imagery']])).rows;
 if(migrations.length===1000||constraints.length!==2||functions.length!==2)throw Error('Unexpected Rockdev schema metadata');
 await client.query('COMMIT');const output=JSON.stringify({target:migrations.at(-1)?.version,migrations,constraints,functions,
  scope:'Rockdev schema metadata only; no application rows changed or exported'});
 if(Buffer.byteLength(output)>1024**2)throw Error('Schema recovery metadata exceeds its bound');console.log(output);
}finally{await client.end();}
