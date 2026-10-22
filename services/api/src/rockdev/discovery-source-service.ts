import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {DiscoverySourcesSchema,DiscoverySourceConfigurationSchema,DiscoverySourceToggleSchema,DiscoveryImportRequestSchema,
  DiscoveryImportActionSchema,ImportedPipelineKeySchema,DiscoveryImportPreviewSchema,type DiscoveryImportPreview} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';

const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const iso=(value:Date|string)=>new Date(value).toISOString();
const job=(r:Record<string,any>)=>({id:r.id,key:r.pipeline,state:r.state,createdAt:iso(r.created_at),updatedAt:iso(r.updated_at),
  processed:r.processed,total:r.total,stage:r.stage,failure:r.failure,snapshotId:r.snapshot_id,preview:r.preview});
// Probe the class index once per registered source/class; never decode every candidate payload for a legend.
export const DISCOVERY_SOURCE_CLASSES_SQL = `SELECT p.key pipeline,classes.kind
  FROM rockdev.candidate_pipelines p
  CROSS JOIN (VALUES ('MACHINE_BOULDER'),('COMPLEX_CLUSTER'),('ROCKFALL_RECEIVING'),('EXPOSED_BEDROCK'),('UNCLASSIFIED')) classes(kind)
  LEFT JOIN LATERAL (SELECT snapshot_id FROM rockdev.candidate_import_activations
    WHERE pipeline=p.key ORDER BY id DESC LIMIT 1) active ON true
  WHERE p.enabled AND CASE WHEN p.key='LIDAR_SCANNER' THEN EXISTS (
    SELECT 1 FROM rockdev.discovery_candidates c WHERE c.pipeline=p.key AND NOT c.excluded
      AND (CASE WHEN c.kind IN ('BOULDER','LOW_CLIFF','CLIMBING_FEATURE') THEN 'MACHINE_BOULDER'
        ELSE coalesce(rockdev.discovery_area_type(c.kind,c.payload),CASE WHEN c.kind='CLIFF_TO_APRON' THEN 'ROCKFALL_RECEIVING' ELSE 'COMPLEX_CLUSTER' END) END)=classes.kind
  ) ELSE EXISTS (
    SELECT 1 FROM rockdev.discovery_candidates c WHERE c.pipeline=p.key AND NOT c.excluded
      AND c.import_snapshot_id=active.snapshot_id
      AND (CASE WHEN c.kind IN ('BOULDER','LOW_CLIFF','CLIMBING_FEATURE') THEN 'MACHINE_BOULDER'
        ELSE coalesce(rockdev.discovery_area_type(c.kind,c.payload),CASE WHEN c.kind='CLIFF_TO_APRON' THEN 'ROCKFALL_RECEIVING' ELSE 'COMPLEX_CLUSTER' END) END)=classes.kind
  ) END`;
