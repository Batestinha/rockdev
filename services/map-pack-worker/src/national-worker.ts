import {GeographyClient} from '@topomare/geography-client';
import {GeographyAssetPending,retainedGeographyAsset} from './geography-assets.js';
import {GEOLOGY_VECTOR_TILE_SQL,geologicalUnitColor} from '@topomare/rockdev-map-delivery';
import sharp from "sharp";
import { constants } from "node:fs";
import { copyFile, link, lstat, open, readFile, readdir, rename, statfs, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { PoolClient } from "pg";
import { canonicalJson,mapCatalogV4,assertPackImageryProvenance,ResolvedImagerySourceSchema,OfflineGeologyPacketSchema, NationalMapPackPlanSchema, RockdevNationalMapCatalogSchema, nationalPackTiles,boundsIntersect,polygonBounds, type NationalMapPackPlan,type ResolvedImagerySource } from "@topomare/rockdev-contracts";
import {readPinnedApproachShard, PublishedRasterReader,publishedMapRowsSql,publishedImageryCandidates,publishedTileBounds,retainedMapArtifactPath,compositeLnegPixels,clipTileToExtent,type PublishedMapRow,loadGeographicRegion, MAX_GEOGRAPHIC_PACK_BYTES, mapDigest, NationalTileError, NationalTileService, planNationalMapPack } from "@topomare/rockdev-map-delivery";
import type { MapPackWorkerConfig } from "./config.js";
import { buildPortableV5, digestNationalPackFile, prepareVerifiedMapPackDelivery, verifyPortableV5 } from "./portable-v5.js";

const GIB=1024**3;
export const NATIONAL_PACK_FILE=/^(rockdev-portugal-[a-f0-9]{64}\.rockdev-map-pack|v(?:[5-9]|10|11|12|13)-[a-f0-9-]{36}-(?:\d{1,3}|plan|tiles|bundle|asset-[a-f0-9]{64}(?:-download)?)\.part(?:-journal)?)$/u;
async function exists(path:string):Promise<boolean> {
  try{const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink())throw new Error("Map staging must be a regular file");return true;}
  catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return false;throw e;}
}
// Free space each data root must keep after a write (default 20%), set per worker from its config.
const diskReserves=new Map<string,number>();
async function admit(root:string,required:number):Promise<number> {
  const entries=await readdir(root);if(entries.length>100_000)throw new Error("Map store has too many files");
  let total=0;
  for(const name of entries) {
    const s=await lstat(join(root,name));if(!s.isFile()||s.isSymbolicLink())throw new Error("Map store contains an unexpected filesystem object");total+=s.size;
  }
  const disk=await statfs(root);
  if(total+required>100*GIB||disk.bavail*disk.bsize-required<disk.blocks*disk.bsize*(diskReserves.get(root)??.2))throw new Error("Map store capacity or bulk reserve reached");
  return 100*GIB-total;
}
async function run(command:string,args:string[],root:string,output?:string):Promise<void> {
  await new Promise<void>((resolve,reject)=>{
    const child=spawn(command,args,{shell:false,stdio:["ignore","ignore","pipe"],env:{...process.env,TMPDIR:root}});
    // Tool diagnostics never include credentials or unbounded upstream payloads.
    child.stderr.resume();let stopped=false;
    const stop=()=>{stopped=true;child.kill("SIGKILL");};
    const timeout=setTimeout(stop,20*60_000);
    const monitor=setInterval(()=>{void (async()=>{
      await admit(root,16*1024**2);
      if(output&&await exists(output)&&(await lstat(output)).size>8*GIB)throw new Error("Map artifact too large");
    })().catch(stop);},1000);
    const clear=()=>{clearTimeout(timeout);clearInterval(monitor);};
    child.once("error",e=>{clear();reject(e);});
    child.once("exit",code=>{clear();if(code===0&&!stopped)resolve();else reject(new Error("Map artifact command failed or exceeded its bound"));});
  });
}

/** Called under the existing map-store advisory lock. One bounded step allows
 * the host heavy-job dispatcher to admit another workload between invocations. */
