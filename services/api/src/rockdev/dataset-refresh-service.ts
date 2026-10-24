import type {GeographyClient} from '@topomare/geography-client';
import {DatasetRefreshKeySchema,DatasetRefreshRequestSchema,DatasetRefreshStatusSchema,type DatasetRefreshSource} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryFail,discoveryTransaction} from './discovery-support.js';
import {listScanningSources,requestScanningSourceRefresh} from './scanning-selection-service.js';
import {requestLandRefresh} from './land-context-service.js';

const iso=(value:Date|string|null|undefined)=>value?new Date(value).toISOString():null;
const base={sourcePublishedAt:null,lastCheckedAt:null,lastImportedAt:null,nextCheckAt:null,activeVersion:null,candidateVersion:null,failure:null,deferredReason:null};
export async function datasetRefreshStatus(pool:Pick<DatabasePool,'query'>,shared?:GeographyClient){
  const scheduled=(await pool.query(`SELECT s.*,j.state job_state,j.failure job_failure,j.deferred_reason job_deferred,j.version_id
    FROM rockdev.dataset_refresh_schedules s LEFT JOIN LATERAL (
      SELECT j.* FROM rockdev.dataset_refresh_jobs j JOIN rockdev.dataset_refresh_versions v ON v.id=j.version_id
      WHERE v.key=s.key AND j.state NOT IN ('PUBLISHED','SUPERSEDED') ORDER BY v.created_at DESC LIMIT 1
    ) j ON true ORDER BY s.key`)).rows;
  const sources:DatasetRefreshSource[]=scheduled.map(r=>({...base,key:r.key,title:r.title,enabled:r.enabled,intervalDays:r.interval_days,
    state:!r.enabled?'DISABLED':r.job_state??(r.state==='CURRENT'&&new Date(r.next_check_at)<=new Date()?'DUE':r.state),
    sourcePublishedAt:r.source_published_at,lastCheckedAt:iso(r.last_checked_at),lastImportedAt:iso(r.last_imported_at),
    nextCheckAt:iso(r.next_check_at),activeVersion:r.active_version_id,candidateVersion:r.version_id??null,
    failure:r.job_failure??r.failure,deferredReason:r.job_deferred??r.deferred_reason}));
  const land=(await pool.query(`SELECT s.*,r.manifest->>'acquiredAt' acquired_at,r.created_at FROM rockdev.land_data_sources s
    LEFT JOIN rockdev.land_data_releases r ON r.id=s.active_release_id ORDER BY s.key`)).rows;
  for(const r of land){
    const key=r.dataset_key??({'cos2025':'cos','ifap-baldios2025':'ifap-baldios'} as Record<string,string>)[r.key]??r.key;
    sources.push({...base,key,title:key==='cos'?'DGT COS':key==='ifap-baldios'?'IFAP Baldios':'DGT cadastre',enabled:r.enabled,intervalDays:30,
      state:!r.enabled?'DISABLED':r.refresh_deferred_reason?'DEFERRED':r.state==='PENDING'?'QUEUED':r.state==='READY'?(r.next_refresh_at&&new Date(r.next_refresh_at)<=new Date()?'DUE':'CURRENT'):r.state,
      sourcePublishedAt:r.source_descriptor?.publishedAt??null,lastCheckedAt:iso(r.last_checked_at??r.created_at),lastImportedAt:r.acquired_at??null,
      nextCheckAt:iso(r.refresh_deferred_until??r.next_refresh_at),activeVersion:r.active_release_id,failure:r.failure,deferredReason:r.refresh_deferred_reason});
  }
  const scanning=await listScanningSources(pool);
  for(const s of scanning.sources){
    const manual=scanning.adapters.find(a=>a.key===s.adapter.key)?.mode==='UPLOAD';
    sources.push({...base,key:s.key,title:s.label,enabled:s.enabled,intervalDays:manual?null:s.refreshDays,
      state:!s.enabled?'DISABLED':manual?'MANUAL':s.refreshState==='PENDING'?'QUEUED':s.refreshState==='NEVER'?'DUE':s.refreshState,
      lastCheckedAt:s.lastCompleteAt,lastImportedAt:s.lastCompleteAt,nextCheckAt:manual?null:s.nextRefreshAt,activeVersion:s.activeSnapshotId});
  }
  const dgt=(await pool.query('SELECT catalog_sha256,observed_at FROM rockdev.dgt_catalog_snapshots ORDER BY observed_at DESC LIMIT 1')).rows[0];
  sources.push({...base,key:'dgt-catalog',title:'DGT source catalog',enabled:true,intervalDays:1,
    state:dgt&&new Date(dgt.observed_at).getTime()+86400000>Date.now()?'CURRENT':'DUE',
    lastCheckedAt:iso(dgt?.observed_at),nextCheckAt:dgt?new Date(new Date(dgt.observed_at).getTime()+86400000).toISOString():null,
    activeVersion:dgt?.catalog_sha256??null});
  if(shared){const owned=DatasetRefreshStatusSchema.parse(await shared.rpc('datasets.status')),keys=new Set(owned.sources.map(s=>s.key));return DatasetRefreshStatusSchema.parse({schemaVersion:1,sources:[...sources.filter(s=>!keys.has(s.key)),...owned.sources]});}
  return DatasetRefreshStatusSchema.parse({schemaVersion:1,sources});
}

