import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {readFile,stat} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import pg from "pg";
import {canonicalJson} from "@topomare/rockdev-contracts";
import {RoadCorridorManifestSchema,prepareRoadCorridor,type RoadCorridorManifest} from "./lib/road-corridors.js";

const digest=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
async function* features(path:string,manifest:RoadCorridorManifest) {
  const metadata=await stat(path);
  if(!metadata.isFile()||metadata.size!==manifest.features.byteSize)throw new Error("Road corridor feature size differs from its manifest");
  let pending=Buffer.alloc(0),count=0,total=0;const hash=createHash("sha256");
  for await(const raw of createReadStream(path,{highWaterMark:64*1024})) {
    const chunk=raw as Buffer;total+=chunk.length;
    if(total>manifest.features.byteSize)throw new Error("Road corridor feature stream exceeded its bound");
    hash.update(chunk);pending=Buffer.concat([pending,chunk]);
    let end:number;
    while((end=pending.indexOf(10))>=0) {
      if(end>2*1024**2)throw new Error("Road corridor feature exceeds 2 MiB");
      const line=pending.subarray(0,end);pending=pending.subarray(end+1);
      if(!line.length)throw new Error("Road corridor stream contains an empty feature");
      if(++count>manifest.features.count)throw new Error("Road corridor feature count exceeded its manifest");
      yield prepareRoadCorridor(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(line)));
    }
    if(pending.length>2*1024**2)throw new Error("Road corridor feature exceeds 2 MiB");
  }
  if(pending.length||count!==manifest.features.count||hash.digest("hex")!==manifest.features.sha256)
    throw new Error("Road corridor stream differs from its complete immutable manifest");
}

export async function validateDiscoveryRoadCorridors(featuresPath:string,raw:unknown) {
  const manifest=RoadCorridorManifestSchema.parse(raw);let count=0;
  for await(const _ of features(featuresPath,manifest))count++;
  return {packetSha256:digest(manifest),featureCount:count,featureSha256:manifest.features.sha256};
}

/** Adds a separate, atomic review-context packet. No search rows, mapped
 * surfaces, detector receipts or human observations are changed. */
export async function importDiscoveryRoadCorridors(pool:Pick<pg.Pool,"connect">,featuresPath:string,raw:unknown) {
  const manifest=RoadCorridorManifestSchema.parse(raw),packetSha256=digest(manifest),scopeSha256=digest(manifest.coverage);
  // Complete validation precedes the first database mutation. Re-read and hash
  // during import so a changed file can only roll back the entire packet.
  await validateDiscoveryRoadCorridors(featuresPath,manifest);
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout='30s'");
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:discovery-context-sources',0))");
    const base=(await client.query<{source_sha256:string;source_url:string;coverage:{receipt?:{featureSha256?:string;featureByteSize?:number}}}>(
      "SELECT source_sha256,source_url,coverage FROM rockdev.geographic_search_snapshots WHERE snapshot_id=$1 AND active",[manifest.sourceSnapshotId])).rows[0];
    if(!base||base.source_sha256!==manifest.source.sourceSha256||base.source_url!==manifest.source.sourceUrl||
      base.coverage.receipt?.featureSha256!==manifest.source.featureSha256||base.coverage.receipt?.featureByteSize!==manifest.source.featureByteSize)
      throw new Error("Road corridor packet does not bind the current geographic extraction");
    const existing=await client.query("SELECT manifest FROM rockdev.discovery_road_corridor_packets WHERE packet_sha256=$1",[packetSha256]);
    if(existing.rowCount) {
      if(digest(existing.rows[0].manifest)!==packetSha256)throw new Error("Road corridor packet identity conflict");
      await client.query("COMMIT");return {packetSha256,featureCount:manifest.features.count,replayed:true};
    }
    await client.query(`INSERT INTO rockdev.discovery_road_corridor_packets(packet_sha256,geographic_snapshot_id,scope_sha256,source_sha256,feature_count,manifest)
      VALUES($1,$2,$3,$4,$5,$6)`,[packetSha256,manifest.sourceSnapshotId,scopeSha256,manifest.source.sourceSha256,manifest.features.count,JSON.stringify(manifest)]);
    const b=manifest.coverage;let batch:ReturnType<typeof prepareRoadCorridor>[]=[],bytes=0,imported=0;
    const flush=async()=>{
      if(!batch.length)return;
      const rows=await client.query(`WITH source AS(
          SELECT feature FROM jsonb_array_elements($2::jsonb) feature
        ), shapes AS(
          SELECT feature,ST_Multi(ST_CollectionExtract(ST_Intersection(
            ST_Buffer(ST_GeomFromGeoJSON(feature->'geometry')::geography,(feature->>'bufferMetres')::double precision)::geometry,
            ST_MakeEnvelope($3,$4,$5,$6,4326)),3)) g FROM source
        ) INSERT INTO rockdev.discovery_road_corridors(packet_sha256,feature_id,geometry,properties)
        SELECT $1,feature->>'featureId',g,feature->'properties' FROM shapes WHERE NOT ST_IsEmpty(g)`,
        [packetSha256,JSON.stringify(batch),b.west,b.south,b.east,b.north]);
      if(rows.rowCount!==batch.length)throw new Error("Road corridor feature is outside its declared coverage");
      imported+=rows.rowCount;batch=[];bytes=0;
    };
    for await(const feature of features(featuresPath,manifest)) {
      const size=Buffer.byteLength(JSON.stringify(feature));
      if(batch.length>=250||bytes+size>4*1024**2)await flush();
      batch.push(feature);bytes+=size;
    }
    await flush();
    if(imported!==manifest.features.count)throw new Error("Road corridor import count differs from its manifest");
    await client.query("COMMIT");return {packetSha256,featureCount:imported,replayed:false};
  } catch(error) {await client.query("ROLLBACK").catch(()=>undefined);throw error;}
  finally {client.release();}
}

async function main() {
  const args=process.argv.slice(2),get=(flag:string)=>{
    const index=args.indexOf(flag);if(index<0||!args[index+1])throw new Error(`Missing ${flag}`);return resolve(args[index+1]!);
  };
  const manifestPath=get("--manifest"),featurePath=get("--features"),metadata=await stat(manifestPath);
  if(!metadata.isFile()||metadata.size>1024**2)throw new Error("Road corridor manifest exceeds its bound");
  const manifest=JSON.parse(await readFile(manifestPath,"utf8")) as unknown;
  if(args.includes("--validate-only")) {console.log(JSON.stringify(await validateDiscoveryRoadCorridors(featurePath,manifest)));return;}
  const urlFile=process.env.ROCKDEV_DATABASE_URL_FILE;if(!urlFile)throw new Error("ROCKDEV_DATABASE_URL_FILE is required");
  const urlMetadata=await stat(urlFile);if(!urlMetadata.isFile()||urlMetadata.size>8192)throw new Error("Database binding file exceeds its bound");
  const pool=new pg.Pool({connectionString:(await readFile(urlFile,"utf8")).trim(),max:1});
  try {console.log(JSON.stringify(await importDiscoveryRoadCorridors(pool,featurePath,manifest)));}
  finally {await pool.end();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(error=>{
  console.error(error instanceof Error?error.message:"Road corridor import failed");process.exitCode=1;
});
