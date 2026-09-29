import {createHash,randomUUID} from 'node:crypto';
import {constants,createReadStream} from 'node:fs';
import {open,readFile,readdir,rename,unlink,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import pg from 'pg';
import {RockdevGeospatialDeploymentV4Schema,RockdevMapCatalogV4Schema,canonicalJson} from '@topomare/rockdev-contracts';
const digest=v=>createHash('sha256').update(canonicalJson(v)).digest('hex');
export function retireLocalMapRasters(input,now=new Date().toISOString()) {
  const before=RockdevGeospatialDeploymentV4Schema.parse(input),next=structuredClone(before);
  const retired=new Set(next.catalog.sources.filter(s=>s.sourceId.startsWith('arrabida-')||('archiveUrl' in s&&s.role==='IMAGERY_BASEMAP')).map(s=>s.sourceId));
  next.catalog.sources=next.catalog.sources.filter(s=>!retired.has(s.sourceId));
  next.catalog.coverage=next.catalog.coverage.filter(c=>!c.sourceId.startsWith('arrabida-')).map(c=>c.product==='ORTHOPHOTO'?{...c,hosted:[]}:c);
  const overview=next.catalog.coverage.find(c=>c.sourceId==='dgt-ortofotos-2018-overview');
  if(overview)Object.assign(overview,{sourceVersion:'2018-rgb-wms-v1',title:'Portugal mainland · DGT Ortofotos 2018',resolutionMetres:null,
    online:{kind:'WMS_RASTER',baseUrl:'https://cartografia.dgterritorio.gov.pt/ortos2018/service',version:'1.3.0',spatialReference:'EPSG:3857',
      layers:'Ortos2018-RGB',styles:'',format:'image/png',tileSize:256}});
  if(next.catalog.trailRoutingGraph?.contract==='topomare.rockdev.trail-routing-graph.v1')delete next.catalog.trailRoutingGraph;
  const urls=new Set(next.catalog.sources.flatMap(s=>'archiveUrl' in s?[s.archiveUrl]:[]));
  for(const c of next.catalog.coverage)for(const h of c.hosted)urls.add(h.archiveUrl);
  for(const s of next.catalog.trailRoutingGraph?.shards??[])urls.add(s.archiveUrl);
  const retiredFiles=next.artifacts.filter(a=>!urls.has(`${next.publicMapOrigin}/maps/${a.fileName}`));
  next.artifacts=next.artifacts.filter(a=>urls.has(`${next.publicMapOrigin}/maps/${a.fileName}`));
  const ids=new Set(next.artifacts.map(a=>a.artifactId));
  next.derivationReceipts=next.derivationReceipts.filter(d=>d.outputs.every(o=>ids.has(o.artifactId)));
  next.nationalDerivations=next.nationalDerivations.map(d=>({...d,outputs:d.outputs.filter(o=>ids.has(o.artifactId))})).filter(d=>d.outputs.length);
  next.previousCatalogVersion=before.catalog.catalogVersion;
  next.catalog.catalogVersion=`national-${digest({sources:next.catalog.sources,coverage:next.catalog.coverage}).slice(0,32)}`;
  next.catalog.generatedAt=now;
  if('generatedAt' in next)next.generatedAt=now;
  next.changedCatalogIds=next.catalog.sources.map(s=>s.sourceId);
  next.changedArtifactIds=next.artifacts.map(a=>a.artifactId);
  return {manifest:RockdevGeospatialDeploymentV4Schema.parse(next),retiredFiles};
}
/** Retire only human terrain maps; retain imagery, geology, vectors and routing. */
export function retireHumanTerrainMaps(input,now=new Date().toISOString()){
  const before=RockdevGeospatialDeploymentV4Schema.parse(input),next=structuredClone(before);
  const ids=new Set(next.catalog.sources.filter(s=>['LIDAR_DEM','LIDAR_SLOPE','LIDAR_CONTOURS'].includes(s.role)).map(s=>s.sourceId));
  next.catalog.sources=next.catalog.sources.filter(s=>!ids.has(s.sourceId));
  next.catalog.coverage=next.catalog.coverage.filter(c=>!ids.has(c.sourceId)&&!['DSM','DTM'].includes(c.product));
  const urls=new Set(next.catalog.sources.flatMap(s=>'archiveUrl' in s?[s.archiveUrl]:[]));
  for(const c of next.catalog.coverage)for(const h of c.hosted)urls.add(h.archiveUrl);
  for(const shard of next.catalog.trailRoutingGraph?.shards??[])urls.add(shard.archiveUrl);
  const retiredFiles=next.artifacts.filter(a=>!urls.has(`${next.publicMapOrigin}/maps/${a.fileName}`));
  next.artifacts=next.artifacts.filter(a=>!retiredFiles.some(old=>old.artifactId===a.artifactId));
  const retainedIds=new Set(next.artifacts.map(a=>a.artifactId));
  next.derivationReceipts=next.derivationReceipts.filter(d=>d.outputs.every(o=>retainedIds.has(o.artifactId)));
  next.nationalDerivations=next.nationalDerivations.map(d=>({...d,outputs:d.outputs.filter(o=>retainedIds.has(o.artifactId))})).filter(d=>d.outputs.length);
  next.previousCatalogVersion=before.catalog.catalogVersion;
  next.catalog.catalogVersion=`national-${digest({sources:next.catalog.sources,coverage:next.catalog.coverage}).slice(0,32)}`;
  next.catalog.generatedAt=now;if('generatedAt' in next)next.generatedAt=now;
  next.changedCatalogIds=next.catalog.sources.map(s=>s.sourceId);next.changedArtifactIds=next.artifacts.map(a=>a.artifactId);
  return {manifest:RockdevGeospatialDeploymentV4Schema.parse(next),retiredFiles};
}
async function boundedJson(path) {
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const s=await file.stat();if(!s.isFile()||s.size>8*1024**2)throw Error('Invalid map metadata');return JSON.parse(await file.readFile('utf8'));}finally{await file.close();}
}
async function hashFile(path) {const h=createHash('sha256');for await(const b of createReadStream(path,{flags:constants.O_RDONLY|constants.O_NOFOLLOW}))h.update(b);return h.digest('hex');}
async function writeAtomic(path,value) {const temporary=path+'.retirement-pending';
  const file=await open(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o644).catch(async e=>{
    if(e.code!=='EEXIST')throw e;
    if(digest(await boundedJson(temporary))!==digest(value))throw Error('Interrupted map metadata differs from reviewed retirement');
    await rename(temporary,path);return undefined;
  });if(!file)return;
  try{await file.writeFile(JSON.stringify(value)+'\n');await file.sync();}finally{await file.close();}await rename(temporary,path);}
