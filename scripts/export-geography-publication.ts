import pg from 'pg';
import {to as copyTo} from 'pg-copy-streams';
import {constants} from 'node:fs';
import {open,mkdir,writeFile,readFile} from 'node:fs/promises';
import {join,basename,isAbsolute} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {canonicalJson,RockdevNationalMapCatalogSchema,GeographyProfileSchema,DiscoveryArtifactSchema,ApproachNetworkManifestSchema} from '@topomare/rockdev-contracts';

// Producer-side only. This process reads Rockdev's own published state; the consumer never receives its database credential.
const Table=z.object({table:z.string().regex(/^[a-z][a-z0-9_]*$/u),source:z.string().regex(/^[a-z][a-z0-9_]*$/u),columns:z.array(z.string().regex(/^[a-z][a-z0-9_]*$/u)).min(1)}).strict();
const tables=Table.array().parse(JSON.parse(await readFile(new URL('./geography-publication-tables.json',import.meta.url),'utf8')));
const quote=(s:string)=>'"'+s+'"';
export function publicationSelect(spec:z.infer<typeof Table>){
  const table=Table.parse(spec),source=table.source;
  const approved=`EXISTS(SELECT 1 FROM rockdev.overlay_sources o JOIN rockdev.scanning_source_packages p ON p.id=o.source_id WHERE o.source_id=s.source_id AND o.publication_allowed AND p.enabled)`;
  let where='true';
  if(source==='discovery_sources')where="EXISTS(SELECT 1 FROM rockdev.discovery_map_publications p WHERE p.source_sha256=s.manifest_sha256 AND p.modality='VISUAL' AND p.receipt->>'status'='COMPLETED')";
  if(source==='discovery_map_publications')where="s.modality='VISUAL' AND s.receipt->>'status'='COMPLETED'";
  if(source==='imagery_overview_publications')where="EXISTS(SELECT 1 FROM rockdev.discovery_map_publications p WHERE p.revision=s.parent_revision AND p.modality='VISUAL' AND p.receipt->>'status'='COMPLETED')";
  if(source==='dataset_refresh_schedules')where="s.key NOT IN ('orthophotos','lidar')";
  if(['dataset_refresh_checks','dataset_refresh_versions'].includes(source))where="s.key NOT IN ('orthophotos','lidar')";
  if(source==='dataset_refresh_publications')where="EXISTS(SELECT 1 FROM rockdev.dataset_refresh_versions v WHERE v.id=s.version_id AND v.key NOT IN ('orthophotos','lidar'))";
  if(source==='scanning_source_packages')where='EXISTS(SELECT 1 FROM rockdev.overlay_sources o WHERE o.source_id=s.id)';
  if(source==='scanning_source_snapshots')where="s.state<>'PENDING' AND EXISTS(SELECT 1 FROM rockdev.overlay_sources o WHERE o.source_id=s.source_id)";
  if(source==='scanning_source_features'||source==='overlay_feature_parts')where=`EXISTS(SELECT 1 FROM rockdev.scanning_source_snapshots snap JOIN rockdev.overlay_sources o ON o.source_id=snap.source_id JOIN rockdev.scanning_source_packages p ON p.id=o.source_id WHERE snap.id=s.snapshot_id AND snap.state='COMPLETE' AND o.publication_allowed AND p.enabled)`;
  const columns=table.columns.map(name=>{
    if(source==='dataset_refresh_schedules'&&['claim_token','claim_until','claimed_generation'].includes(name))return 'NULL AS '+quote(name);
    if(source==='dataset_refresh_schedules'&&name==='state')return "CASE WHEN s.state IN ('CHECKING','BUILDING','READY','PUBLISHING','QUEUED') THEN 'DUE' ELSE s.state END AS state";
    if(['claim_token','claim_until'].includes(name))return 'NULL AS '+quote(name);
    if(name==='reserved_bytes')return '0 AS '+quote(name);
    // Retain only public provider coordinates in copied adapter metadata.
    if(source==='scanning_source_packages'&&name==='adapter_config')return "(SELECT jsonb_object_agg(key,value) FROM jsonb_each(s.adapter_config) WHERE key IN ('url','idProperty','nameProperty','readMetadata','queryMode')) AS adapter_config";
    if(source==='scanning_source_snapshots'&&name==='adapter')return "CASE WHEN s.adapter IS NULL THEN NULL ELSE jsonb_build_object('key',s.adapter->>'key','kind',s.adapter->>'kind','config',jsonb_build_object('url',coalesce((SELECT definition->>'url' FROM rockdev.overlay_sources WHERE source_id=s.source_id),s.adapter->'config'->>'url'))) END AS adapter";
    return 's.'+quote(name);
  });
  return `SELECT ${columns.join(',')} FROM rockdev.${quote(source)} s WHERE ${where}`;
}
export async function exportGeographyPublication(pool:pg.Pool,output:string,config:unknown,imageryOnly=false){
  if(!isAbsolute(output))throw Error('Export requires an absolute staging directory');await mkdir(output,{recursive:false,mode:0o700});
  const configuration=imageryOnly?null:z.object({schemaVersion:z.literal(1),id:z.string(),revision:z.string(),geography:GeographyProfileSchema,national:RockdevNationalMapCatalogSchema}).strict().parse(config);
  const packet={schemaVersion:1,contract:imageryOnly?'topomare.geography-imagery-publication.v1':'topomare.geography-publication.v1',id:randomUUID(),producer:'rockdev',createdAt:new Date().toISOString(),tables:[] as {table:string;columns:string[];rows:number;files:{file:string;sha256:string;byteSize:number}[]}[],artifacts:[] as {kind:string;key:string;sha256:string;byteSize:number}[],...(configuration?{configuration}:{})};
  const client=await pool.connect();
  try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query('SET LOCAL statement_timeout=0');
    for(const table of tables.filter(t=>!imageryOnly||['imagery_source_manifests','imagery_publications','imagery_overview_publications'].includes(t.table))){
      const stream=client.query(copyTo(`COPY (${publicationSelect(table)}) TO STDOUT WITH(FORMAT csv)`));
      const files:{file:string;sha256:string;byteSize:number}[]=[];let chunks:Buffer[]=[],size=0;
      const flush=async()=>{if(!size)return;if(imageryOnly&&packet.tables.reduce((n,t)=>n+t.files.reduce((a,f)=>a+f.byteSize,0),0)+files.reduce((n,f)=>n+f.byteSize,0)+size>1024**3)throw Error('Imagery publication metadata exceeds one GiB');const bytes=Buffer.concat(chunks),sha256=createHash('sha256').update(bytes).digest('hex'),file=sha256+'.part';try{await writeFile(join(output,file),bytes,{flag:'wx',mode:0o600});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}files.push({file,sha256,byteSize:size});chunks=[];size=0;};
      for await(const raw of stream){let bytes=Buffer.from(raw);while(bytes.length){const take=Math.min(bytes.length,64*1024**2-size);chunks.push(bytes.subarray(0,take));size+=take;bytes=bytes.subarray(take);if(size===64*1024**2)await flush();}}
      await flush();packet.tables.push({table:table.table,columns:table.columns,rows:stream.rowCount,files});
      console.info(JSON.stringify({event:'geography-table-exported',table:table.table,rows:stream.rowCount,bytes:files.reduce((n,f)=>n+f.byteSize,0)}));
    }
    const artifacts=new Map<string,{kind:string;key:string;sha256:string;byteSize:number}>();
    const add=(kind:string,key:string,sha256:string,byteSize:number)=>{const id=kind+':'+key,previous=artifacts.get(id);if(previous&&(previous.sha256!==sha256||previous.byteSize!==byteSize))throw Error('Published artifact identity changed');artifacts.set(id,{kind,key,sha256,byteSize});};
    function walk(value:unknown){if(Array.isArray(value)){for(const v of value)walk(v);return;}if(!value||typeof value!=='object')return;const parsed=DiscoveryArtifactSchema.safeParse(value);if(parsed.success){const a=parsed.data;add('ARTIFACT',a.key,a.sha256,a.byteSize);return;}for(const v of Object.values(value))walk(v);}
    await client.query(`DECLARE geographic_assets NO SCROLL CURSOR FOR
      ${imageryOnly?'':`SELECT manifest body FROM rockdev.geology_data_releases UNION ALL SELECT manifest FROM rockdev.land_data_releases UNION ALL SELECT manifest FROM rockdev.lneg_raster_releases UNION ALL `}SELECT product->'display' body FROM rockdev.discovery_map_publications p,LATERAL jsonb_array_elements(receipt->'products') product WHERE p.modality='VISUAL' AND receipt->>'status'='COMPLETED'
      UNION ALL SELECT o.receipt->'display' FROM rockdev.imagery_overview_publications o JOIN rockdev.discovery_map_publications p ON p.revision=o.parent_revision WHERE p.modality='VISUAL' AND p.receipt->>'status'='COMPLETED'`);
    for(;;){const rows=await client.query('FETCH 200 FROM geographic_assets');if(!rows.rowCount)break;for(const row of rows.rows)walk(row.body);if(artifacts.size>200000)throw Error('Published artifact inventory exceeds its bound');}
    await client.query('CLOSE geographic_assets');
    if(configuration){for(const row of (await client.query('SELECT manifest FROM rockdev.approach_network_releases')).rows){const manifest=ApproachNetworkManifestSchema.parse(row.manifest);for(const shard of manifest.shards)add('ARCHIVE',shard.path,shard.sha256,shard.byteSize);}
    for(const source of configuration.national.sources)if(source.rights.viewAllowed&&'archiveUrl' in source)add('ARCHIVE',basename(new URL(source.archiveUrl).pathname),source.archiveSha256,source.archiveByteSize);
    for(const coverage of configuration.national.coverage)for(const archive of coverage.hosted)add('ARCHIVE',basename(new URL(archive.archiveUrl).pathname),archive.archiveSha256,archive.archiveByteSize);
    for(const source of configuration.national.sources)if(source.role==='AUTHORITY_ROUTES'){const a=source.authorityRouteSnapshot.evidence;add('ARCHIVE',basename(new URL(a.url).pathname),a.sha256,a.byteSize);}
    if('navigationDatasets' in configuration.national)for(const dataset of configuration.national.navigationDatasets)add('NAVIGATION','navigation-'+dataset.bundle.sha256+'.nav',dataset.bundle.sha256,dataset.bundle.byteSize);
    for(const source of configuration.geography.maps)add('GLOBAL_ARCHIVE',source.file,source.sha256,source.byteSize);
    }
    packet.artifacts=[...artifacts.values()].sort((a,b)=>(a.kind+':'+a.key).localeCompare(b.kind+':'+b.key));
    await client.query('COMMIT');const text=canonicalJson(packet),sha256=createHash('sha256').update(text).digest('hex');await writeFile(join(output,'manifest.json'),text+'\n',{flag:'wx',mode:0o600});
    return {id:packet.id,sha256,tables:packet.tables.length,artifacts:packet.artifacts.length};
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
if(process.argv[1]&&import.meta.url===new URL('file:'+process.argv[1]).href){
  const path=process.env.ROCKDEV_DATABASE_URL_FILE;if(!path||!isAbsolute(path))throw Error('Rockdev export database capability is required');
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);let url:string;
  try{const stat=await handle.stat();if(!stat.isFile()||stat.size>4096||(stat.mode&0o077)!==0)throw Error('Invalid private database capability');url=(await handle.readFile('utf8')).trim();}finally{await handle.close();}
  const output=process.argv[2],configPath=process.argv[3];if(!output||!configPath)throw Error('Usage: export-geography-publication <output-directory> <configuration-file>');
  const pool=new pg.Pool({connectionString:url,max:1});try{console.info(JSON.stringify(await exportGeographyPublication(pool,output,configPath==='--imagery'?null:JSON.parse(await readFile(configPath,'utf8')),configPath==='--imagery')));}finally{await pool.end();}
}
