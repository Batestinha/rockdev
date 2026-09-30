import {createHash,randomUUID} from 'node:crypto';
import {constants,createReadStream} from 'node:fs';
import {open,lstat,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import pg from 'pg';
import {canonicalJson,RockdevGeospatialDeploymentV4Schema,RockdevGeospatialDeploymentV5Schema,RockdevMapCatalogV4Schema} from '@topomare/rockdev-contracts';
const sha=value=>createHash('sha256').update(canonicalJson(value)).digest('hex');
async function json(path){const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const s=await file.stat();if(!s.isFile()||s.size<2||s.size>8*1024**2)throw Error('Bounded regular manifest required');return JSON.parse(await file.readFile('utf8'));}
  finally{await file.close();}}
async function digest(path){const hash=createHash('sha256');for await(const data of createReadStream(path,{flags:constants.O_RDONLY|constants.O_NOFOLLOW}))hash.update(data);return hash.digest('hex');}
export async function retireLiveRoutingGraphs(beforeInput,afterInput,root,pool,{apply=false}={}){
  const before=RockdevGeospatialDeploymentV4Schema.parse(beforeInput),after=RockdevGeospatialDeploymentV5Schema.parse(afterInput);
  if(resolve(root)!==root||root==='/')throw Error('Scoped absolute map root required');
  if(sha(before)!==after.previousManifestSha256||before.catalog.catalogVersion!==after.previousCatalogVersion)
    throw Error('Retirement does not bind the signed previous deployment');
  const graph=before.catalog.trailRoutingGraph;
  const ids=new Set(graph?.contract==='topomare.rockdev.trail-routing-graph.v2'?graph.shards.map(s=>s.shardId):graph?['arrabida-trail-routing']:[]);
  const exact=before.artifacts.filter(a=>ids.has(a.sourceId));
  if(!ids.size||sha(exact)!==sha(after.retiredArtifacts))throw Error('Retired graph inventory differs from previous evidence');
  const current=RockdevMapCatalogV4Schema.parse(await json(join(root,'catalog.json')));
  if(sha(current)!==sha(after.catalog))throw Error('Graph-free catalog is not live');
  const operations=[];
  for(const artifact of after.retiredArtifacts){
    const path=join(root,artifact.fileName),stat=await lstat(path).catch(error=>{if(error.code==='ENOENT')return undefined;throw error;});
    if(!stat){operations.push({fileName:artifact.fileName,alreadyAbsent:true});continue;}
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==artifact.byteSize||await digest(path)!==artifact.sha256)
      throw Error(`Retired graph differs from signed checksum: ${artifact.fileName}`);
    operations.push({fileName:artifact.fileName,sha256:artifact.sha256,byteSize:artifact.byteSize});
  }
  if(!apply)return {catalogVersion:current.catalogVersion,operations,applied:false};
  for(const artifact of after.retiredArtifacts){
    const detail={policy:'ROUTING_GRAPH_RETIREMENT_V1',catalogVersion:current.catalogVersion,
      previousManifestSha256:after.previousManifestSha256,fileName:artifact.fileName,sha256:artifact.sha256,byteSize:artifact.byteSize};
    const path=join(root,artifact.fileName),stat=await lstat(path).catch(error=>{if(error.code==='ENOENT')return undefined;throw error;});
    if(!stat){
      const pending=(await pool.query(`SELECT a.operation_id,a.evidence FROM rockdev.discovery_storage_retention_events a
        WHERE a.scope='RETIRED_MAP_ARCHIVE' AND a.action='AUTHORIZED' AND a.object_key=$1
          AND a.evidence->>'policy'='ROUTING_GRAPH_RETIREMENT_V1'
          AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_storage_retention_events b
            WHERE b.operation_id=a.operation_id AND b.action='REMOVED')`,[artifact.fileName])).rows;
      for(const row of pending){
        if(row.evidence.sha256!==artifact.sha256||row.evidence.byteSize!==artifact.byteSize)throw Error('Interrupted graph retirement evidence differs');
        const receipt={...row.evidence,recoveredMissing:true,reclaimedBytes:0};
        await pool.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
          VALUES($1,'REMOVED','RETIRED_MAP_ARCHIVE',$2,$3,$4)`,[row.operation_id,artifact.fileName,receipt,sha(receipt)]);
      }
      if(!pending.length){
        const prior=(await pool.query(`SELECT 1 FROM rockdev.discovery_storage_retention_events
          WHERE scope='RETIRED_MAP_ARCHIVE' AND action='REMOVED' AND object_key=$1
            AND evidence->>'sha256'=$2 LIMIT 1`,[artifact.fileName,artifact.sha256])).rowCount;
        if(!prior)throw Error('Retired graph is absent without a matching removal receipt');
      }
      continue;
    }
    const id=randomUUID();
    await pool.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
      VALUES($1,'AUTHORIZED','RETIRED_MAP_ARCHIVE',$2,$3,$4)`,[id,artifact.fileName,detail,sha(detail)]);
    const again=await lstat(path);
    if(again.ino!==stat.ino||again.dev!==stat.dev||again.size!==stat.size||again.mtimeMs!==stat.mtimeMs||
      await digest(path)!==artifact.sha256)throw Error('Graph changed after retirement authorization');
    await unlink(path);
    const receipt={...detail,reclaimedBytes:stat.blocks*512};
    await pool.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
      VALUES($1,'REMOVED','RETIRED_MAP_ARCHIVE',$2,$3,$4)`,[id,artifact.fileName,receipt,sha(receipt)]);
  }
  return {catalogVersion:current.catalogVersion,operations,applied:true};
}
async function main(){const args=process.argv.slice(2),get=key=>args[args.indexOf(key)+1];
  if(!['--before','--after','--map-root'].every(key=>args.includes(key)))throw Error('Use --before signed-v4.json --after retirement-v5.json --map-root ROOT [--apply]');
  const before=await json(get('--before')),after=await json(get('--after')),root=get('--map-root');
  if(!args.includes('--apply')){console.log(JSON.stringify(await retireLiveRoutingGraphs(before,after,root,null)));return;}
  const secret=await open(process.env.ROCKDEV_DATABASE_URL_FILE,constants.O_RDONLY|constants.O_NOFOLLOW);let url;
  try{const s=await secret.stat();if(!s.isFile()||s.size>4096||(s.mode&0o077))throw Error('Private operator database file required');url=(await secret.readFile('utf8')).trim();}finally{await secret.close();}
  const pool=new pg.Pool({connectionString:url,max:1});try{console.log(JSON.stringify(await retireLiveRoutingGraphs(before,after,root,pool,{apply:true})));}finally{await pool.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