async function clearRetiredCache(pool,root,catalogVersion) {
  const c=await pool.connect();let files=0,reclaimedBytes=0;
  try {await c.query("SELECT pg_advisory_lock(hashtextextended('rockdev:national-tile-cache',0))");
    for(;;){const rows=(await c.query('SELECT cache_key,byte_size FROM rockdev.national_tile_cache ORDER BY cache_key LIMIT 500')).rows;if(!rows.length)break;
      const id=randomUUID(),evidence={policy:'RETIRED_CATALOG_CACHE_V1',catalogVersion,files:rows};
      await c.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
        VALUES($1,'AUTHORIZED','RETIRED_MAP_CACHE',$2,$3,$4)`,[id,`national-cache/${id}`,evidence,digest(evidence)]);
      let removedFiles=0,bytes=0;
      for(const row of rows){if(!/^[a-f0-9]{64}$/u.test(row.cache_key))throw Error('Invalid cache filename');
        for(const name of [row.cache_key,`.${row.cache_key}.partial`]){const path=join(root,'national-cache',name),s=await lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e;return undefined;});
          if(!s)continue;if(!s.isFile()||s.isSymbolicLink())throw Error('Unsafe retired cache object');await unlink(path);removedFiles++;if(s.nlink===1)bytes+=s.blocks*512;}}
      const receipt={catalogVersion,removedFiles,reclaimedBytes:bytes};await c.query('BEGIN');
      try{await c.query('DELETE FROM rockdev.national_tile_cache WHERE cache_key=ANY($1::text[])',[rows.map(r=>r.cache_key)]);
        await c.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
          VALUES($1,'REMOVED','RETIRED_MAP_CACHE',$2,$3,$4)`,[id,`national-cache/${id}`,receipt,digest(receipt)]);await c.query('COMMIT');
      }catch(e){await c.query('ROLLBACK');throw e;}files+=removedFiles;reclaimedBytes+=bytes;
    }
    return {files,reclaimedBytes};
  }finally{await c.query("SELECT pg_advisory_unlock(hashtextextended('rockdev:national-tile-cache',0))");c.release();}
}
export async function applyMapRetirement(before,after,root,pool) {
  if(resolve(root)!==root||root==='/')throw Error('Scoped absolute map root required');
  const current=RockdevMapCatalogV4Schema.parse(await boundedJson(join(root,'catalog.json')));
  if(digest(current)!==digest(before.catalog)&&digest(current)!==digest(after.catalog))throw Error('Map catalogue changed during retirement');
  const building=await pool.query("SELECT 1 FROM rockdev.national_map_pack_work WHERE state IN ('QUEUED','BUILDING') LIMIT 1");
  if(building.rowCount)throw Error('Finish queued offline packs before retiring their source archives');
  for(const a of after.artifacts){const path=join(root,a.fileName),s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.size!==a.byteSize||await hashFile(path)!==a.sha256)throw Error('Retained national map artifact differs from its inventory');}
  const manifestName=`retention-${after.catalog.catalogVersion}-manifest.json`,manifestPath=join(root,manifestName);
  const previous=await lstat(manifestPath).catch(e=>{if(e.code!=='ENOENT')throw e;return undefined;});
  if(previous){if(digest(await boundedJson(manifestPath))!==digest(after))throw Error('Map retirement revision conflict');}else await writeAtomic(manifestPath,after);
  await writeAtomic(join(root,'catalog.json'),after.catalog);
  const retired=new Set(before.artifacts.filter(a=>!after.artifacts.some(b=>b.fileName===a.fileName)).map(a=>a.fileName));
  // Earlier Arrábida render revisions can be unreferenced by the current manifest.
  for(const name of await readdir(root))if(/^arrabida-[A-Za-z0-9._-]+\.(pmtiles|pbf)$/u.test(name))retired.add(name);
  const removed=[];
  const interrupted=(await pool.query(`SELECT a.* FROM rockdev.discovery_storage_retention_events a
    WHERE a.scope='RETIRED_MAP_ARCHIVE' AND a.action='AUTHORIZED' AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_storage_retention_events done
      WHERE done.operation_id=a.operation_id AND done.action='REMOVED')`)).rows;
  for(const a of interrupted){if(!/^[A-Za-z0-9][A-Za-z0-9._-]+\.(pmtiles|pbf)$/u.test(a.object_key)||after.artifacts.some(x=>x.fileName===a.object_key))throw Error('Unresolved retirement touches a current map');
    const exists=await lstat(join(root,a.object_key)).catch(e=>{if(e.code!=='ENOENT')throw e;return undefined;});if(exists)continue;
    const receipt={...a.evidence,recoveredMissing:true,reclaimedBytes:0};
    await pool.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
      VALUES($1,'REMOVED','RETIRED_MAP_ARCHIVE',$2,$3,$4) ON CONFLICT DO NOTHING`,[a.operation_id,a.object_key,receipt,digest(receipt)]);removed.push(receipt);
  }
  for(const name of retired){if(after.artifacts.some(a=>a.fileName===name))throw Error('Current map artifact must not be removed');
    const path=join(root,name),s=await lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e;return undefined;});if(!s)continue;
    if(!s.isFile()||s.isSymbolicLink())throw Error('Retired map archive must be a regular file');
    const sha256=await hashFile(path),record={fileName:name,sha256,byteSize:s.size,policy:'NATIONAL_BASEMAPS_V1',catalogVersion:after.catalog.catalogVersion};
    const known=before.artifacts.find(a=>a.fileName===name);if(known&&(known.sha256!==sha256||known.byteSize!==s.size))throw Error('Retired map archive differs from its receipt');
    const id=randomUUID();await pool.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
      VALUES($1,'AUTHORIZED','RETIRED_MAP_ARCHIVE',$2,$3,$4)`,[id,name,record,digest(record)]);
    const verify=await lstat(path);if(verify.ino!==s.ino||verify.dev!==s.dev||verify.size!==s.size||verify.mtimeMs!==s.mtimeMs)throw Error('Map archive changed during retirement');
    await unlink(path);const receipt={...record,reclaimedBytes:s.nlink===1?s.blocks*512:0};
    await pool.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
      VALUES($1,'REMOVED','RETIRED_MAP_ARCHIVE',$2,$3,$4)`,[id,name,receipt,digest(receipt)]);removed.push(receipt);
  }
  const cache=await clearRetiredCache(pool,root,before.catalog.catalogVersion);
  return {catalogVersion:after.catalog.catalogVersion,manifestName,removed,cache};
}
async function main(){const args=process.argv.slice(2),get=k=>args[args.indexOf(k)+1];
  if(!args.includes('--before')||!args.includes('--after'))throw Error('Use --before MANIFEST --after MANIFEST [--apply --map-root ROOT]');
  const before=RockdevGeospatialDeploymentV4Schema.parse(await boundedJson(get('--before')));
  if(!args.includes('--apply')){const result=args.includes('--human-terrain')?retireHumanTerrainMaps(before):retireLocalMapRasters(before);await writeAtomic(get('--after'),result.manifest);console.log(JSON.stringify({catalogVersion:result.manifest.catalog.catalogVersion,retiredFiles:result.retiredFiles.map(a=>a.fileName)}));return;}
  const after=RockdevGeospatialDeploymentV4Schema.parse(await boundedJson(get('--after')));
  const secret=await open(process.env.ROCKDEV_DATABASE_URL_FILE,constants.O_RDONLY|constants.O_NOFOLLOW);let url;
  try{const s=await secret.stat();if(!s.isFile()||s.size>4096||(s.mode&0o077))throw Error('Private operator database file required');url=(await secret.readFile('utf8')).trim();}finally{await secret.close();}
  const pool=new pg.Pool({connectionString:url,max:1});try{console.log(JSON.stringify(await applyMapRetirement(before,after,get('--map-root'),pool)));}finally{await pool.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
