import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {z} from 'zod';
import {MAX_APPROACH_NETWORK_ARTIFACT_BYTES,MAX_APPROACH_NETWORK_SHARDS} from './approach-network-bounds.js';
import {ApproachCoordinateSchema,ApproachNetworkManifestSchema,ApproachNetworkShardSchema,approachEdgesFromWay,canonicalJson,
  type ApproachNetworkEdge,type ApproachNetworkManifest} from '@topomare/rockdev-contracts';
const Sha=z.string().regex(/^[a-f0-9]{64}$/u);
const Bounds=z.tuple([z.number(),z.number(),z.number(),z.number()]);
const Receipt=z.object({schemaVersion:z.literal(2),containsOriginalNodes:z.literal(true),inputSha256:Sha,
  sourceSnapshot:z.string().datetime({offset:true}),shards:z.array(z.object({
    fileName:z.string().regex(/^-?[0-9]+_-?[0-9]+\.geojsonseq$/u),bounds:Bounds,sha256:Sha,
    byteSize:z.number().int().positive().max(67_108_864),
  })).min(1).max(4096)});
const Feature=z.object({type:z.literal('Feature'),properties:z.object({
  '@id':z.string().regex(/^way\/[1-9][0-9]{0,19}$/u),'@nodes':z.array(z.string().regex(/^[1-9][0-9]{0,19}$/u)).min(2).max(100_000),
  // The highway exporter retains OSM revision and original tags as evidence.
  // They are not routing tags and must not be fed to the edge schema.
  '@version':z.number().int().positive().optional(),
  '@tags':z.record(z.string().max(500)).optional(),
}).catchall(z.string().max(500)),geometry:z.object({type:z.literal('LineString'),
  coordinates:z.array(ApproachCoordinateSchema).min(2).max(100_000)}).strict()}).strict();
const digest=(bytes:string)=>createHash('sha256').update(bytes).digest('hex');
async function checkedFile(path:string,size:number,sha:string){
  const info=await lstat(path);if(info.isSymbolicLink()||!info.isFile()||info.size!==size)throw Error('Highway input differs from its immutable receipt');
  const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);
  if(hash.digest('hex')!==sha)throw Error('Highway input checksum differs from the pinned export');
}
function intersects(edge:ApproachNetworkEdge,bounds:readonly number[]){
  const a=edge.coordinates[0]!,b=edge.coordinates.at(-1)!;
  return Math.min(a[0],b[0])<=bounds[2]!&&Math.max(a[0],b[0])>=bounds[0]!&&
    Math.min(a[1],b[1])<=bounds[3]!&&Math.max(a[1],b[1])>=bounds[1]!;
}

/** Produce a dedicated pedestrian authoring network from a pinned original-node
 * export. Rendered trails and all historical navigation graphs are independent. */