export async function requestDatasetCheck(pool:DatabasePool,rawKey:unknown,raw:unknown,actor:string,shared?:GeographyClient){
  const key=DatasetRefreshKeySchema.parse(rawKey),{requestId}=DatasetRefreshRequestSchema.parse(raw);
  if(shared){const owned=DatasetRefreshStatusSchema.parse(await shared.rpc('datasets.status'));if(owned.sources.some(s=>s.key===key))return shared.rpc('datasets.request',[key,raw,actor]);}
  await discoveryTransaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['dataset-refresh-request:'+requestId]);
    const prior=(await db.query('SELECT key,actor_user_id FROM rockdev.dataset_refresh_requests WHERE id=$1',[requestId])).rows[0];
    if(prior){if(prior.key!==key||prior.actor_user_id!==actor)discoveryFail('dataset_refresh_conflict','Request ID already used');return;}
    const source=(await datasetRefreshStatus(db)).sources.find(s=>s.key===key);
    if(!source)discoveryFail('dataset_refresh_unknown','Unknown dataset');
    if(!source.enabled||source.state==='MANUAL')discoveryFail('dataset_refresh_disabled','Enable the source or supply its manual file in dataset administration');
    if(key==='dgt-catalog')discoveryFail('dataset_refresh_daily','The DGT catalog is checked by its daily acquisition worker');
    const landKey=({'cos':'cos2025','ifap-baldios':'ifap-baldios2025','dgt-cadastro':'dgt-cadastro'} as Record<string,string>)[key];
    if(landKey)await requestLandRefresh(db,{key:landKey},actor,2);
    else{
      const scanning=(await listScanningSources(db)).sources.find(s=>s.key===key);
      if(scanning&&!scanning.pendingSnapshotId)await requestScanningSourceRefresh(pool,actor,
        {requestId,sourceId:scanning.id,expectedRevision:scanning.revision,reason:'ON_DEMAND'},db);
    }
    await db.query(`INSERT INTO rockdev.dataset_refresh_requests(id,key,actor_user_id) VALUES($1,$2,$3)`,[requestId,key,actor]);
    await db.query(`UPDATE rockdev.dataset_refresh_schedules SET next_check_at=clock_timestamp(),requested_generation=requested_generation+1,
      state=CASE WHEN claim_until>clock_timestamp() THEN state ELSE 'DUE' END,failure=NULL,deferred_reason=NULL WHERE key=$1 AND enabled`,[key]);
    await db.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,target_type,target_id,detail)
      VALUES($1,'rockdev-api','rockdev.dataset-refresh.requested','dataset_refresh',$2,$3::jsonb)`,[actor,requestId,JSON.stringify({key})]);
  });
  return {requestId,key,queued:true};
}
