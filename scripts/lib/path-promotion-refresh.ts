import {createReadStream} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {join,basename} from 'node:path';
import type pg from 'pg';
import * as C from '@topomare/rockdev-contracts';
import {boundedJson} from './dataset-refresh-providers.js';
import {fileBinding} from './dataset-refresh-pipeline.js';
/** Reconciliation is staged against the same immutable PBF as the map. Reads
 * expose matches only for the active, successfully published network release. */
export async function stagePathPromotions(pool:pg.Pool,highwaysDirectory:string,releaseId:string){
 const rows=(await pool.query<{segment_id:string;published_revision:string;revision:string;way_id:string;way_version:string;node_ids:string[];publication:{section:unknown}}>(`SELECT b.segment_id,b.published_revision::text,s.revision::text,b.way_id::text,b.way_version::text,b.node_ids::text[],b.publication
  FROM rockdev.path_osm_bindings b JOIN rockdev.path_network_sections s ON s.segment_id=b.segment_id
  WHERE b.origin='https://www.openstreetmap.org' ORDER BY b.segment_id LIMIT 10001`)).rows;
 if(rows.length>10000)throw Error('OSM promotion reconciliation exceeds its bounded batch');if(!rows.length)return {verified:0,pending:0};
 const wanted=new Set(rows.map(r=>Number(r.way_id))),found=new Map<number,C.PathSnapshotWay>();
 const receipt=await boundedJson(join(highwaysDirectory,'receipt.json'),2*1024**2) as {shards:{fileName:string;byteSize:number;sha256:string}[]};
 if(!Array.isArray(receipt.shards)||receipt.shards.length>4096)throw Error('Invalid bounded highway receipt');
 for(const shard of receipt.shards){if(basename(shard.fileName)!==shard.fileName||shard.byteSize>64*1024**2||(await stat(join(highwaysDirectory,shard.fileName))).size!==shard.byteSize)throw Error('Invalid bounded highway shard');
  if((await fileBinding(join(highwaysDirectory,shard.fileName),64*1024**2)).sha256!==shard.sha256)throw Error('Highway promotion input differs from its retained receipt');
  const stream=createReadStream(join(highwaysDirectory,shard.fileName)),lines=createInterface({input:stream,crlfDelay:Infinity});
  try{for await(const line of lines){if(line.length>16*1024**2)throw Error('Highway feature exceeds its bound');const value=JSON.parse(line),p=value.properties,id=Number(String(p['@id']).replace('way/',''));
   if(!wanted.has(id))continue;const version=Number(p['@version']);if(!Number.isSafeInteger(version)||version<1)continue;
   if(!p['@tags'])continue;const tags=C.PathTagsSchema.parse(p['@tags']);
   found.set(id,{id,version,nodeIds:p['@nodes'].map(Number),coordinates:value.geometry.coordinates,tags});
  }}finally{lines.close();stream.destroy();}
 }
 let verified=0,pending=0;
 for(const row of rows){const snapshot=found.get(Number(row.way_id)),published=C.PathNetworkSectionSchema.parse(row.publication.section);
  const match=C.verifyPathPromotion({published,publishedRevision:Number(row.published_revision),currentRevision:Number(row.revision),wayId:Number(row.way_id),version:Number(row.way_version),nodeIds:row.node_ids.map(Number),...(snapshot?{snapshot}:{})});
  await pool.query(`INSERT INTO rockdev.path_osm_snapshot_matches(release_id,segment_id,origin,published_revision,way_id,way_version,state,detail)
   VALUES($1,$2,'https://www.openstreetmap.org',$3,$4,$5,$6,$7::jsonb) ON CONFLICT DO NOTHING`,[releaseId,row.segment_id,row.published_revision,row.way_id,snapshot?.version??row.way_version,match.state,C.canonicalJson(match)]);
  if(match.state==='VERIFIED')verified++;else pending++;
 }return {verified,pending};
}