export async function buildApproachNetworkArtifacts(input:{sourceRoot:string;mapStoreRoot:string;expectedSourceSha256:string}){
  const receiptPath=join(input.sourceRoot,'receipt.json'),info=await lstat(receiptPath);
  if(!info.isFile()||info.isSymbolicLink()||info.size>8_388_608)throw Error('Highway export receipt exceeds its bound');
  const receipt=Receipt.parse(JSON.parse(await readFile(receiptPath,'utf8')));
  if(receipt.inputSha256!==Sha.parse(input.expectedSourceSha256))throw Error('Highway export differs from the reviewed source digest');
  if(new Set(receipt.shards.map(s=>s.fileName)).size!==receipt.shards.length)throw Error('Duplicate highway export shards');
  const releaseId=`osm-pedestrian-${receipt.inputSha256.slice(0,24)}-v1`;
  const directory=join(input.mapStoreRoot,'approach-network',releaseId);
  await mkdir(join(input.mapStoreRoot,'approach-network'),{recursive:true,mode:0o750});
  await mkdir(directory,{mode:0o750}); // An existing release is never overwritten.
  const descriptors:ApproachNetworkManifest['shards']=[];let totalBytes=0;
  async function publish(shardId:string,bounds:[number,number,number,number],edges:ApproachNetworkEdge[],depth=0):Promise<void>{
    if(!edges.length)return;
    edges.sort((a,b)=>a.edgeId.localeCompare(b.edgeId));
    const raw={schemaVersion:1,contract:'topomare.rockdev.approach-network-shard.v1',releaseId,shardId,bounds,edges};
    const serialized=canonicalJson(raw),byteSize=Buffer.byteLength(serialized);
    if(byteSize>16_777_216||edges.length>100_000){
      if(depth>=8)throw Error('Dense authoring network exceeds the geographic shard bound');
      const x=(bounds[0]+bounds[2])/2,y=(bounds[1]+bounds[3])/2;
      for(const [index,box] of [[bounds[0],bounds[1],x,y],[x,bounds[1],bounds[2],y],
        [bounds[0],y,x,bounds[3]],[x,y,bounds[2],bounds[3]]].entries()){
        const child=box as [number,number,number,number];
        await publish(`${shardId}-${index}`,child,edges.filter(e=>intersects(e,child)),depth+1);
      }
      return;
    }
    ApproachNetworkShardSchema.parse(raw);
    const sha256=digest(serialized),fileName=`${shardId}-${sha256}.json`;
    totalBytes+=byteSize;if(descriptors.length>=MAX_APPROACH_NETWORK_SHARDS||totalBytes>MAX_APPROACH_NETWORK_ARTIFACT_BYTES)throw Error('Authoring network exceeds the national artifact bounds');
    await writeFile(join(directory,fileName),serialized,{flag:'wx',mode:0o440});
    descriptors.push({shardId,bounds,sha256,byteSize,path:`approach-network/${releaseId}/${fileName}`});
  }
  for(const source of receipt.shards){
    const path=join(input.sourceRoot,source.fileName);await checkedFile(path,source.byteSize,source.sha256);
    const edges=new Map<string,ApproachNetworkEdge>();
    for await(const line of createInterface({input:createReadStream(path),crlfDelay:Infinity})){
      if(Buffer.byteLength(line)>16_777_216)throw Error('Highway feature exceeds its bounded export');
      if(!line.trim())continue;
      const feature=Feature.parse(JSON.parse(line)),{'@id':wayId,'@nodes':nodeIds,'@version':_version,'@tags':_tags,...tags}=feature.properties;
      for(const edge of approachEdgesFromWay({wayId:wayId.slice(4),nodeIds,coordinates:feature.geometry.coordinates,tags})){
        const previous=edges.get(edge.edgeId);
        if(previous&&canonicalJson(previous)!==canonicalJson(edge))throw Error('One original OSM edge has conflicting source evidence');
        edges.set(edge.edgeId,edge);
        if(edges.size>1_000_000)throw Error('Highway input exceeds the per-source processing bound');
      }
    }
    // Split each source cell into geographic shards; whole original edges are
    // repeated at seams with the same IDs and never joined at visual crossings.
    const step=.0625,[west,south,east,north]=source.bounds,all=[...edges.values()];
    if(west>=east||south>=north||east-west>.250001||north-south>.250001)throw Error('Unexpected highway export cell bounds');
    for(let x=0;x<4;x++)for(let y=0;y<4;y++){
      const bounds:[number,number,number,number]=[west+x*step,south+y*step,Math.min(east,west+(x+1)*step),Math.min(north,south+(y+1)*step)];
      await publish(`cell-${source.fileName.replace('.geojsonseq','')}-${x}-${y}`,bounds,all.filter(e=>intersects(e,bounds)));
    }
  }
  const manifest=ApproachNetworkManifestSchema.parse({schemaVersion:1,contract:'topomare.rockdev.approach-network.v1',releaseId,
    createdAt:receipt.sourceSnapshot,source:{kind:'OSM_HIGHWAY',snapshot:receipt.sourceSnapshot,sha256:receipt.inputSha256,
      license:'ODbL-1.0',attribution:'© OpenStreetMap contributors'},shards:descriptors.sort((a,b)=>a.shardId.localeCompare(b.shardId))});
  const manifestSha256=digest(canonicalJson(manifest));
  await writeFile(join(directory,'manifest.json'),canonicalJson(manifest),{flag:'wx',mode:0o440});
  const buildReceipt={schemaVersion:1,algorithm:'ORIGINAL_OSM_NODE_PEDESTRIAN_V1',releaseId,manifestSha256,
    sourceSha256:receipt.inputSha256,sourceExportReceiptSha256:digest(await readFile(receiptPath,'utf8')),
    shardCount:descriptors.length,totalByteSize:totalBytes};
  await writeFile(join(directory,'build-receipt.json'),`${JSON.stringify(buildReceipt,null,2)}\n`,{flag:'wx',mode:0o440});
  return {manifest,receipt:buildReceipt};
}