export async function discoverySources(db:DiscoveryDatabase){
  const sources=(await db.query(`SELECT p.*,s.id snapshot_id,coalesce(staged.record_count,s.feature_count) feature_count,a.activated_at,s.receipt
    FROM rockdev.candidate_pipelines p LEFT JOIN LATERAL(SELECT * FROM rockdev.candidate_import_activations
    WHERE pipeline=p.key ORDER BY id DESC LIMIT 1) a ON true LEFT JOIN rockdev.candidate_import_snapshots s ON s.id=a.snapshot_id
    LEFT JOIN rockdev.discovery_import_staging staged ON staged.snapshot_id=s.id
    ORDER BY p.key='LIDAR_SCANNER' DESC,p.label LIMIT 200`)).rows;
  const classes=(await db.query(DISCOVERY_SOURCE_CLASSES_SQL)).rows;
  const jobs=(await db.query(`SELECT * FROM (SELECT j.*,row_number() OVER(PARTITION BY pipeline ORDER BY created_at DESC,id DESC) n
    FROM rockdev.discovery_import_jobs j) recent WHERE n<=10 ORDER BY created_at DESC`)).rows;
  let remainingFeatures=100;
  for(const j of jobs)if(j.preview){j.preview={...j.preview,features:j.preview.features.slice(0,remainingFeatures)};remainingFeatures-=j.preview.features.length;j.preview.sampled=j.preview.total>j.preview.features.length;}
  return DiscoverySourcesSchema.parse({schemaVersion:1,sources:sources.map(p=>({key:p.key,label:p.label,attribution:p.attribution,
    referenceUrl:p.reference_url,candidateClasses:classes.filter(c=>c.pipeline===p.key).map(c=>c.kind),enabled:p.enabled,revision:p.revision,custom:p.key.startsWith('CUSTOM_'),
    activeSnapshot:p.snapshot_id?{id:p.snapshot_id,records:p.feature_count,activatedAt:iso(p.activated_at),
      sourcePublishedAt:null}:null,
    jobs:jobs.filter(j=>j.pipeline===p.key).map(job)}))});
}
async function action<T>(pool:DatabasePool,actor:string,requestId:string,kind:string,input:unknown,work:(db:DiscoveryDatabase)=>Promise<T>):Promise<T>{
  return discoveryTransaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['discovery-source-action:'+requestId]);
    const fingerprint=sha(input),prior=(await db.query('SELECT * FROM rockdev.discovery_source_actions WHERE request_id=$1',[requestId])).rows[0];
    if(prior){if(prior.actor_user_id!==actor||prior.action!==kind||prior.fingerprint!==fingerprint)
      discoveryFail('discovery_source_conflict','This request ID was already used for another action.');return prior.result as T;}
    const result=await work(db);
    await db.query('INSERT INTO rockdev.discovery_source_actions(request_id,actor_user_id,action,fingerprint,result) VALUES($1,$2,$3,$4,$5)',
      [requestId,actor,kind,fingerprint,JSON.stringify(result)]);
    await db.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail) VALUES($1,$2,'rockdev.discovery',$3,$4)`,
      [actor,kind,requestId,JSON.stringify({fingerprint,result})]);return result;
  });
}
export async function configureDiscoverySource(pool:DatabasePool,actor:string,raw:unknown){
  const input=DiscoverySourceConfigurationSchema.parse(raw);
  return action(pool,actor,input.requestId,'rockdev.discovery.source.configured',input,async db=>{
    const key=input.key??'CUSTOM_'+randomUUID().replaceAll('-','').toUpperCase();
    if(!input.key){
      if(input.expectedRevision!==0)discoveryFail('discovery_source_revision','New sources start at revision zero.');
      // Bound registry growth as well as each import. Serializes only source creation.
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:discovery-sources',0))");
      if(Number((await db.query('SELECT count(*) n FROM rockdev.candidate_pipelines')).rows[0]!.n)>=200)
        discoveryFail('discovery_source_limit','The source registry is full.');
      await db.query(`INSERT INTO rockdev.candidate_pipelines(key,label,label_policy,default_score,attribution,enabled,reference_url,updated_by)
        VALUES($1,$2,'NONE',0.35,$3,true,$4,$5)`,[key,input.label,input.attribution,input.referenceUrl,actor]);
    }else if(!(await db.query(`UPDATE rockdev.candidate_pipelines SET label=$2,attribution=$3,reference_url=$4,revision=revision+1,updated_by=$5,updated_at=clock_timestamp()
      WHERE key=$1 AND revision=$6`,[key,input.label,input.attribution,input.referenceUrl,actor,input.expectedRevision])).rowCount)
      discoveryFail('discovery_source_revision','The source changed. Refresh before saving.');
    return {key};
  });
}
export async function toggleDiscoverySource(pool:DatabasePool,actor:string,rawKey:unknown,raw:unknown){
  const key=ImportedPipelineKeySchema.parse(rawKey),input=DiscoverySourceToggleSchema.parse(raw);
  return action(pool,actor,input.requestId,'rockdev.discovery.source.toggled',{key,...input},async db=>{
    await db.query('SELECT key FROM rockdev.candidate_pipelines WHERE key=$1 FOR UPDATE',[key]);
    if((await db.query("SELECT 1 FROM rockdev.discovery_import_jobs WHERE pipeline=$1 AND state IN ('QUEUED','RUNNING','ACTIVATING')",[key])).rowCount)
      discoveryFail('discovery_import_busy','An update is already running for this source.');
    if(!(await db.query(`UPDATE rockdev.candidate_pipelines SET enabled=$2,revision=revision+1,updated_by=$3,updated_at=clock_timestamp()
      WHERE key=$1 AND revision=$4`,[key,input.enabled,actor,input.expectedRevision])).rowCount)
      discoveryFail('discovery_source_revision','The source changed. Refresh before saving.');
    // Requeue uses the same admitted worker as imports; the HTTP request never waits on a national footprint join.
    const id=randomUUID();
    await db.query(`INSERT INTO rockdev.discovery_import_inputs(id,pipeline,payload,created_by) VALUES($1,$2,$3,$4)`,[id,key,JSON.stringify({requeue:true}),actor]);
    await db.query(`INSERT INTO rockdev.discovery_import_jobs(id,pipeline,expected_revision,created_by,stage)
      VALUES($1,$2,$3,$4,'Updating source visibility')`,[id,key,input.expectedRevision+1,actor]);
    return {key,id};
  });
}
export async function requestDiscoveryImport(pool:DatabasePool,actor:string,rawKey:unknown,raw:unknown){
  const key=ImportedPipelineKeySchema.parse(rawKey),input=DiscoveryImportRequestSchema.parse(raw),custom=key.startsWith('CUSTOM_');
  if(custom&&(!input.fileName||input.document===undefined||!input.mapping)||!custom&&(input.document!==undefined||input.fileName||input.mapping))
    discoveryFail('discovery_import_input',custom?'Choose a GeoJSON file and its field mapping.':'This source is fetched from its configured provider.');
  if(Buffer.byteLength(JSON.stringify(input.document??null))>32*1024**2)discoveryFail('discovery_import_size','GeoJSON files must be at most 32 MiB.');
  return action(pool,actor,input.requestId,'rockdev.discovery.import.requested',{key,...input},async db=>{
    const source=(await db.query('SELECT * FROM rockdev.candidate_pipelines WHERE key=$1 FOR UPDATE',[key])).rows[0];
    if(!source||source.revision!==input.expectedRevision)discoveryFail('discovery_source_revision','The source changed. Refresh before importing.');
    if(!source.enabled)discoveryFail('discovery_source_disabled','Enable the source before importing.');
    const busy=(await db.query("SELECT id FROM rockdev.discovery_import_jobs WHERE pipeline=$1 AND state IN ('QUEUED','RUNNING','ACTIVATING')",[key])).rows[0];
    if(busy)discoveryFail('discovery_import_busy','An update is already running for this source.');
    const base=(await db.query('SELECT snapshot_id FROM rockdev.candidate_import_activations WHERE pipeline=$1 ORDER BY id DESC LIMIT 1',[key])).rows[0];
    const id=randomUUID();await db.query('INSERT INTO rockdev.discovery_import_inputs(id,pipeline,payload,created_by) VALUES($1,$2,$3,$4)',[id,key,JSON.stringify(input),actor]);
    await db.query(`INSERT INTO rockdev.discovery_import_jobs(id,pipeline,expected_revision,base_snapshot_id,created_by) VALUES($1,$2,$3,$4,$5)`,
      [id,key,source.revision,base?.snapshot_id??null,actor]);return {id};
  });
}
export async function commandDiscoveryImport(pool:DatabasePool,actor:string,rawId:unknown,kind:'activate'|'retry',raw:unknown){
  const id=z.string().uuid().parse(rawId),input=DiscoveryImportActionSchema.parse(raw);
  return action(pool,actor,input.requestId,'rockdev.discovery.import.'+kind,{id,...input},async db=>{
    const selected=(await db.query('SELECT pipeline FROM rockdev.discovery_import_jobs WHERE id=$1',[id])).rows[0];
    if(!selected)discoveryFail('discovery_import_missing','Import not found.');
    // Source then job is the shared lock order for queueing and activation.
    const source=(await db.query('SELECT * FROM rockdev.candidate_pipelines WHERE key=$1 FOR UPDATE',[selected.pipeline])).rows[0];
    const item=(await db.query('SELECT * FROM rockdev.discovery_import_jobs WHERE id=$1 FOR UPDATE',[id])).rows[0]!;
    if(!source.enabled||source.revision!==input.expectedRevision)discoveryFail('discovery_source_revision','The source changed. Refresh before continuing.');
    if(kind==='activate'){
      if(item.state!=='PREVIEW'||!item.preview||item.pipeline.startsWith('CUSTOM_')&&item.preview.invalid>0)
        discoveryFail('discovery_import_preview','Review a valid completed import before activation.');
      const current=(await db.query('SELECT snapshot_id FROM rockdev.candidate_import_activations WHERE pipeline=$1 ORDER BY id DESC LIMIT 1',[item.pipeline])).rows[0];
      if((current?.snapshot_id??null)!==item.base_snapshot_id)discoveryFail('discovery_import_stale','Another import became current. Prepare a new preview.');
    }else if(item.state!=='FAILED')discoveryFail('discovery_import_retry','Only failed imports can be retried.');
    const state=kind==='activate'||item.activation_requested?'ACTIVATING':'QUEUED';
    if((await db.query("SELECT id FROM rockdev.discovery_import_jobs WHERE pipeline=$1 AND id<>$2 AND state IN ('QUEUED','RUNNING','ACTIVATING')",[item.pipeline,id])).rowCount)
      discoveryFail('discovery_import_busy','An update is already running for this source.');
    await db.query(`UPDATE rockdev.discovery_import_jobs SET state=$2,activation_requested=$3,expected_revision=$4,
      failure=NULL,claim_token=NULL,claim_until=NULL,updated_at=clock_timestamp() WHERE id=$1`,[id,state,state==='ACTIVATING',source.revision]);return {id};
  });
}
export async function importPreview(db:DiscoveryDatabase,snapshotId:string,baseId:string|null,invalid=0,errors:string[]=[]):Promise<DiscoveryImportPreview>{
  const counts=(await db.query(`WITH n AS (SELECT source_record_key,kind,location,footprint,payload->'origin' origin FROM rockdev.discovery_candidates WHERE import_snapshot_id=$1),
    o AS (SELECT source_record_key,kind,location,footprint,payload->'origin' origin FROM rockdev.discovery_candidates WHERE import_snapshot_id=$2),
    compared AS (SELECT n.source_record_key nk,o.source_record_key ok,n.kind IS NOT DISTINCT FROM o.kind AND n.origin IS NOT DISTINCT FROM o.origin
      AND ST_Equals(n.location,o.location) AND ST_Equals(n.footprint,o.footprint) same FROM n FULL JOIN o USING(source_record_key))
    SELECT count(*) FILTER(WHERE nk IS NOT NULL)::int total,count(*) FILTER(WHERE ok IS NULL)::int added,
      count(*) FILTER(WHERE nk IS NULL)::int removed,count(*) FILTER(WHERE nk IS NOT NULL AND ok IS NOT NULL AND NOT same)::int changed,
      count(*) FILTER(WHERE same)::int unchanged FROM compared`,[snapshotId,baseId])).rows[0]!;
  const features=(await db.query(`SELECT source_record_key id,payload#>>'{origin,label}' label,
    ST_AsGeoJSON(CASE WHEN kind<>'SCOUTING_AREA' THEN location WHEN ST_NPoints(footprint)<=256 THEN footprint
      WHEN ST_NPoints(ST_SimplifyPreserveTopology(footprint,0.0001))<=256 THEN ST_SimplifyPreserveTopology(footprint,0.0001) ELSE ST_Envelope(footprint) END,6)::jsonb geometry
    FROM rockdev.discovery_candidates WHERE import_snapshot_id=$1 ORDER BY source_record_key LIMIT 100`,[snapshotId])).rows;
  return DiscoveryImportPreviewSchema.parse({...counts,invalid,errors:errors.slice(0,100),features,sampled:counts.total>features.length});
}

export async function savedOpportunitySources(db:DiscoveryDatabase,raw:unknown){
  const {placeIds}=z.object({placeIds:z.array(z.string().uuid()).max(10_000)}).strict().parse(raw);
  if(!placeIds.length)return {sources:{}};
  const rows=(await db.query(`WITH reviewed AS (
    SELECT DISTINCT r.place_id,c.object_id,r.candidate_id FROM rockdev.discovery_place_reviews r
    JOIN rockdev.discovery_candidates c ON c.id=r.candidate_id WHERE r.place_id=ANY($1::uuid[])
  ), active AS (SELECT DISTINCT ON(pipeline) pipeline,snapshot_id FROM rockdev.candidate_import_activations ORDER BY pipeline,id DESC)
  SELECT DISTINCT r.place_id,p.key,p.label FROM reviewed r JOIN rockdev.discovery_candidates c ON c.object_id=r.object_id
  JOIN rockdev.candidate_pipelines p ON p.key=c.pipeline LEFT JOIN active a ON a.pipeline=c.pipeline
  WHERE c.id=r.candidate_id OR c.import_snapshot_id=a.snapshot_id ORDER BY r.place_id,p.key`,[placeIds])).rows;
  const sources:Record<string,{key:string;label:string}[]>={};
  for(const row of rows)(sources[row.place_id]??=[]).push({key:row.key,label:row.label});return {sources};
}
