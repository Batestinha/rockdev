// Disposable current-schema database for browser -> API assessment.
// node scripts/ui-qualification/with-database.mjs <new-runtime-dir> <node-script> [arguments...]
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import pg from 'pg';
const [runtimeArgument,script,...args]=process.argv.slice(2);
assert(runtimeArgument&&script,'Explicit new runtime directory and child script required');
const runtime=resolve(runtimeArgument);await mkdir(runtime,{mode:0o700});
const container='rockdev-ui-qualification-'+process.pid;
const image='docker.io/postgis/postgis@sha256:894f570c0cf0664ed5576a8fd5d5bfb8fb1b19d592885b686c3a88c8bd90c41f';
const engine=process.env.ROCKDEV_TEST_CONTAINER_ENGINE??'podman';
assert(['podman','docker'].includes(engine));
const command=(bin,args,env=process.env,input)=>new Promise((resolve,reject)=>{
  const p=spawn(bin,args,{env,stdio:[input?'pipe':'ignore','inherit','inherit']});
  if(input)p.stdin.end(input);p.once('error',reject);p.once('exit',code=>code===0?resolve():reject(Error(bin+' exited '+code)));
});
const imageIdentity=()=>new Promise((resolve,reject)=>{
  const child=spawn(engine,['image','inspect','--format','{{.Id}}',image],{stdio:['ignore','pipe','pipe']});let id='',error='';
  child.stdout.on('data',data=>id+=data);child.stderr.on('data',data=>error+=data);
  child.once('error',reject);child.once('exit',code=>{
    if(code===0)resolve(id.trim());
    else if(/no such|does not exist|image not known/u.test(error.toLowerCase()))resolve(null);
    else reject(Error(error));
  });
});
const port=Number(process.env.UI_QUAL_DATABASE_PORT??55488);
const url=`postgresql://rockdev_owner:ui-qualification-synthetic-only@127.0.0.1:${port}/rockdev`;
const file=join(runtime,'database-url');await writeFile(file,url,{mode:0o600,flag:'wx'});
const previousImage=await imageIdentity();
const resources={owner:'rockdev-ui-qualification',container,image,runtime,engine,token:randomUUID(),containerCreated:false,
  imagePreexisting:previousImage!==null,imageId:previousImage,removalCondition:'finally after child assessment'};
await writeFile(join(runtime,'resources.json'),JSON.stringify(resources,null,2));
let created=false,pool;
try{
  // create refuses an existing exact name; no adoption or broad cleanup.
  await command(engine,['create','--name',container,'--label',`topomare.ui-qualification.owner=${resources.token}`,'--memory','2g','--memory-swap','2g','--cpus','2','--pids-limit','128',
    '--tmpfs','/var/lib/postgresql/data','-p',`127.0.0.1:${port}:5432`,
    '-e','POSTGRES_USER=rockdev_owner','-e','POSTGRES_PASSWORD=ui-qualification-synthetic-only','-e','POSTGRES_DB=rockdev',image]);created=true;
  resources.containerCreated=true;resources.imageId=await imageIdentity();
  await writeFile(join(runtime,'resources.json'),JSON.stringify(resources,null,2)+'\n');
  await command(engine,['start',container]);pool=new pg.Pool({connectionString:url,max:4});
  for(let attempt=0;;attempt++){try{await pool.query('SELECT 1');break;}catch(error){if(attempt>=45)throw error;await new Promise(r=>setTimeout(r,1000));}}
  const existing=await readFile('scripts/integration-test.sh','utf8');
  const roleSql=existing.match(/<<'SQL'\n([\s\S]*?)\nSQL/u)?.[1];assert(roleSql?.includes('CREATE ROLE rockdev_api'));
  await pool.query(roleSql);
  const env={...process.env,ROCKDEV_DATABASE_URL_FILE:file};
  await command(process.execPath,['--import','tsx','scripts/migrate.ts'],{...env,ROCKDEV_MIGRATION_TARGET:'235_archived_drawing_presentation_revisions.sql'});
  await pool.query(await readFile('scripts/tests/migration-boundary-fixture.sql','utf8'));
  await command(process.execPath,['--import','tsx','scripts/migrate.ts'],env);
  await pool.end();pool=null;
  await command(process.execPath,['--import','tsx',script,...args],{...env,UI_QUAL_DATABASE_URL:url});
}finally{
  await pool?.end();await rm(file,{force:true});
  await writeFile(join(runtime,'resources.json'),JSON.stringify({...resources,containerCreated:created,databaseUrlFileRemoved:true},null,2)+'\n');
  await command(process.execPath,['scripts/ui-qualification/cleanup-database.mjs',join(runtime,'resources.json')]);
}
