import {geographyProfile} from './geography-profile.js';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,open,readFile,rm,rmdir,statfs,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {discoveryGeoJson,DiscoveryImportMappingSchema,type ImportedCandidatePipeline,type CandidateImportRecord} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryTransaction} from './discovery-support.js';
import {importCandidateSnapshot,activateCandidateSnapshot,queueCoveredPlaces} from './candidate-import-service.js';
import {importPreview} from './discovery-source-service.js';
import {ESPELEO_PT_KML_URL,ESPELEO_PT_MAX_BYTES,parseEspeleoPtKml} from './espeleopt-import.js';
import {osmCandidateRecordStream} from './osm-candidate-import.js';
import {readTextLines} from './read-text-lines.js';

type Dependencies={jobId?:string;root:string;scripts:string;signal:AbortSignal;python?:string;fetch?:typeof fetch};
const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const MAX_SOURCE_REDIRECTS=5;
/** One bounded, durable job. Tests use the same worker with a fixture provider. */
export async function runDiscoveryImport(pool:DatabasePool,deps:Dependencies):Promise<boolean>{
  const lock=await pool.connect();let locked=false;
  try{
    locked=(await lock.query("SELECT pg_try_advisory_lock(hashtextextended('rockdev:candidate-import-worker',0)) locked")).rows[0]?.locked===true;
    if(!locked)return false;
    const token=randomUUID();
    const item=await discoveryTransaction(pool,async db=>{
      const row=(await db.query(`SELECT j.*,i.payload FROM rockdev.discovery_import_jobs j JOIN rockdev.discovery_import_inputs i USING(id)
        WHERE ($1::uuid IS NULL OR j.id=$1) AND j.state IN ('QUEUED','RUNNING','ACTIVATING') AND (j.claim_until IS NULL OR j.claim_until<clock_timestamp())
        ORDER BY j.created_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`,[deps.jobId??null])).rows[0];
      if(!row)return;
      await db.query(`UPDATE rockdev.discovery_import_jobs SET state=CASE WHEN activation_requested THEN 'ACTIVATING' ELSE 'RUNNING' END,
        claim_token=$2,claim_until=clock_timestamp()+interval '5 minutes',failure=NULL,updated_at=clock_timestamp() WHERE id=$1`,[row.id,token]);return row;
    });
    if(!item)return false;
    const controller=new AbortController(),signal=AbortSignal.any([deps.signal,controller.signal,AbortSignal.timeout(8*3600000)]);
    const work=join(deps.root,'candidate-imports',item.id,token);let progress=Promise.resolve(),workCreated=false;
    const update=async(stage:string,processed?:number,total?:number)=>{
      signal.throwIfAborted();
      const result=await pool.query(`UPDATE rockdev.discovery_import_jobs SET stage=$3,processed=coalesce($4,processed),total=coalesce($5,total),
        claim_until=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp() WHERE id=$1 AND claim_token=$2 AND claim_until>clock_timestamp()`,
        [item.id,token,stage,processed??null,total??null]);if(!result.rowCount)throw Error('Import lease lost.');
    };
    let renewing=false;
    const timer=setInterval(()=>{if(renewing)return;renewing=true;void pool.query(`UPDATE rockdev.discovery_import_jobs SET
      claim_until=clock_timestamp()+interval '5 minutes' WHERE id=$1 AND claim_token=$2 AND claim_until>clock_timestamp()`,[item.id,token])
      .then(r=>{if(!r.rowCount)controller.abort(Error('Import lease lost.'));}).catch(e=>controller.abort(e)).finally(()=>{renewing=false;});},30_000);
    const fetcher=deps.fetch??fetch;
    // A public dataset may redirect within its own origin: Geofabrik's portugal-latest.osm.pbf is a 307 to the dated
    // extract (11-13, job 093bda00 failed "fetch failed"). A redirect anywhere else is still refused.
    const sourceFetch=async(url:string)=>{
      const origin=new URL(url).origin;let current=new URL(url);
      for(let hop=0;hop<=MAX_SOURCE_REDIRECTS;hop++){
        const response=await fetcher(current.href,{signal,redirect:'manual'});
        const location=response.status>=300&&response.status<400?response.headers.get('location'):null;
        if(!location)return response;
        await response.body?.cancel();const next=new URL(location,current);
        if(next.origin!==origin)throw Error('Source redirected to another origin.');
        current=next;
      }
      throw Error('Source redirected too many times.');
    };
    const download=async(url:string,path:string,limit:number)=>{
      const response=await sourceFetch(url);if(!response.ok||!response.body)throw Error(`Source returned HTTP ${response.status}.`);
      const file=await open(path,'wx',0o600),digest=createHash('sha256'),md5=createHash('md5');let bytes=0;
      try{for await(const value of response.body){signal.throwIfAborted();bytes+=value.byteLength;if(bytes>limit)throw Error('Source exceeds its import limit.');
        digest.update(value);md5.update(value);await file.write(value);}await file.sync();}finally{await file.close();}
      return {sha256:digest.digest('hex'),md5:md5.digest('hex')};
    };
    try{
      const source=(await pool.query('SELECT * FROM rockdev.candidate_pipelines WHERE key=$1',[item.pipeline])).rows[0];
      if(!source||source.revision!==item.expected_revision||!source.enabled&&!item.payload.requeue)throw Error('Source settings changed. Refresh and retry the import.');
      if(item.payload.requeue){
        const current=(await pool.query('SELECT snapshot_id FROM rockdev.candidate_import_activations WHERE pipeline=$1 ORDER BY id DESC LIMIT 1',[item.pipeline])).rows[0];
        if(current)await queueCoveredPlaces(pool,current.snapshot_id,200,()=>update('Updating source visibility'));
        await pool.query(`UPDATE rockdev.discovery_import_jobs SET state='ACTIVE',stage='Source visibility updated',claim_token=NULL,claim_until=NULL,
          updated_at=clock_timestamp() WHERE id=$1 AND claim_token=$2`,[item.id,token]);return true;
      }
      if(item.activation_requested){
        await update('Activating reviewed snapshot');
        await discoveryTransaction(pool,async db=>{
          await db.query('SELECT key FROM rockdev.candidate_pipelines WHERE key=$1 FOR UPDATE',[item.pipeline]);
          const owned=(await db.query(`SELECT j.*,p.enabled,p.revision FROM rockdev.discovery_import_jobs j JOIN rockdev.candidate_pipelines p ON p.key=j.pipeline
            WHERE j.id=$1 AND j.claim_token=$2 AND j.claim_until>clock_timestamp() FOR UPDATE OF j,p`,[item.id,token])).rows[0];
          if(!owned||!owned.enabled||owned.revision!==owned.expected_revision)throw Error('Source settings changed before activation.');
          const complete=(await db.query('SELECT 1 FROM rockdev.discovery_import_staging WHERE snapshot_id=$1',[item.snapshot_id])).rowCount;
          if(!complete||!owned.preview||item.pipeline.startsWith('CUSTOM_')&&owned.preview.invalid)throw Error('The import has no valid completed preview.');
          const current=(await db.query('SELECT snapshot_id FROM rockdev.candidate_import_activations WHERE pipeline=$1 ORDER BY id DESC LIMIT 1',[item.pipeline])).rows[0]?.snapshot_id??null;
          if(current!==item.base_snapshot_id&&current!==item.snapshot_id)throw Error('Another snapshot is current. Prepare a new preview.');
          await activateCandidateSnapshot(db,item.pipeline,item.snapshot_id);
        });
        await queueCoveredPlaces(pool,item.snapshot_id,200,()=>update('Updating places after activation'));
        await pool.query(`UPDATE rockdev.discovery_import_jobs SET state='ACTIVE',stage='Import active',claim_token=NULL,claim_until=NULL,
          updated_at=clock_timestamp() WHERE id=$1 AND claim_token=$2`,[item.id,token]);return true;
      }
      const space=await statfs(deps.root),growth=(item.pipeline==='OSM_FEATURES'?14:1)*1024**3;
      if(space.bavail*space.bsize<growth+8*1024**3)throw Error('Waiting for import storage capacity. Retry when space is available.');
      await mkdir(work,{recursive:true,mode:0o700});workCreated=true;if(await realpath(work)!==resolve(work))throw Error('Import directory contains a symlink.');
      console.log(JSON.stringify({owner:'rockdev-candidate-import',id:item.id,work,removalCondition:'attempt completion'}));
      let records:Iterable<CandidateImportRecord>|AsyncIterable<CandidateImportRecord>,sourceSha256:string,sourceUrl:string|null=source.reference_url,
        fetchedAt=new Date().toISOString(),recordCount=0,invalid=0,errors:string[]=[];
      await update('Reading source');
      if(item.pipeline.startsWith('CUSTOM_')){
        const mapping=DiscoveryImportMappingSchema.parse(item.payload.mapping),converted=discoveryGeoJson(item.payload.document,mapping);
        records=converted.records;recordCount=converted.records.length;invalid=converted.invalid;errors=converted.errors;
        sourceSha256=hash(JSON.stringify({document:item.payload.document,mapping}));
      }else if(item.pipeline==='ESPELEO_PT'){
        sourceUrl=ESPELEO_PT_KML_URL;const path=join(work,'caves.kml'),binding=await download(sourceUrl,path,ESPELEO_PT_MAX_BYTES);
        const parsed=parseEspeleoPtKml(await readFile(path,'utf8'));records=parsed.records;recordCount=parsed.records.length;sourceSha256=binding.sha256;
        invalid=parsed.skipped;if(invalid)errors.push(`${invalid} source records could not be imported.`);
      }else{
        sourceUrl=geographyProfile()?.imports?.osmUrl??'';if(!sourceUrl)throw Error('OSM import source is not configured');
        const checksum=await sourceFetch(sourceUrl+'.md5');if(!checksum.ok)throw Error('OSM checksum unavailable.');
        if(!checksum.body)throw Error('OSM checksum unavailable.');
        let checksumText='',checksumBytes=0;for await(const part of checksum.body){checksumBytes+=part.byteLength;if(checksumBytes>1024)throw Error('OSM checksum exceeds its bound.');checksumText+=Buffer.from(part).toString('utf8');}
        const md5=checksumText.match(/^([a-f0-9]{32})\s/u)?.[1];if(!md5)throw Error('OSM checksum invalid.');
        const path=join(work,'region.osm.pbf'),binding=await download(sourceUrl,path,1024**3);if(binding.md5!==md5)throw Error('OSM changed during acquisition. Retry the update.');
        await update('Extracting OpenStreetMap opportunities');
        const output=join(work,'features.geojsonl'),receipt=join(work,'receipt.json');
        await new Promise<void>((done,fail)=>{const child=spawn(deps.python??'/opt/geospatial/bin/python',[join(deps.scripts,'extract-osm-candidates.py'),
          '--source',path,'--source-url',sourceUrl!,'--source-sha256',binding.sha256,'--output',output,'--receipt',receipt,'--node-index',join(work,'nodes.index')],
          {stdio:['ignore','ignore','inherit'],signal,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',OMP_NUM_THREADS:'1'}});
          let failure:Error|undefined;child.once('error',error=>{failure=error;});
          // Wait for close, including aborted children, before removing their files.
          child.once('close',code=>code===0&&!failure?done():fail(failure??Error('OSM extraction failed.')));});
        const receiptFile=await open(receipt,'r');let extracted:Record<string,any>;
        try{if((await receiptFile.stat()).size>65536)throw Error('OSM receipt exceeds its bound.');extracted=JSON.parse(await receiptFile.readFile('utf8'));}finally{await receiptFile.close();}
        const lines=()=>readTextLines(output),digest=createHash('sha256');
        const counted=osmCandidateRecordStream((async function*(){for await(const line of lines()){digest.update(line+'\n');yield line;}})());
        for await(const _ of counted.records){signal.throwIfAborted();recordCount++;}
        invalid=counted.skipped.invalid;
        if(invalid)errors.push(`${invalid} source records could not be imported.`);
        sourceSha256=digest.digest('hex');if(sourceSha256!==extracted.featureSha256)throw Error('OSM extraction checksum changed.');
        fetchedAt=new Date(extracted.snapshotAt).toISOString();records=osmCandidateRecordStream(lines()).records;
      }
      const result=await importCandidateSnapshot(pool,{contract:'topomare.rockdev.candidate-import.v1',pipeline:item.pipeline as ImportedCandidatePipeline,
        sourceSha256,sourceUrl,fetchedAt,recordCount},records,item.created_by,{stageOnly:true,signal,
        onProgress:(done,total)=>{progress=progress.then(()=>update('Preparing preview',done,total));progress.catch(e=>controller.abort(e));}});
      await progress;signal.throwIfAborted();invalid+=result.skipped;if(result.skipped)errors.push(`${result.skipped} records have invalid or oversized geometry.`);
      const preview=await importPreview(pool,result.snapshotId,item.base_snapshot_id,invalid,errors);
      await pool.query(`UPDATE rockdev.discovery_import_jobs SET state='PREVIEW',stage='Ready for review',snapshot_id=$3,preview=$4,
        processed=$5,total=$5,claim_token=NULL,claim_until=NULL,updated_at=clock_timestamp() WHERE id=$1 AND claim_token=$2 AND claim_until>clock_timestamp()`,
        [item.id,token,result.snapshotId,JSON.stringify(preview),recordCount]);
    }catch(error){
      await progress.catch(()=>undefined);
      await pool.query(`UPDATE rockdev.discovery_import_jobs SET state='FAILED',failure=$3,claim_token=NULL,claim_until=NULL,
        updated_at=clock_timestamp() WHERE id=$1 AND claim_token=$2`,[item.id,token,error instanceof Error?error.message.slice(0,2000):'Import failed.']);
    }finally{clearInterval(timer);if(workCreated){await rm(work,{recursive:true,force:true});await rmdir(join(deps.root,'candidate-imports',item.id)).catch(e=>{if(e.code!=='ENOTEMPTY'&&e.code!=='ENOENT')throw e;});}}
    return true;
  }finally{if(locked)await lock.query("SELECT pg_advisory_unlock(hashtextextended('rockdev:candidate-import-worker',0))");lock.release();}
}