export class NationalMapPackWorker {
  private version:5|6|7|8|9|10|11|12|13=11;
  private readonly geography:GeographyClient|undefined;
  constructor(private readonly config:MapPackWorkerConfig) {if(config.diskReserveFraction!==undefined)diskReserves.set(config.dataRoot,config.diskReserveFraction);this.geography=config.geography?new GeographyClient(config.geography.origin,config.geography.token):undefined;}
  private path(id:string,part:string|number):string{return join(this.config.dataRoot,`v${this.version}-${id}-${part}.part`);}
  private async event(client:PoolClient,id:string,event:string,detail:unknown={}):Promise<void> {
    await client.query("INSERT INTO rockdev.national_map_pack_events(pack_id,event,detail) VALUES($1,$2,$3::jsonb)"+
      (event==="DELIVERY_READY"?" ON CONFLICT (pack_id) WHERE event='DELIVERY_READY' DO NOTHING":""),[id,event,JSON.stringify(detail)]);
  }
  private async remove(client:PoolClient,id:string,path:string):Promise<void> {
    if(!NATIONAL_PACK_FILE.test(basename(path))||dirname(path)!==this.config.dataRoot)throw new Error("Map cleanup path is not scoped");
    if(!await exists(path)) {
      const retained=await client.query<{event:string;detail:Record<string,unknown>}>(`SELECT event,detail FROM rockdev.national_map_pack_events
        WHERE pack_id=$1 AND event IN ('FILE_REMOVAL_AUTHORIZED','FILE_REMOVED') AND detail->>'fileName'=$2 ORDER BY id DESC LIMIT 1`,[id,basename(path)]);
      if(retained.rows[0]?.event==='FILE_REMOVAL_AUTHORIZED')await this.event(client,id,"FILE_REMOVED",{...retained.rows[0].detail,recoveredMissing:true});
      return;
    }
    const evidence={fileName:basename(path),...((await lstat(path)).size===0?{sha256:createHash("sha256").digest("hex"),byteSize:0}:await digestNationalPackFile(path,17*GIB))};
    await this.event(client,id,"FILE_REMOVAL_AUTHORIZED",evidence);
    await unlink(path);await this.event(client,id,"FILE_REMOVED",evidence);
  }
  private async cleanup(client:PoolClient,id:string):Promise<void> {
    for(const name of await readdir(this.config.dataRoot))if([5,6,7,8,9,10,11,12,13].some(v=>name.startsWith(`v${v}-${id}-`)))await this.remove(client,id,join(this.config.dataRoot,name));
  }
  private async replanV7(client:PoolClient):Promise<boolean> {
    const candidate=(await client.query<{id:string;actor_user_id:string;plan:unknown;plan_sha256:string}>(`
      SELECT r.id,r.actor_user_id,r.plan,r.plan_sha256 FROM rockdev.national_map_pack_requests r
      JOIN rockdev.national_map_pack_work w ON w.pack_id=r.id
      LEFT JOIN rockdev.national_map_pack_replans x ON x.old_pack_id=r.id
      LEFT JOIN rockdev.national_map_pack_publications p ON p.pack_id=r.id
      WHERE r.plan->>'schemaVersion'='7' AND w.state IN ('QUEUED','BUILDING')
        AND x.old_pack_id IS NULL AND p.pack_id IS NULL
      ORDER BY r.requested_at,r.id LIMIT 1`)).rows[0];
    if(!candidate)return false;
    const catalog=mapCatalogV4(RockdevNationalMapCatalogSchema.parse(JSON.parse(await readFile(join(this.config.archiveRoot,'catalog.json'),'utf8'))));
    // The old work stays frozen until the published graph-free catalog exists.
    if(catalog.trailRoutingGraph)return false;
    const old=NationalMapPackPlanSchema.parse(candidate.plan);
    if(old.schemaVersion!==7||mapDigest(old)!==candidate.plan_sha256)throw Error('Prior map plan integrity differs');
    const id=randomUUID(),requestId=randomUUID();
    const {includeRouting:retired,...selection}=old.request;
    void retired;
    const request={...selection,schemaVersion:8 as const,requestId,catalogVersion:catalog.catalogVersion};
    const next=planNationalMapPack(catalog,request,id,old.createdAt,old.geographicSearch,old.mapLayers,old.scanCoverage,old.geology);
    await client.query('BEGIN');
    try{
      await client.query(`INSERT INTO rockdev.national_map_pack_requests(id,request_id,actor_user_id,request_sha256,plan,plan_sha256)
        VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[id,requestId,candidate.actor_user_id,mapDigest(request),JSON.stringify(next),mapDigest(next)]);
      await client.query('INSERT INTO rockdev.national_map_pack_work(pack_id) VALUES($1)',[id]);
      await client.query(`INSERT INTO rockdev.national_map_pack_replans(old_pack_id,new_pack_id,old_plan_sha256,new_plan_sha256)
        VALUES($1,$2,$3,$4)`,[candidate.id,id,candidate.plan_sha256,mapDigest(next)]);
      await client.query("UPDATE rockdev.national_map_pack_work SET state='FAILED',failure_code='replanned_v8' WHERE pack_id=$1",[candidate.id]);
      await this.event(client,candidate.id,'REPLANNED',{newPackId:id,newPlanSha256:mapDigest(next),retainedOldPlanSha256:candidate.plan_sha256});
      await this.event(client,id,'QUEUED',{replannedFromPackId:candidate.id});
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}
    return true;
  }
  private async reuseVerifiedV7File(client:PoolClient,plan:NationalMapPackPlan,index:number,output:string):Promise<boolean> {
    const source=(await client.query<{old_pack_id:string;plan:unknown}>(`
      SELECT x.old_pack_id,r.plan FROM rockdev.national_map_pack_replans x
      JOIN rockdev.national_map_pack_requests r ON r.id=x.old_pack_id WHERE x.new_pack_id=$1`,[plan.packId])).rows[0];
    if(!source)return false;
    const old=NationalMapPackPlanSchema.parse(source.plan),binding=plan.files[index]!;
    const oldIndex=old.files.findIndex(file=>file.kind!=='ROUTING'&&canonicalJson(file)===canonicalJson(binding));
    if(oldIndex<0)return false;
    const receipt=(await client.query<{sha256:string;byte_size:string}>(`
      SELECT sha256,byte_size FROM rockdev.national_map_pack_file_receipts WHERE pack_id=$1 AND ordinal=$2`,[source.old_pack_id,oldIndex])).rows[0];
    if(!receipt)return false;
    const retained=join(this.config.dataRoot,`v7-${source.old_pack_id}-${oldIndex}.part`);
    if(!await exists(retained))return false;
    const actual=await digestNationalPackFile(retained);
    if(actual.sha256!==receipt.sha256||actual.byteSize!==Number(receipt.byte_size))throw Error('Verified v7 map file changed before v8 reuse');
    await link(retained,output);
    return true;
  }
  async step(client:PoolClient):Promise<boolean> {
    if(await this.replanV7(client))return true;
    const expiry=await client.query<{pack_id:string;file_name:string;state:string}>(`SELECT p.pack_id,p.file_name,w.state FROM rockdev.national_map_pack_publications p
      JOIN rockdev.national_map_pack_work w ON w.pack_id=p.pack_id WHERE w.state IN ('READY','FAILED','EXPIRED') AND p.expires_at<=clock_timestamp()
      AND NOT EXISTS(SELECT 1 FROM rockdev.national_map_pack_events e WHERE e.pack_id=p.pack_id AND e.event='EXPIRED')
      ORDER BY p.expires_at LIMIT 1`);
    if(expiry.rows[0]) {
      const p=expiry.rows[0];await this.remove(client,p.pack_id,join(this.config.dataRoot,p.file_name));
      await this.cleanup(client,p.pack_id);
      if(p.state==='READY')await client.query("UPDATE rockdev.national_map_pack_work SET state='EXPIRED' WHERE pack_id=$1",[p.pack_id]);
      await this.event(client,p.pack_id,"EXPIRED");return true;
    }
    const delivery=await client.query<{pack_id:string;file_name:string;sha256:string;byte_size:string}>(`
      SELECT p.pack_id,p.file_name,p.sha256,p.byte_size FROM rockdev.national_map_pack_publications p
      JOIN rockdev.national_map_pack_work w ON w.pack_id=p.pack_id
      JOIN rockdev.national_map_pack_requests r ON r.id=p.pack_id
      WHERE w.state='READY' AND p.expires_at>clock_timestamp()
        AND r.plan->>'schemaVersion' IN ('5','6','7','8','9','10','11','12','13')
        AND NOT EXISTS(SELECT 1 FROM rockdev.national_map_pack_events e
          WHERE e.pack_id=p.pack_id AND e.event='DELIVERY_READY')
      ORDER BY p.recorded_at,p.pack_id LIMIT 1`);
    if(delivery.rows[0]){
      const p=delivery.rows[0];
      await prepareVerifiedMapPackDelivery(join(this.config.dataRoot,p.file_name),{sha256:p.sha256,byteSize:Number(p.byte_size)});
      await this.event(client,p.pack_id,"DELIVERY_READY",{sha256:p.sha256,byteSize:Number(p.byte_size),mode:"0640"});
      return true;
    }
    const query=await client.query<{id:string;plan:unknown;plan_sha256:string;attempt:number;completed_files:number}>(`SELECT r.id,r.plan,r.plan_sha256,w.attempt,w.completed_files
      FROM rockdev.national_map_pack_requests r JOIN rockdev.national_map_pack_work w ON w.pack_id=r.id
      WHERE (r.plan->>'schemaVersion' IN ('8','9','10','11','12','13') OR EXISTS(
        SELECT 1 FROM rockdev.national_map_pack_publications p WHERE p.pack_id=r.id))
        AND w.state IN ('QUEUED','BUILDING') AND w.retry_after<=clock_timestamp() ORDER BY w.updated_at,r.id LIMIT 1`);
    const row=query.rows[0];if(!row)return false;
    let plan:NationalMapPackPlan;
    try {
      plan=NationalMapPackPlanSchema.parse(row.plan);this.version=plan.schemaVersion;
      if(mapDigest(plan)!==row.plan_sha256||plan.packId!==row.id||mapDigest(planNationalMapPack(plan.catalog,plan.request,plan.packId,plan.createdAt,plan.geographicSearch,plan.mapLayers,plan.scanCoverage,plan.geology,plan.approachNetworks,plan.imagery))!==row.plan_sha256)
        throw new Error("Map work differs from its immutable plan");
      await client.query("UPDATE rockdev.national_map_pack_work SET state='BUILDING',failure_code=NULL WHERE pack_id=$1",[row.id]);
      await this.event(client,row.id,"BUILDING",{completedFiles:row.completed_files});
      const publication=await client.query<{sha256:string;file_name:string;byte_size:string}>("SELECT sha256,file_name,byte_size FROM rockdev.national_map_pack_publications WHERE pack_id=$1",[row.id]);
      if(publication.rows[0]) {
        const p=publication.rows[0],final=join(this.config.dataRoot,p.file_name),staged=this.path(row.id,"bundle");
        await prepareVerifiedMapPackDelivery(await exists(final)?final:staged,{sha256:p.sha256,byteSize:Number(p.byte_size)});
        if(!await exists(final))await rename(staged,final);
        await this.cleanup(client,row.id);
        const predecessor=(await client.query<{old_pack_id:string}>(
          'SELECT old_pack_id FROM rockdev.national_map_pack_replans WHERE new_pack_id=$1',[row.id])).rows[0];
        if(predecessor)await this.cleanup(client,predecessor.old_pack_id);
        await this.event(client,row.id,"DELIVERY_READY",{sha256:p.sha256,byteSize:Number(p.byte_size),mode:"0640"});
        await client.query("UPDATE rockdev.national_map_pack_work SET state='READY' WHERE pack_id=$1",[row.id]);
        await this.event(client,row.id,"READY");return true;
      }
      const receipts=await client.query<{ordinal:number;sha256:string;byte_size:string}>("SELECT ordinal,sha256,byte_size FROM rockdev.national_map_pack_file_receipts WHERE pack_id=$1 ORDER BY ordinal",[row.id]);
      const completed=new Map(receipts.rows.map(r=>[r.ordinal,r]));
      if(row.completed_files!==completed.size)await client.query("UPDATE rockdev.national_map_pack_work SET completed_files=$2 WHERE pack_id=$1",[row.id,completed.size]);
      const index=plan.files.findIndex((_,i)=>!completed.has(i));
      if(index>=0) {
        const output=this.path(row.id,index);
        if(await exists(output))await this.remove(client,row.id,output);
        if(!await this.reuseVerifiedV7File(client,plan,index,output) && !await this.buildFile(client,plan,index,output))return true;
        const digest=await digestNationalPackFile(output);
        await client.query("INSERT INTO rockdev.national_map_pack_file_receipts(pack_id,ordinal,sha256,byte_size) VALUES($1,$2,$3,$4)",[row.id,index,digest.sha256,digest.byteSize]);
        await client.query("UPDATE rockdev.national_map_pack_work SET completed_files=completed_files+1 WHERE pack_id=$1",[row.id]);
        await this.event(client,row.id,"FILE_READY",{ordinal:index,...digest});return true;
      }
      const paths=plan.files.map((_,i)=>this.path(row.id,i));
      for(const [i,path] of paths.entries()) {
        const actual=await digestNationalPackFile(path),record=completed.get(i)!;
        if(actual.sha256!==record.sha256||actual.byteSize!==Number(record.byte_size))throw new Error("Retained map artifact digest changed");
      }
      const output=this.path(row.id,"bundle");if(await exists(output))await this.remove(client,row.id,output);
      const reserve=await admit(this.config.dataRoot,16*1024**2);
      await buildPortableV5(plan,paths,output,reserve);const verified=await verifyPortableV5(output);
      await prepareVerifiedMapPackDelivery(output,verified);
      const fileName=`rockdev-portugal-${verified.sha256}.rockdev-map-pack`;
      await client.query(`INSERT INTO rockdev.national_map_pack_publications(pack_id,manifest,manifest_sha256,sha256,byte_size,file_name)
        VALUES($1,$2::jsonb,$3,$4,$5,$6)`,[row.id,JSON.stringify(verified.manifest),verified.manifest.manifestSha256,verified.sha256,verified.byteSize,fileName]);
      // Publication intent commits before rename. The next step recovers either path.
      await rename(output,join(this.config.dataRoot,fileName));return true;
    } catch(error) {
      if(error instanceof GeographyAssetPending)return true;
      const failureCode=error instanceof NationalTileError?error.code:"map_build_failed";
      console.warn(JSON.stringify({event:"national-map-pack-step-failed",packId:row.id,failureCode,
        ...(process.env.NODE_ENV==="production"?{}:{message:error instanceof Error?error.message:"Unknown build failure"})}));
      const terminal=row.attempt>=4;
      if(terminal)await this.cleanup(client,row.id);
      await client.query(`UPDATE rockdev.national_map_pack_work SET state=$2,attempt=attempt+1,failure_code=$3,
        retry_after=clock_timestamp()+interval '1 minute'*least(60,power(2,attempt)) WHERE pack_id=$1`,[row.id,terminal?"FAILED":"QUEUED",failureCode]);
      await this.event(client,row.id,terminal?"FAILED":"RETRY",{failureCode});
      return true;
    }
  }
  private async buildFile(client:PoolClient,plan:NationalMapPackPlan,index:number,output:string):Promise<boolean> {
    const file=plan.files[index]!,b=plan.request.bounds,root=this.config.dataRoot,mapRoot=this.config.archiveRoot;
    const geographyAsset=(asset:{sha256:string;byteSize:number})=>retainedGeographyAsset(this.geography!,asset,part=>this.path(plan.packId,part),bytes=>admit(root,bytes));
    const frozenAsset=()=>{if(file.sourceByteSize===null)throw Error('Frozen source has no byte binding');return geographyAsset({sha256:file.sourceSha256,byteSize:file.sourceByteSize});};
    if(file.kind==='IMAGERY_PROVENANCE'){
      const tilesPath=this.path(plan.packId,'tiles');
      if(!await exists(tilesPath)||(await lstat(tilesPath)).size>8*GIB)throw Error('Resolved imagery staging is unavailable');
      const db=new DatabaseSync(tilesPath,{readOnly:true}),tiles:unknown[]=[];let size=0;
      try{
        const count=(db.prepare('SELECT count(*) n FROM tiles').get() as {n:number}).n;
        if(count>20_000)throw Error('Imagery provenance exceeds its tile bound');
        for(const raw of db.prepare(`SELECT t.z,t.x,t.y,t.sha256,t.data,p.sources FROM tiles t JOIN imagery_provenance p USING(z,x,y)
          WHERE length(p.sources)<=8192 AND length(t.data) BETWEEN 1 AND 8388608 ORDER BY t.z,t.x,t.y LIMIT 20001`).iterate()){
          const row=raw as {z:number;x:number;y:number;sha256:string;data:Uint8Array;sources:string};
          if(createHash('sha256').update(row.data).digest('hex')!==row.sha256)throw Error('Resolved imagery staging digest changed');
          const tile={coordinate:[row.z,row.x,row.y],sha256:row.sha256,sources:JSON.parse(row.sources)};
          size+=Buffer.byteLength(canonicalJson(tile));if(size>8*1024**2-2048)throw Error('Imagery provenance exceeds its byte bound');tiles.push(tile);
        }
        if(tiles.length!==count)throw Error('Resolved imagery staging has incomplete provenance');
      }finally{db.close();}
      const proof=assertPackImageryProvenance({schemaVersion:1,contract:'topomare.rockdev.pack-imagery-provenance.v1',
        policy:plan.imagery?.policy,localPublicationRevision:plan.imagery?.localPublicationRevision,sourceBindingSha256:file.sourceSha256,tiles},plan);
      const bytes=Buffer.from(canonicalJson(proof));await admit(root,bytes.length);await writeFile(output,bytes,{flag:'wx',mode:0o600});
      // Keep the exact staging until the proof's immutable FILE_READY receipt
      // commits. The next raster or final pack cleanup releases it safely.
      return true;
    }
    if(file.kind==='APPROACH_NETWORK_MANIFEST'||file.kind==='APPROACH_NETWORK_SHARD'){
      const network=plan.approachNetworks?.find(n=>n.binding.releaseId===file.sourceVersion);
      if(!network||mapDigest(network.manifest)!==network.binding.manifestSha256)throw Error('Frozen authoring network manifest changed');
      let bytes:Buffer;
      if(file.kind==='APPROACH_NETWORK_MANIFEST')bytes=Buffer.from(canonicalJson(network.manifest));
      else{
        const descriptor=network.manifest.shards.find(s=>s.sha256===file.sourceSha256&&network.shardIds.includes(s.shardId));
        if(!descriptor)throw Error('Authoring shard is not in the selected geographic coverage');
        bytes=this.geography?(await this.geography.binary('network.shard',[network.manifest.releaseId,descriptor.shardId])).bytes:
          (await readPinnedApproachShard(mapRoot,network.manifest,descriptor.shardId)).bytes;
      }
      if(bytes.length!==file.sourceByteSize||createHash('sha256').update(bytes).digest('hex')!==file.sourceSha256)
        throw Error('Authoring network file changed from its exact source');
      await admit(root,bytes.length);await writeFile(output,bytes,{flag:'wx',mode:0o600});return true;
    }
    if(file.kind==='GEOLOGY_CONTEXT'){
      const row=(await client.query('SELECT packet,sha256 FROM rockdev.national_map_pack_geology WHERE pack_id=$1',[plan.packId])).rows[0];
      if(!row||row.sha256!==plan.geology?.contextSha256)throw Error('Frozen geology context is missing');
      const packet=OfflineGeologyPacketSchema.parse(row.packet),bytes=Buffer.from(canonicalJson(packet));
      if(mapDigest(packet)!==file.sourceSha256||bytes.length!==file.sourceByteSize)throw Error('Frozen geology context changed');
      await admit(root,bytes.length);await writeFile(output,bytes,{flag:'wx',mode:0o600});return true;
    }
    if(file.kind==='GEOLOGY_ASSET'){
      const artifact=plan.geology?.assets.find(a=>a.sha256===file.sourceSha256);
      if(!artifact||!this.geography&&!this.config.discoveryRoot)throw Error('Frozen carta document is unavailable');
      const path=this.geography?await geographyAsset(artifact):await retainedMapArtifactPath(this.config.discoveryRoot!,artifact),digest=await digestNationalPackFile(path);
      if(digest.sha256!==artifact.sha256||digest.byteSize!==artifact.byteSize)throw Error('Carta document differs from its immutable release');
      await admit(root,digest.byteSize);await copyFile(path,output,constants.COPYFILE_EXCL);return true;
    }
    if (file.kind === "GEOGRAPHIC_SEARCH") {
      const region = this.geography?await this.geography.rpc<Awaited<ReturnType<typeof loadGeographicRegion>>>('packs.search',[plan.request.bounds,plan.geographicSearch]):await loadGeographicRegion(client, b, plan.geographicSearch);
      const bytes = Buffer.from(canonicalJson(region));
      if (bytes.length > MAX_GEOGRAPHIC_PACK_BYTES) throw new Error("Offline place search exceeds its byte bound");
      await admit(root, bytes.length);
      const handle = await open(output, constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW, 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      return true;
    }
    if(file.kind==="ORTHOPHOTO_MOSAIC"||file.kind==="DERIVED_RASTER"||file.kind==="DERIVED_VALUES"||file.kind==="GEOLOGY_USAGE") {
      const planPath=this.path(plan.packId,"plan"),tilesPath=this.path(plan.packId,"tiles");
      if(await exists(planPath)) {
        if((await lstat(planPath)).size>8*1024**2||await readFile(planPath,"utf8")!==canonicalJson(plan))throw new Error("Staged plan differs from request");
      } else {await admit(root,8*1024**2);await writeFile(planPath,canonicalJson(plan),{flag:"wx",mode:0o600});}
      if(await exists(tilesPath)&&(await lstat(tilesPath)).size>8*GIB)throw new Error("Tile staging exceeds its bound");
      const tiles=nationalPackTiles(b,file.minimumZoom!,file.maximumZoom!),keys=new Set(tiles.map(t=>t.join("/")));
      if(file.kind!=='ORTHOPHOTO_MOSAIC'&&plan.schemaVersion>=11&&await exists(tilesPath)){
        const provenanceIndex=plan.files.findIndex(f=>f.kind==='IMAGERY_PROVENANCE');
        if(provenanceIndex>=0&&index>provenanceIndex&&
          (await client.query('SELECT 1 FROM rockdev.national_map_pack_file_receipts WHERE pack_id=$1 AND ordinal=$2',[plan.packId,provenanceIndex])).rowCount){
          const retained=new DatabaseSync(tilesPath,{readOnly:true});let imagery=false;
          try{imagery=!!retained.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='imagery_provenance'").get();}finally{retained.close();}
          if(imagery)await this.remove(client,plan.packId,tilesPath);
        }
      }
      const database=new DatabaseSync(tilesPath);
      try {
        database.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS tiles(z INTEGER,x INTEGER,y INTEGER,sha256 TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(z,x,y))");
        const existing=database.prepare("SELECT z,x,y FROM tiles LIMIT 20001").all() as {z:number;x:number;y:number}[];
        if(existing.length>20_000||existing.some(t=>!keys.has(`${t.z}/${t.x}/${t.y}`)))throw new Error("Retained tile coordinates differ from selected extent");
        if(file.kind==='ORTHOPHOTO_MOSAIC'){
          database.exec('CREATE TABLE IF NOT EXISTS imagery_extent(id INTEGER PRIMARY KEY CHECK(id=1),sha256 TEXT NOT NULL)');
          const expected=mapDigest(plan.schemaVersion>=11?{version:3,extent:b,sourceBinding:file.sourceSha256,imagery:plan.imagery}:{version:2,extent:b});
          const retained=database.prepare('SELECT sha256 FROM imagery_extent WHERE id=1').get() as {sha256:string}|undefined;
          if(retained&&retained.sha256!==expected)throw Error('Retained imagery extent differs from the request');
          if(!retained){
            await admit(root,(await lstat(tilesPath)).size+1024**2);
            // Only unpublished staging is upgraded. The transaction keeps a
            // restart from applying an antialiased boundary more than once.
            database.exec('BEGIN IMMEDIATE');
            try{
              for(const {z,x,y} of existing){
                const tile=database.prepare('SELECT sha256,data FROM tiles WHERE z=? AND x=? AND y=? AND length(data) BETWEEN 1 AND 8388608').get(z,x,y) as {sha256:string;data:Uint8Array}|undefined;
                if(!tile)throw Error('Retained imagery tile exceeds its byte bound');
                const bytes=Buffer.from(tile.data);
                if(createHash('sha256').update(bytes).digest('hex')!==tile.sha256)throw Error('Retained imagery tile digest changed');
                const clipped=await clipTileToExtent(bytes,b,z,x,y);
                database.prepare('UPDATE tiles SET sha256=?,data=? WHERE z=? AND x=? AND y=?').run(createHash('sha256').update(clipped).digest('hex'),clipped,z,x,y);
              }
              database.prepare('INSERT INTO imagery_extent VALUES(1,?)').run(expected);
              database.exec('COMMIT');
            }catch(error){database.exec('ROLLBACK');throw error;}
          }
        }
        const done=new Set(existing.map(t=>`${t.z}/${t.x}/${t.y}`));
        const remaining=tiles.filter(t=>!done.has(t.join("/")));
        const recordProvenance=file.kind==='ORTHOPHOTO_MOSAIC'&&plan.schemaVersion>=11;
        if(recordProvenance){
          database.exec('CREATE TABLE IF NOT EXISTS imagery_provenance(z INTEGER,x INTEGER,y INTEGER,sources TEXT NOT NULL,PRIMARY KEY(z,x,y))');
          const proofs=database.prepare('SELECT count(*) n FROM imagery_provenance p JOIN tiles t USING(z,x,y)').get() as {n:number};
          if(proofs.n!==existing.length)throw Error('Retained imagery lacks its atomically recorded provenance');
        }
        const layer=plan.mapLayers.layers.find(l=>l.id===file.layerId);
        const reader=new PublishedRasterReader(artifact=>{if(this.geography&&(layer?.kind==='GEOLOGY'||layer?.modality==='VISUAL'||file.kind==='ORTHOPHOTO_MOSAIC'))return geographyAsset(artifact);if(!this.config.discoveryRoot)throw Error('Discovery map storage is unavailable');return retainedMapArtifactPath(this.config.discoveryRoot,artifact);});
        // Raw official imagery is retained in this selected pack, with its exact
        // output digests; the shared online cache is independently evictable.
        const service=new NationalTileService(plan.catalog,{get:async()=>undefined,put:async()=>undefined},{archiveRoot:mapRoot,
          ...(file.kind==='ORTHOPHOTO_MOSAIC'?{extent:b}:{}),...(recordProvenance?{recordProvenance:true,offlineOnly:true,publishedImagery:{candidates:async(revision:string,z:number,x:number,y:number)=>{
            if(!plan.imagery||revision!==plan.imagery.localPublicationRevision)throw Error('Local imagery revision differs from the frozen pack');
            const bounds=publishedTileBounds(z,x,y);
            const rows=plan.imagery.publications.filter(p=>polygonBounds(p.receipt.footprint).some(b=>boundsIntersect(b,[...bounds])))
              .map(p=>({revision:p.revision,receipt:p.receipt,...(p.overview?{overview:p.overview}:{}),source_sha256:p.source.sourceSha256,native_resolution:p.source.nativeResolutionMetres,
                manifest:{...p.source}}));
            return publishedImageryCandidates(rows,reader,z,x,y);
          }}}:{})});
        const cartaPacket=layer?.kind==='GEOLOGY'?OfflineGeologyPacketSchema.parse((await client.query('SELECT packet FROM rockdev.national_map_pack_geology WHERE pack_id=$1',[plan.packId])).rows[0]?.packet):undefined;
        if(cartaPacket&&mapDigest(cartaPacket)!==plan.geology?.contextSha256)throw Error('Frozen geology context changed');
        for(const [z,x,y] of remaining.slice(0,64)) {
          await admit(root,8*1024**2);
          let bytes:Buffer,sources:ResolvedImagerySource[]|undefined;
          if(file.kind==='ORTHOPHOTO_MOSAIC'){
            if(recordProvenance&&this.geography){const tile=await this.geography.binary('packs.imageryTile',[{catalogVersion:plan.catalog.catalogVersion,sourceId:file.sourceId,sourceVersion:file.sourceVersion,revision:plan.imagery!.localPublicationRevision,z,x,y,bounds:b}]);bytes=tile.bytes;sources=ResolvedImagerySourceSchema.array().max(160).parse(JSON.parse(tile.headers.get('x-geography-imagery-sources')??'null'));}
            else if(recordProvenance){const delivery=await service.browserTile(file.sourceId,file.sourceVersion,z,x,y,plan.imagery!.localPublicationRevision);
              if(!delivery.complete||!delivery.resolvedSources)throw new NationalTileError('partial_provider_outage',503);
              bytes=delivery.bytes;sources=ResolvedImagerySourceSchema.array().max(160).parse(delivery.resolvedSources);
            }else bytes=await service.tile(file.sourceId,file.sourceVersion,z,x,y);
          }
          else if(layer?.kind==='GEOLOGY'){
            if(!cartaPacket||layer.revision!==cartaPacket.revision)throw Error('Frozen geology revision differs from the pack');
            if(layer.vectorSourceLayer&&file.kind==='DERIVED_RASTER'&&cartaPacket.schemaVersion===2){
              const minimumScale=z>=12?50000:z>=10?200000:1000000;
              const features=cartaPacket.features.filter(f=>f.unit.scale>=minimumScale).map(f=>({geometry:f.geometry,...f.unit,
                unitId:f.unit.collectionId+':'+f.unit.featureId,color:geologicalUnitColor(f.unit)}));
              bytes=(await client.query<{bytes:Buffer}>(GEOLOGY_VECTOR_TILE_SQL,[JSON.stringify(features),z,x,y])).rows[0]!.bytes;
            }else if(layer.vectorSourceLayer&&file.kind==='GEOLOGY_USAGE'&&cartaPacket.schemaVersion===2){
              // Reference-sheet lookup is derived from vector footprints; no sheet raster is fetched.
              const coverage=Buffer.alloc(256*256*4,255);
              const maps=cartaPacket.maps.map(map=>({id:map.id,scale:map.scale,footprint:map.footprint,pixels:coverage}));
              const result=compositeLnegPixels(z,x,y,cartaPacket.features,maps);
              bytes=await sharp(result.usagePixels,{raw:{width:256,height:256,channels:4}}).png().toBuffer();
            }else if(cartaPacket.schemaVersion===2){
              const maps=await Promise.all(cartaPacket.maps.map(async map=>({id:map.id,scale:map.scale,footprint:map.footprint,
                pixels:z>=map.tiles.minimumZoom&&z<=map.tiles.maximumZoom?await reader.artifactPixels(map.tiles.artifact,z,x,y)??null:null})));
              const result=compositeLnegPixels(z,x,y,cartaPacket.features,maps);
              bytes=await sharp(file.kind==='GEOLOGY_USAGE'?result.usagePixels:result.pixels,
                {raw:{width:256,height:256,channels:4}}).png().toBuffer();
            }else{
              const pixels=Buffer.alloc(256*256*4);
              for(const sheet of [...cartaPacket.sheets].sort((a,b)=>Number(b.status==='VERIFIED')-Number(a.status==='VERIFIED')||
                (a.alignmentErrorMetres??Infinity)-(b.alignmentErrorMetres??Infinity)||a.code.localeCompare(b.code))){
                if(!sheet.tiles||z<sheet.tiles.minimumZoom||z>sheet.tiles.maximumZoom)continue;
                const tile=await reader.artifactPixels(sheet.tiles.artifact,z,x,y);if(!tile)continue;
                for(let i=0;i<tile.length;i+=4)if(pixels[i+3]===0&&tile[i+3]!>0)tile.copy(pixels,i,i,i+4);
              }
              bytes=await sharp(pixels,{raw:{width:256,height:256,channels:4}}).png().toBuffer();
            }
          }
          else if(this.geography&&layer?.modality==='VISUAL'){bytes=(await this.geography.binary('layers.tile',[layer.id,layer.revision,z,x,y,file.kind==='DERIVED_VALUES',plan.request.sourceSha256])).bytes;}
          else {
            if(!layer||!layer.modality||layer.delivery!=='IMMUTABLE')throw Error('Offline layer binding is invalid');
            const candidates=(await client.query(publishedMapRowsSql,[layer.revision,...publishedTileBounds(z,x,y),layer.modality,plan.request.sourceSha256??null,129])).rows as PublishedMapRow[];
            if(candidates.length>128)throw Error('Offline map tile exceeds its source budget');
            // Edge tiles can intersect cells outside the requested extent. Only
            // the cells and source revisions captured in the plan may contribute.
            const cells=new Set(layer.cells.map(cell=>`${cell.sourceSha256}:${canonicalJson(cell.footprint)}`));
            const rows=candidates.filter(row=>cells.has(`${row.source_sha256}:${canonicalJson(row.receipt.footprint)}`));
            bytes=await reader.tile(rows,layer.kind,z,x,y,file.kind==='DERIVED_VALUES');
          }
          const sourceJson=sources?canonicalJson(sources):undefined;
          if(sourceJson&&Buffer.byteLength(sourceJson)>8192)throw Error('Imagery tile provenance exceeds its byte bound');
          database.exec('BEGIN IMMEDIATE');
          try{
            database.prepare("INSERT INTO tiles VALUES(?,?,?,?,?)").run(z,x,y,createHash("sha256").update(bytes).digest("hex"),bytes);
            if(sourceJson)database.prepare('INSERT INTO imagery_provenance VALUES(?,?,?,?)').run(z,x,y,sourceJson);
            database.exec('COMMIT');
          }catch(error){database.exec('ROLLBACK');throw error;}
        }
        if(remaining.length>64)return false;
      } finally {database.close();}
      await admit(root,Math.min(8*GIB,(await lstat(tilesPath)).size*2+16*1024**2));
      await run(this.config.nationalPython??"/opt/geospatial/bin/python",[this.config.nationalImageryScript??"/workspace/scripts/build-national-pack-imagery.py",
        "--tiles",tilesPath,"--output",output,"--plan",planPath,"--source",file.sourceId],root,output);
      await run(this.config.pmtilesExecutable,["verify",output],root);
      if(file.kind!=='ORTHOPHOTO_MOSAIC'||plan.schemaVersion<11)await this.remove(client,plan.packId,tilesPath);
      await this.remove(client,plan.packId,planPath);return true;
    }
    if(file.kind==='AUTHORITY_ROUTE_EVIDENCE'){
      const source=plan.catalog.sources.find(s=>s.sourceId+':evidence'===file.sourceId);
      if(source?.role!=='AUTHORITY_ROUTES')throw Error('Authority route evidence binding is absent');
      const name=basename(new URL(source.authorityRouteSnapshot.evidence.url).pathname);
      if(name!==`authority-routes-${file.sourceSha256}.zip`)throw Error('Authority evidence archive identity changed');
      const input=this.geography?await frozenAsset():join(mapRoot,name),digest=await digestNationalPackFile(input,256*1024**2,2*1024**2);
      if(digest.sha256!==file.sourceSha256||digest.byteSize!==file.sourceByteSize)throw Error('Authority evidence differs from its frozen source');
      await admit(root,digest.byteSize);await copyFile(input,output,constants.COPYFILE_EXCL);return true;
    }
    if(file.kind==='NAVIGATION_BUNDLE'){
      const dataset=plan.navigationDataset;if(!dataset)throw Error('Navigation bundle binding is absent');
      const name=basename(new URL(dataset.bundle.url).pathname);
      if(name!==`navigation-${file.sourceSha256}.nav`)throw Error('Navigation archive identity changed');
      const input=this.geography?await frozenAsset():join(mapRoot,name),digest=await digestNationalPackFile(input,GIB,2*1024**2);
      if(digest.sha256!==file.sourceSha256||digest.byteSize!==file.sourceByteSize)throw Error('Navigation archive differs from its frozen graph');
      await admit(root,digest.byteSize);await copyFile(input,output,constants.COPYFILE_EXCL);return true;
    }
    if(file.kind==="ROUTING")throw new Error("Routing files are retired from new map downloads");
    const source=plan.catalog.sources.find(s=>s.sourceId===file.sourceId);
    if(!source||!("archiveUrl" in source))throw new Error("Source archive binding is absent");
    const name=basename(new URL(source.archiveUrl).pathname);
    if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(pmtiles|pbf)$/u.test(name))throw new Error("Invalid source archive path");
    // Verify every source byte without a read burst that stops the host work lane.
    const input=this.geography?await frozenAsset():join(mapRoot,name),digest=await digestNationalPackFile(input,undefined,2*1024**2);
    if(digest.sha256!==file.sourceSha256||digest.byteSize!==file.sourceByteSize)throw new Error("Source archive digest differs from frozen plan");
    await admit(root,Math.min(8*GIB,digest.byteSize));
    {
      await run(this.config.pmtilesExecutable,["extract",input,output,`--bbox=${b.west},${b.south},${b.east},${b.north}`,
        `--minzoom=${file.minimumZoom}`,`--maxzoom=${file.maximumZoom}`,"--overfetch=0"],root,output);
      await run(this.config.pmtilesExecutable,["verify",output],root);
    }
    const h=await open(output,constants.O_RDONLY|constants.O_NOFOLLOW);try{await h.sync();}finally{await h.close();}
    return true;
  }
}
