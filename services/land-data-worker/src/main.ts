import pg from 'pg';
import {spawn} from 'node:child_process';
import {constants,createReadStream} from 'node:fs';
import {open,realpath,mkdir,rm,statfs,lstat,writeFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {join,isAbsolute,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ALL_LAND_SOURCES,LandCurrentReleaseSchema,canonicalJson,type DiscoveryArtifact,type LandSourceDescriptor} from '@topomare/rockdev-contracts';
import {checkLandEdition,downloadLandEdition} from './source-discovery.js';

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
async function verify(artifact:DiscoveryArtifact,signal:AbortSignal){
  if(artifact.key!==`discovery/artifacts/sha256/${artifact.sha256.slice(0,2)}/${artifact.sha256}`)throw Error('Artifact address changed');
  const path=resolve(store,artifact.key),info=await lstat(path);
  if(await realpath(path)!==path||!info.isFile()||info.size!==artifact.byteSize)throw Error('Artifact identity changed');
  const hash=createHash('sha256');for await(const chunk of createReadStream(path)){signal.throwIfAborted();hash.update(chunk);}
  if(hash.digest('hex')!==artifact.sha256)throw Error('Artifact checksum changed');return path;
}
async function pass(){
  // Session lock spans acquisition, verification and publication, so two worker
  // instances cannot reserve/build nationwide datasets simultaneously.
  const lock=await pool.connect(),token=randomUUID();let key:string|undefined;
  let locked=false;
  try{
    locked=(await lock.query("SELECT pg_try_advisory_lock(hashtextextended('rockdev.land-data-acquisition',0)) locked")).rows[0]?.locked===true;
    if(!locked)return false;
    await lock.query('BEGIN');
    try{
      const row=(await lock.query<{key:string}>(`SELECT key FROM rockdev.land_data_sources WHERE enabled AND
        ($1::text IS NULL OR key=$1) AND (refresh_deferred_until IS NULL OR refresh_deferred_until<=clock_timestamp()) AND
        (state='PENDING' OR state='BUILDING' AND claim_until<clock_timestamp() OR state IN ('READY','FAILED') AND next_refresh_at<=clock_timestamp())
        ORDER BY requested_at,key FOR UPDATE SKIP LOCKED LIMIT 1`,[process.env.ROCKDEV_LAND_SOURCE_KEY??null])).rows[0];
      if(row){key=row.key;await lock.query(`UPDATE rockdev.land_data_sources SET state='BUILDING',claim_token=$2,
        claim_until=clock_timestamp()+interval '10 minutes',attempt_started_at=clock_timestamp(),reserved_bytes=$3,
        refresh_deferred_reason=NULL,refresh_deferred_until=NULL WHERE key=$1`,[key,token,(key==='dgt-cadastro'?48:4)*1024**3]);}
      await lock.query('COMMIT');
    }catch(error){await lock.query('ROLLBACK');throw error;}
    if(!key)return false;
    const work=join(workRoot,token),download=work+'.source',descriptorPath=work+'.descriptor.json',attempt=new AbortController(),deadline=key==='dgt-cadastro'?6*60*60_000:35*60_000;
    const signal=AbortSignal.any([controller.signal,attempt.signal,AbortSignal.timeout(deadline)]);
    console.log(JSON.stringify({event:'land-build-start',key,token,work,owner:'rockdev-land-data-worker',removalCondition:'attempt completion'}));
    let child:ReturnType<typeof spawn>|undefined,renewing=false;
    const heartbeat=setInterval(()=>{
      if(renewing)return;renewing=true;
      void pool.query(`UPDATE rockdev.land_data_sources SET claim_until=least(clock_timestamp()+interval '10 minutes',
        attempt_started_at+($3::bigint*interval '1 millisecond')) WHERE key=$1 AND claim_token=$2 AND enabled
        AND state='BUILDING' AND claim_until>clock_timestamp() AND attempt_started_at+($3::bigint*interval '1 millisecond')>clock_timestamp()`,[key,token,deadline])
        .then(r=>{if(!r.rowCount)attempt.abort(Error('Land acquisition lease lost'));}).catch(e=>attempt.abort(e)).finally(()=>{renewing=false;});
    },60_000);
    let descriptor:LandSourceDescriptor|undefined,fingerprint:string|undefined;
    try{
      const allowance=(key==='dgt-cadastro'?48:4)*1024**3;
      const reserved=(await pool.query('SELECT coalesce(sum(reserved_bytes),0)::text bytes FROM rockdev.land_data_sources WHERE claim_token<>$1 AND claim_until>clock_timestamp()',[token])).rows[0];
      const space=await statfs(store);
      if(space.bavail*space.bsize<allowance+8*1024**3+Number(reserved?.bytes??0))throw Error('Land build needs its growth allowance plus 8 GiB free and other active reservations');
      if(key!=='dgt-cadastro'){
        descriptor=await checkLandEdition(key,signal);
        const previous=(await lock.query(`SELECT s.source_descriptor,s.source_fingerprint,r.manifest FROM rockdev.land_data_sources s
          LEFT JOIN rockdev.land_data_releases r ON r.id=s.active_release_id WHERE s.key=$1`,[key])).rows[0];
        // Discover first, then compare the full official download. Weak or absent
        // HTTP validators cannot hide an in-place correction to an edition.
        const original=await downloadLandEdition(descriptor,download,signal);fingerprint=original.sha256;
        if(previous?.manifest?.sourceEvidence?.sha256===fingerprint&&previous.manifest.edition===descriptor.edition){
          await lock.query('BEGIN');
          try{
            const owned=await lock.query(`UPDATE rockdev.land_data_sources SET state='READY',failure=NULL,claim_token=NULL,claim_until=NULL,
              reserved_bytes=0,last_checked_at=clock_timestamp(),source_descriptor=$3,source_fingerprint=$4,
              next_refresh_at=clock_timestamp()+interval '30 days' WHERE key=$1 AND claim_token=$2 AND claim_until>clock_timestamp() AND enabled RETURNING key`,[key,token,canonicalJson(descriptor),fingerprint]);
            if(!owned.rowCount)throw Error('Land acquisition lease lost');
            await lock.query(`INSERT INTO rockdev.land_data_checks(id,source_key,outcome,descriptor,fingerprint) VALUES($1,$2,'UNCHANGED',$3,$4)`,[randomUUID(),key,canonicalJson(descriptor),fingerprint]);
            await lock.query('COMMIT');
          }catch(error){await lock.query('ROLLBACK');throw error;}
          console.log(JSON.stringify({event:'land-source-unchanged',key,edition:descriptor.edition}));return true;
        }
        await writeFile(descriptorPath,canonicalJson(descriptor),{flag:'wx',mode:0o600});
      }
      await new Promise<void>((done,fail)=>{
        const args=key==='dgt-cadastro'?['/workspace/scripts/build-cadastral-context.py',work,store]:['/workspace/scripts/build-land-context.py',key!,work,store,'--descriptor',descriptorPath,'--input',download,'--sha256',fingerprint!];
        child=spawn(process.env.ROCKDEV_LAND_PYTHON??'/opt/geospatial/bin/python',args,
          {stdio:['ignore','inherit','inherit'],signal,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',OMP_NUM_THREADS:'1',PROJ_NETWORK:'OFF'}});
        child.once('error',fail);child.once('exit',(code)=>code===0?done():fail(Error('Land acquisition or geometry validation failed')));
      });
      signal.throwIfAborted();
      const raw=await open(join(work,'release.json'),constants.O_RDONLY|constants.O_NOFOLLOW);let bytes:Buffer;
      try{if((await raw.stat()).size>256*1024)throw Error('Manifest exceeds bound');bytes=await raw.readFile();}finally{await raw.close();}
      const release=LandCurrentReleaseSchema.parse(JSON.parse(bytes.toString('utf8'))),source=ALL_LAND_SOURCES.find(s=>s.key===key);
      if(!source||release.sourceKey!==key||release.sourceUrl!==(descriptor?.url??source.url)||release.edition!==(descriptor?.edition??source.edition)||release.sourceCrs!==source.crs||
        descriptor&&(release.schemaVersion!==3||canonicalJson(release.sourceDescriptor)!==canonicalJson(descriptor)||release.sourceEvidence.sha256!==fingerprint))throw Error('Source edition differs from registered manifest');
      const shards=release.schemaVersion===2?release.shards:[{artifact:release.artifact,featureCount:release.featureCount,partCount:release.partCount}];
      for(const artifact of release.schemaVersion===2?release.sourceEvidence:[release.sourceEvidence])await verify(artifact,signal);
      let previousReference:string|undefined;
      for(const shard of shards){
        const db=new DatabaseSync(await verify(shard.artifact,signal),{readOnly:true});
        try{
          db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-2048');
          const meta=db.prepare('SELECT value FROM metadata WHERE key=?');
          const identity=release.schemaVersion===2?{inventory_sha256:release.inventorySha256}:{source_sha256:release.sourceEvidence.sha256};
          for(const [k,value] of Object.entries({source_complete:true,id:release.id,source_key:key,...identity,
            feature_count:shard.featureCount,part_count:shard.partCount,compiler_sha256:release.compilerSha256}))
            if(JSON.parse(String(meta.get(k)?.value))!==value)throw Error('Source completeness proof changed');
          if(db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||db.prepare('SELECT count(*) n FROM features').get()?.n!==shard.featureCount||
            db.prepare('SELECT count(*) n FROM parts').get()?.n!==shard.partCount||db.prepare('SELECT count(*) n FROM part_bounds').get()?.n!==shard.partCount||
            db.prepare('SELECT count(*) n FROM parts p LEFT JOIN features f ON f.feature_id=p.feature_id WHERE f.feature_id IS NULL').get()?.n!==0)
            throw Error('Source inventory or index is incomplete');
          if(release.schemaVersion===2&&'bounds' in shard){
            const limits=db.prepare('SELECT min(feature_id) first,max(feature_id) last FROM features').get();
            if(typeof limits?.first!=='string'||typeof limits.last!=='string'||previousReference!==undefined&&limits.first<=previousReference)
              throw Error('Cadastral shard references overlap or are unordered');
            previousReference=limits.last;
            if(db.prepare("SELECT count(*) n FROM features WHERE json_extract(properties,'$.nationalcadastralreference')<>feature_id OR json_extract(properties,'$.nationalcadastralreference') IS NULL").get()?.n!==0)
              throw Error('Cadastral reference inventory changed');
            if(db.prepare("SELECT rtreecheck('part_bounds') result").get()?.result!=='ok')throw Error('Cadastral spatial index is invalid');
            const extent=db.prepare('SELECT min(west) w,min(south) s,max(east) e,max(north) n FROM part_bounds').get()!;
            const actual=[extent.w,extent.s,extent.e,extent.n].map(Number);
            if(actual.some((value,i)=>!Number.isFinite(value)||Math.abs(value-shard.bounds[i]!)>Math.max(.00001,Math.abs(value)*.0000002)))
              throw Error('Cadastral shard bounds changed');
          }
          signal.throwIfAborted();
        }finally{db.close();}
      }
      signal.throwIfAborted();await lock.query('BEGIN');
      try{
        const owned=await lock.query('SELECT 1 FROM rockdev.land_data_sources WHERE key=$1 AND claim_token=$2 AND claim_until>clock_timestamp() AND enabled FOR UPDATE',[key,token]);
        if(!owned.rowCount)throw Error('Source acquisition lease expired');
        await lock.query('INSERT INTO rockdev.land_data_releases(id,source_key,manifest) VALUES($1,$2,$3)',[release.id,key,JSON.stringify(release)]);
        await lock.query(`INSERT INTO rockdev.land_data_checks(id,source_key,outcome,descriptor,fingerprint) VALUES($1,$2,'CHANGED',$3,$4)`,[randomUUID(),key,descriptor?canonicalJson(descriptor):null,fingerprint??null]);
        await lock.query(`UPDATE rockdev.land_data_sources SET active_release_id=$3,state='READY',failure=NULL,claim_token=NULL,claim_until=NULL,
          reserved_bytes=0,last_checked_at=clock_timestamp(),source_descriptor=$4,source_fingerprint=$5,
          next_refresh_at=clock_timestamp()+interval '30 days' WHERE key=$1 AND claim_token=$2`,[key,token,release.id,descriptor?canonicalJson(descriptor):null,fingerprint??null]);
        await lock.query('COMMIT');console.log(JSON.stringify({event:'land-release-active',key,releaseId:release.id,features:release.featureCount,artifacts:shards.map(s=>s.artifact)}));
      }catch(error){await lock.query('ROLLBACK');throw error;}
    }catch(error){
      await pool.query(`UPDATE rockdev.land_data_sources SET state='FAILED',failure=$3,claim_token=NULL,claim_until=NULL,reserved_bytes=0,
        next_refresh_at=clock_timestamp()+interval '1 day' WHERE key=$1 AND claim_token=$2`,[key,token,error instanceof Error?error.message.slice(0,1000):'Land build failed']);
      await pool.query(`INSERT INTO rockdev.land_data_checks(id,source_key,outcome,descriptor,fingerprint,failure) VALUES($1,$2,'FAILED',$3,$4,$5)`,
        [randomUUID(),key,descriptor?canonicalJson(descriptor):null,fingerprint??null,error instanceof Error?error.message.slice(0,1000):'Land build failed']);
      console.error(JSON.stringify({event:'land-build-failed',key,token,message:error instanceof Error?error.message:'Failed'}));
    }finally{
      clearInterval(heartbeat);
      if(child?.pid&&child.exitCode===null&&child.signalCode===null){
        const stopped=new Promise<void>(resolve=>child!.once('exit',()=>resolve()));child.kill('SIGTERM');
        const force=setTimeout(()=>child?.kill('SIGKILL'),30_000);await stopped;clearTimeout(force);
      }
      await rm(work,{recursive:true,force:true});console.log(JSON.stringify({event:'land-build-cleanup',work,removed:true}));
      await rm(download,{force:true});await rm(descriptorPath,{force:true});
    }
    return true;
  }finally{
    if(locked)await lock.query("SELECT pg_advisory_unlock(hashtextextended('rockdev.land-data-acquisition',0))");
    lock.release();
  }
}
try{
  do{await pass();if(process.env.ROCKDEV_LAND_RUN_ONCE==='true')break;
    if(!controller.signal.aborted)await new Promise<void>(resolve=>{const timer=setTimeout(done,60_000);function done(){clearTimeout(timer);controller.signal.removeEventListener('abort',done);resolve();}controller.signal.addEventListener('abort',done,{once:true});});
  }while(!controller.signal.aborted);
}finally{await pool.end();}
