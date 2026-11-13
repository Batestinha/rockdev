import {runDiscoveryImport} from '../services/api/src/rockdev/discovery-import-worker.js';
import {useActiveGeographyProfile} from '../services/api/src/rockdev/geography-profile.js';
import type {DatabasePool} from '../services/api/src/database.js';
import {mkdir,realpath,readFile} from 'node:fs/promises';
import {isAbsolute,resolve} from 'node:path';
import pg from 'pg';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {UuidSchema,DatasetRefreshKeySchema,canonicalJson} from '@topomare/rockdev-contracts';
import {observeDataset,discardUnchangedCheck,boundedJson} from './lib/dataset-refresh-providers.js';
import {claimDatasetCheck,renewDatasetCheck,finishDatasetCheck,failDatasetCheck,claimDatasetBuild,renewDatasetBuild,
  checkpointDatasetBuild,releaseDatasetBuild,type BuildClaim} from './lib/dataset-refresh-state.js';
import {buildDatasetStage,privateDatabase,refreshStageResources} from './lib/dataset-refresh-pipeline.js';
import {prepareDatasetPublication,stageDatasetPublication,activateDatasetPublication,finishDatasetPublication} from './lib/dataset-refresh-publication.js';

const action=process.argv[2],inputFile=process.argv[3],credential=process.env.ROCKDEV_DATABASE_URL_FILE,root=process.env.ROCKDEV_REFRESH_ROOT;
if(!credential||!root||!isAbsolute(root)||root==='/'||!isAbsolute(credential))throw Error('Owned refresh directory and private Rockdev database file required');
const connectionString=await privateDatabase(credential);
if(process.getuid?.()===0){process.setgroups!([]);process.setgid!(62004);process.setuid!(62004);}
await mkdir(root,{recursive:true,mode:0o700});if(await realpath(root)!==root)throw Error('Refresh root must not be a symlink');
const pool=new pg.Pool({connectionString,max:3,connectionTimeoutMillis:5000}),controller=new AbortController();
process.once('SIGTERM',()=>controller.abort());process.once('SIGINT',()=>controller.abort());
const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(8*3600000)]);
const Id=z.object({versionId:UuidSchema,token:UuidSchema}).strict();
async function buildClaim():Promise<BuildClaim>{
  if(!inputFile)throw Error('A private job claim file is required');const id=Id.parse(await boundedJson(resolve(inputFile),8192));
  const row=(await pool.query(`SELECT j.*,v.key,v.evidence,v.fingerprint FROM rockdev.dataset_refresh_jobs j
    JOIN rockdev.dataset_refresh_versions v ON v.id=j.version_id WHERE j.version_id=$1 AND j.claim_token=$2 AND j.claim_until>clock_timestamp()`,[id.versionId,id.token])).rows[0];
  if(!row)throw Error('Dataset claim is stale');
  return {...id,key:row.key,stage:row.stage,state:row.state,checkpoint:row.checkpoint,evidence:row.evidence,fingerprint:row.fingerprint};
}
function heartbeat(work:()=>Promise<void>){let pending=false;const timer=setInterval(()=>{if(!pending){pending=true;void work().catch(e=>controller.abort(e)).finally(()=>{pending=false;});}},60000);return ()=>clearInterval(timer);}
async function main(){
  if(action==='publication-state'){
    const id=UuidSchema.parse(inputFile),row=(await pool.query("SELECT receipt FROM rockdev.dataset_refresh_publications WHERE id=$1 AND action='PUBLISH'",[id])).rows[0];
    return {published:!!row,receipt:row?.receipt??null};
  }
  if(action==='recover-claim'){
    const id=UuidSchema.parse(inputFile),previousToken=UuidSchema.parse(process.argv[4]),plan=z.object({versionId:UuidSchema}).passthrough().parse(
      await boundedJson(resolve(root!,'publications',id,'publication.json'))),token=randomUUID();
    const row=(await pool.query(`UPDATE rockdev.dataset_refresh_jobs SET claim_token=$2,claim_until=clock_timestamp()+interval '10 minutes',state='PUBLISHING'
      WHERE version_id=$1 AND checkpoint->>'publicationId'=$3 AND state NOT IN ('PUBLISHED','SUPERSEDED')
        AND (claim_token=$4 OR claim_until IS NULL OR claim_until<clock_timestamp()) RETURNING version_id`,[plan.versionId,token,id,previousToken])).rows[0];
    if(!row)throw Error('Publication recovery is not owned by this attempt');return {versionId:plan.versionId,token};
  }
  // The API activates the geography profile in its own process; this one reads it, for the OSM extract
  // and the working area that imported records must fall in.
  if(action==='discovery-import'){await useActiveGeographyProfile(pool as unknown as DatabasePool);return {processed:await runDiscoveryImport(pool as unknown as DatabasePool,
    {root:root!,scripts:resolve(import.meta.dirname),signal,jobId:UuidSchema.parse(inputFile)})};}
  if(action==='plan'){
    const queued=(await pool.query(`SELECT id,pipeline FROM rockdev.discovery_import_jobs WHERE state IN ('QUEUED','RUNNING','ACTIVATING')
      AND (claim_until IS NULL OR claim_until<clock_timestamp()) ORDER BY created_at,id LIMIT 1`)).rows[0];
    if(queued)return {kind:'discovery-import',key:'discovery-import:'+queued.id,jobId:queued.id,memoryMiB:1536,growthGiB:queued.pipeline==='OSM_FEATURES'?14:1};
    const check=(await pool.query(`SELECT key FROM rockdev.dataset_refresh_schedules WHERE enabled AND next_check_at<=clock_timestamp()
      AND (claim_until IS NULL OR claim_until<clock_timestamp()) ORDER BY next_check_at,key LIMIT 1`)).rows[0];
    if(check)return {kind:'check',key:check.key,stage:'check',...refreshStageResources(check.key,'check')};
    const build=(await pool.query(`SELECT v.key,j.stage,j.version_id FROM rockdev.dataset_refresh_jobs j
      JOIN rockdev.dataset_refresh_versions v ON v.id=j.version_id JOIN rockdev.dataset_refresh_schedules s ON s.key=v.key
      WHERE s.enabled AND v.fingerprint=s.observed_fingerprint AND j.state NOT IN ('PUBLISHED','SUPERSEDED') AND j.retry_at<=clock_timestamp()
      AND (j.claim_until IS NULL OR j.claim_until<clock_timestamp()) ORDER BY j.retry_at,v.created_at LIMIT 1`)).rows[0];
    if(build)return {kind:'build',key:build.key,stage:build.stage,versionId:build.version_id,...refreshStageResources(build.key,build.stage)};
    const land=(await pool.query(`SELECT key FROM rockdev.land_data_sources WHERE enabled
      AND (refresh_deferred_until IS NULL OR refresh_deferred_until<=clock_timestamp())
      AND (state='PENDING' OR state='BUILDING' AND claim_until<clock_timestamp() OR state IN ('READY','FAILED') AND next_refresh_at<=clock_timestamp())
      ORDER BY requested_at,key LIMIT 1`)).rows[0];
    return land?{kind:'land',key:land.key,stage:'land',memoryMiB:768,growthGiB:land.key==='dgt-cadastro'?48:4}:{kind:'idle'};
  }
  if(action==='defer'){
    const request=z.object({key:z.union([DatasetRefreshKeySchema,z.string().regex(/^discovery-import:[a-f0-9-]{36}$/u)]),reason:z.string().min(1).max(2000)}).strict().parse(await boundedJson(inputFile!,8192));
    if(request.key.startsWith('discovery-import:')){
      await pool.query(`UPDATE rockdev.discovery_import_jobs SET stage='Waiting for resources',failure=$2,updated_at=clock_timestamp()
        WHERE id=$1 AND state IN ('QUEUED','RUNNING','ACTIVATING') AND (claim_until IS NULL OR claim_until<clock_timestamp())`,
        [request.key.slice('discovery-import:'.length),request.reason]);return {deferred:true,key:request.key};
    }
    await pool.query(`UPDATE rockdev.dataset_refresh_schedules SET state='DEFERRED',deferred_reason=$2,next_check_at=clock_timestamp()+interval '15 minutes'
      WHERE key=$1 AND enabled AND next_check_at<=clock_timestamp() AND (claim_until IS NULL OR claim_until<clock_timestamp())`,[request.key,request.reason]);
    await pool.query(`UPDATE rockdev.dataset_refresh_jobs j SET state='DEFERRED',deferred_reason=$2,retry_at=clock_timestamp()+interval '15 minutes'
      FROM rockdev.dataset_refresh_versions v WHERE v.id=j.version_id AND v.key=$1 AND j.state NOT IN ('PUBLISHED','SUPERSEDED')
      AND (j.claim_until IS NULL OR j.claim_until<clock_timestamp())`,[request.key,request.reason]);
    await pool.query(`UPDATE rockdev.land_data_sources SET refresh_deferred_reason=$2,refresh_deferred_until=clock_timestamp()+interval '15 minutes'
      WHERE key=$1 AND enabled AND (claim_until IS NULL OR claim_until<clock_timestamp())`,[request.key,request.reason]);
    return {deferred:true,key:request.key};
  }
  if(action==='check'){
    const key=inputFile?DatasetRefreshKeySchema.parse(process.argv[3]):undefined,claim=await claimDatasetCheck(pool,key);if(!claim)return {idle:true};
    const stop=heartbeat(()=>renewDatasetCheck(pool,claim));
    try{const result=await finishDatasetCheck(pool,claim,await observeDataset(claim.key,root!,claim.token,pool,signal));
      if(!result.changed)await discardUnchangedCheck(root!,claim.token);return {...result,key:claim.key};
    }catch(e){await failDatasetCheck(pool,claim,e instanceof Error?e.message:'Provider check failed').catch(()=>undefined);
      await discardUnchangedCheck(root!,claim.token);throw e;}
    finally{stop();}
  }
  if(action==='claim')return await claimDatasetBuild(pool,inputFile?UuidSchema.parse(inputFile):undefined)??{idle:true};
  if(action==='heartbeat'){await renewDatasetBuild(pool,await buildClaim());return {renewed:true};}
  if(action==='release'){
    const claim=await buildClaim();await releaseDatasetBuild(pool,claim,process.argv[4]??'Host publication failed',true);return {released:true};
  }
  if(action==='prepare-publication'||action==='stage-publication'||action==='activate-publication'||action==='rollback-publication'||action==='finish-publication'){
    const claim=await buildClaim(),stop=heartbeat(()=>renewDatasetBuild(pool,claim));
    try{
      if(action==='prepare-publication')return await prepareDatasetPublication(pool,claim,root!,await boundedJson(process.argv[4]!,8*1024**2));
      const publicationId=z.string().uuid().parse(process.argv[4]);
      if(action==='stage-publication')return await stageDatasetPublication(pool,claim,root!,publicationId);
      if(action==='finish-publication')return await finishDatasetPublication(pool,claim,root!,publicationId,await boundedJson(process.argv[5]!,1024**2));
      return await activateDatasetPublication(pool,claim,root!,publicationId,action==='rollback-publication');
    }finally{stop();}
  }
  if(action==='step'){
    const claim=await buildClaim(),stop=heartbeat(()=>renewDatasetBuild(pool,claim));
    try{const result=await buildDatasetStage(claim,root!,pool,signal);signal.throwIfAborted();
      await checkpointDatasetBuild(pool,claim,result.next,result.checkpoint,result.ready?'READY':'BUILDING','wait' in result&&result.wait===true);return {versionId:claim.versionId,stage:result.next,ready:result.ready};
    }catch(e){await releaseDatasetBuild(pool,claim,e instanceof Error?e.message:'Dataset build failed');throw e;}finally{stop();}
  }
  throw Error('Unknown dataset refresh operation');
}
try{process.stdout.write(canonicalJson(await main())+'\n');}
catch(e){console.error(JSON.stringify({event:'dataset-refresh-failed',message:e instanceof Error?e.message.slice(0,2000):'Dataset refresh failed'}));process.exitCode=1;}
finally{controller.abort();await pool.end();}
