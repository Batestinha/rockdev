import pg from 'pg';
import {spawn} from 'node:child_process';
import {constants,createReadStream} from 'node:fs';
import {open,readFile,realpath,mkdir,rm,statfs,lstat} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {join,isAbsolute,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {LAND_SOURCES,LandReleaseSchema,type DiscoveryArtifact} from '@topomare/rockdev-contracts';

const credential=process.env.ROCKDEV_LAND_DATABASE_URL_FILE??process.env.ROCKDEV_LAND_DATABASE_PASSWORD_FILE,root=process.env.ROCKDEV_DISCOVERY_DATA_ROOT;
if(!credential||!isAbsolute(credential)||!root||!isAbsolute(root))throw Error('Private Rockdev credential and owned artifact root required');
const secret=await open(credential,constants.O_RDONLY|constants.O_NOFOLLOW);
let connectionString:string;
try{const info=await secret.stat();if(!info.isFile()||info.size>4096||(info.mode&0o077)!==0)throw Error('Invalid credential boundary');connectionString=(await secret.readFile('utf8')).trim();}finally{await secret.close();}
if(!process.env.ROCKDEV_LAND_DATABASE_URL_FILE){const url=new URL('postgresql://rockdev_operator@database:5432/rockdev');url.password=connectionString;connectionString=url.href;}
if(process.getuid?.()===0){process.setgroups!([]);process.setgid!(62004);process.setuid!(62004);}
const store=await realpath(root),pool=new pg.Pool({connectionString,max:2,connectionTimeoutMillis:5000});
const controller=new AbortController();process.once('SIGTERM',()=>controller.abort());process.once('SIGINT',()=>controller.abort());
const workRoot=join(store,'land-context-builds');await mkdir(workRoot,{recursive:true,mode:0o700});
if(await realpath(workRoot)!==workRoot)throw Error('Build directory contains a symlink');
async function verify(artifact:DiscoveryArtifact){
  if(artifact.key!==`discovery/artifacts/sha256/${artifact.sha256.slice(0,2)}/${artifact.sha256}`)throw Error('Artifact address changed');
  const path=resolve(store,artifact.key),info=await lstat(path);
  if(await realpath(path)!==path||!info.isFile()||info.size!==artifact.byteSize)throw Error('Artifact identity changed');
  const hash=createHash('sha256');for await(const chunk of createReadStream(path)){controller.signal.throwIfAborted();hash.update(chunk);}
  if(hash.digest('hex')!==artifact.sha256)throw Error('Artifact checksum changed');return path;
}
async function pass(){
  const client=await pool.connect(),token=randomUUID();let key:string|undefined;
  try{
    await client.query('BEGIN');
    const row=(await client.query<{key:string}>(`SELECT key FROM rockdev.land_data_sources WHERE enabled AND
      (state='PENDING' OR state='BUILDING' AND claim_until<clock_timestamp() OR state IN ('READY','FAILED') AND next_refresh_at<=clock_timestamp())
      ORDER BY requested_at,key FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];
    if(row){key=row.key;await client.query(`UPDATE rockdev.land_data_sources SET state='BUILDING',claim_token=$2,claim_until=clock_timestamp()+interval '40 minutes',failure=NULL WHERE key=$1`,[key,token]);}
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  if(!key)return false;
  const work=join(workRoot,token);console.log(JSON.stringify({event:'land-build-start',key,token,work,owner:'rockdev-land-data-worker',removalCondition:'attempt completion'}));
  let child:ReturnType<typeof spawn>|undefined;
  try{
    const space=await statfs(store);if(space.bavail*space.bsize<8*1024**3)throw Error('Land build needs 8 GiB free in its owned storage');
    await new Promise<void>((done,fail)=>{
      child=spawn(process.env.ROCKDEV_LAND_PYTHON??'/opt/geospatial/bin/python',['/workspace/scripts/build-land-context.py',key!,work,store],
        {stdio:['ignore','inherit','inherit'],signal:controller.signal,timeout:35*60_000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',OMP_NUM_THREADS:'1',PROJ_NETWORK:'OFF'}});
      child.once('error',fail);child.once('exit',(code)=>code===0?done():fail(Error('Land acquisition or geometry validation failed')));
    });
    const raw=await open(join(work,'release.json'),constants.O_RDONLY|constants.O_NOFOLLOW);let bytes:Buffer;
    try{if((await raw.stat()).size>64*1024)throw Error('Manifest exceeds bound');bytes=await raw.readFile();}finally{await raw.close();}
    const release=LandReleaseSchema.parse(JSON.parse(bytes.toString('utf8'))),source=LAND_SOURCES.find(s=>s.key===key)!;
    if(release.sourceKey!==key||release.sourceUrl!==source.url||release.edition!==source.edition||release.sourceCrs!==source.crs)throw Error('Source edition differs from registered manifest');
    const path=await verify(release.artifact);await verify(release.sourceEvidence);
    const db=new DatabaseSync(path,{readOnly:true});
    try{
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-2048');
      const meta=db.prepare('SELECT value FROM metadata WHERE key=?');
      for(const [k,value] of Object.entries({source_complete:true,id:release.id,source_key:key,source_sha256:release.sourceEvidence.sha256,feature_count:release.featureCount,part_count:release.partCount,compiler_sha256:release.compilerSha256}))
        if(JSON.parse(String(meta.get(k)?.value))!==value)throw Error('Source completeness proof changed');
      if(db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||db.prepare('SELECT count(*) n FROM features').get()?.n!==release.featureCount||
        db.prepare('SELECT count(*) n FROM parts').get()?.n!==release.partCount||db.prepare('SELECT count(*) n FROM part_bounds').get()?.n!==release.partCount)throw Error('Source inventory or index is incomplete');
    }finally{db.close();}
    const dbClient=await pool.connect();
    try{await dbClient.query('BEGIN');
      const owned=await dbClient.query('SELECT 1 FROM rockdev.land_data_sources WHERE key=$1 AND claim_token=$2 AND claim_until>clock_timestamp() AND enabled FOR UPDATE',[key,token]);
      if(!owned.rowCount)throw Error('Source acquisition lease expired');
      await dbClient.query('INSERT INTO rockdev.land_data_releases(id,source_key,manifest) VALUES($1,$2,$3)',[release.id,key,JSON.stringify(release)]);
      await dbClient.query(`UPDATE rockdev.land_data_sources SET active_release_id=$3,state='READY',failure=NULL,claim_token=NULL,claim_until=NULL,next_refresh_at=clock_timestamp()+interval '30 days' WHERE key=$1 AND claim_token=$2`,[key,token,release.id]);
      await dbClient.query('COMMIT');console.log(JSON.stringify({event:'land-release-active',key,releaseId:release.id,features:release.featureCount,artifacts:[release.artifact,release.sourceEvidence]}));
    }catch(error){await dbClient.query('ROLLBACK');throw error;}finally{dbClient.release();}
  }catch(error){
    await pool.query(`UPDATE rockdev.land_data_sources SET state='FAILED',failure=$3,claim_token=NULL,claim_until=NULL,next_refresh_at=clock_timestamp()+interval '1 day' WHERE key=$1 AND claim_token=$2`,
      [key,token,error instanceof Error?error.message.slice(0,1000):'Land build failed']);
    console.error(JSON.stringify({event:'land-build-failed',key,token,message:error instanceof Error?error.message:'Failed'}));
  }finally{
    if(child?.pid&&child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await new Promise<void>(resolve=>child!.once('exit',()=>resolve()));}
    await rm(work,{recursive:true,force:true});console.log(JSON.stringify({event:'land-build-cleanup',work,removed:true}));
  }
  return true;
}
try{
  do{await pass();if(process.env.ROCKDEV_LAND_RUN_ONCE==='true')break;
    if(!controller.signal.aborted)await new Promise<void>(resolve=>{const timer=setTimeout(done,60_000);function done(){clearTimeout(timer);controller.signal.removeEventListener('abort',done);resolve();}controller.signal.addEventListener('abort',done,{once:true});});
  }while(!controller.signal.aborted);
}finally{await pool.end();}
