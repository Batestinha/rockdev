import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {ApproachNetworkManifestSchema,ApproachNetworkShardSchema, canonicalJson,assertPackImageryProvenance, assertOfflineGeologyAssets, OfflineGeologyPacketSchema, GeographicOfflineRegionSchema, NationalMapPackManifestSchema, type NationalMapPackPlan, type NationalMapPackManifest } from "@topomare/rockdev-contracts";
import { mapDigest } from "@topomare/rockdev-map-delivery";
import { allZero, copyRegularFile, hashRange, padded, parsePmtilesHeader, parseUstarHeader, readFully, ustarHeader, writeFully } from "./portable-archive.js";

const MAX_BYTES=17_179_869_184, MAX_MANIFEST=8*1024**2;
/** Grant the read-only web tier access only after the retained publication is verified. */
export async function prepareVerifiedMapPackDelivery(path:string,expected:{sha256:string;byteSize:number}) {
  const verified=await verifyPortableV5(path);
  if(verified.sha256!==expected.sha256||verified.byteSize!==expected.byteSize)
    throw new Error("Retained publication differs from bytes");
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size!==verified.byteSize)throw new Error("Verified map publication changed before delivery");
    await handle.chmod(0o640);await handle.sync();
  }finally{await handle.close();}
  return verified;
}
export async function digestNationalPackFile(path:string,maximum=8_589_934_592,maximumReadBytesPerSecond?:number):Promise<{sha256:string;byteSize:number}> {
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const stat=await h.stat();if(!stat.isFile()||stat.size<1||stat.size>maximum)throw new Error("Map file is outside its size bound");
    const digest=createHash("sha256");await hashRange(h,0,stat.size,digest,undefined,maximumReadBytesPerSecond);
    const after=await h.stat();
    if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||after.ctimeMs!==stat.ctimeMs)
      throw new Error("Map file changed while its digest was verified");
    return {sha256:digest.digest("hex"),byteSize:stat.size};
  } finally {await h.close();}
}
export async function buildPortableV5(plan:NationalMapPackPlan,paths:string[],outputPath:string,maximumOutputBytes:number):Promise<void> {
  if(paths.length!==plan.files.length)throw new Error("Map input count differs from plan");
  const files:NationalMapPackManifest["files"]=[];
  for(const [index,path] of paths.entries())files.push({...plan.files[index]!,...await digestNationalPackFile(path)});
  const unsigned={schemaVersion:plan.schemaVersion,contract:`topomare.rockdev.map-pack.v${plan.schemaVersion}`,plan,planSha256:mapDigest(plan),files};
  const manifest=NationalMapPackManifestSchema.parse({...unsigned,manifestSha256:mapDigest(unsigned)});
  const bytes=Buffer.from(canonicalJson(manifest));
  const total=512+padded(bytes.length)+files.reduce((n,f)=>n+512+padded(f.byteSize),0)+1024;
  if(bytes.length>MAX_MANIFEST||total>Math.min(MAX_BYTES,maximumOutputBytes))throw new Error("Map bundle exceeds its storage bound");
  const names=["manifest.json",...files.map(f=>f.path)];
  const h=await open(outputPath,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try {
    await writeFully(h,ustarHeader("manifest.json",bytes.length,names));await writeFully(h,bytes);
    await writeFully(h,Buffer.alloc(padded(bytes.length)-bytes.length));
    for(const [index,file] of files.entries()) {
      await writeFully(h,ustarHeader(file.path,file.byteSize,names));await copyRegularFile(paths[index]!,h,file.byteSize);
      await writeFully(h,Buffer.alloc(padded(file.byteSize)-file.byteSize));
    }
    await writeFully(h,Buffer.alloc(1024));await h.sync();
  } finally {await h.close();}
}
export async function verifyPortableV5(path:string):Promise<{manifest:NationalMapPackManifest;sha256:string;byteSize:number}> {
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW),outer=createHash("sha256");
  try {
    const stat=await h.stat();if(!stat.isFile()||stat.size<1536||stat.size>MAX_BYTES)throw new Error("Map bundle exceeds its storage bound");
    let offset=0,manifest:NationalMapPackManifest|undefined;
    for(let index=-1;index<(manifest?.files.length??0);index++) {
      const header=Buffer.alloc(512);await readFully(h,header,offset,outer);offset+=512;
      const entry=parseUstarHeader(header),expected=index===-1?"manifest.json":manifest!.files[index]!.path;
      if(entry.name!==expected||offset+entry.size>stat.size)throw new Error("Map bundle entry differs from its ordered manifest");
      if(index===-1) {
        if(entry.size<2||entry.size>MAX_MANIFEST)throw new Error("Map manifest exceeds its size bound");
        const bytes=Buffer.alloc(entry.size);await readFully(h,bytes,offset,outer);
        const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
        manifest=NationalMapPackManifestSchema.parse(JSON.parse(text));
        const {manifestSha256,...unsigned}=manifest;
        if(text!==canonicalJson(manifest)||mapDigest(unsigned)!==manifestSha256||mapDigest(manifest.plan)!==manifest.planSha256)
          throw new Error("Map manifest digest differs from its canonical contents");
      } else {
        const file=manifest!.files[index]!,digest=createHash("sha256");
        if(entry.size!==file.byteSize)throw new Error("Map file size differs from manifest");
        await hashRange(h,offset,entry.size,digest,outer);
        if(digest.digest("hex")!==file.sha256)throw new Error("Map file digest differs from manifest");
        if(file.kind==='IMAGERY_PROVENANCE'){
          if(entry.size>8*1024**2)throw Error('Imagery provenance exceeds its byte bound');
          const bytes=Buffer.alloc(entry.size);await readFully(h,bytes,offset);
          const text=new TextDecoder('utf8',{fatal:true}).decode(bytes);
          const proof=assertPackImageryProvenance(JSON.parse(text),manifest!.plan);
          if(text!==canonicalJson(proof))throw Error('Imagery provenance must be canonical');
        }else if(file.kind==='GEOLOGY_CONTEXT'){
          if(entry.size>32*1024**2)throw Error('Offline geology exceeds its size bound');
          const bytes=Buffer.alloc(entry.size);await readFully(h,bytes,offset);
          const packet=OfflineGeologyPacketSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
          if(packet.schemaVersion!==(manifest!.schemaVersion>=7?2:1))throw Error('Offline geology packet version differs from the bundle');
          assertOfflineGeologyAssets(packet,manifest!.plan.geology!);
          if(canonicalJson(packet)!==bytes.toString('utf8')||mapDigest(packet)!==manifest!.plan.geology?.contextSha256||
            canonicalJson(packet.bounds)!==canonicalJson(manifest!.plan.request.bounds)||packet.revision!==manifest!.plan.geology?.revision||
            packet.releaseId!==manifest!.plan.geology?.releaseId||packet.manifestSha256!==manifest!.plan.geology?.manifestSha256)
            throw Error('Offline geology differs from its frozen release or extent');
        } else if(file.kind==='GEOLOGY_ASSET'||file.kind==='AUTHORITY_ROUTE_EVIDENCE'){
          if(file.sha256!==file.sourceSha256||file.byteSize!==file.sourceByteSize)throw Error('Carta asset differs from its exact retained original');
        } else if(file.kind==="GEOGRAPHIC_SEARCH") {
          if(entry.size>32*1024**2)throw new Error("Offline geographic search exceeds its byte bound");
          const bytes=Buffer.alloc(entry.size);await readFully(h,bytes,offset);
          const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
          const region=GeographicOfflineRegionSchema.parse(JSON.parse(text));
          if(text!==canonicalJson(region)||canonicalJson(region.snapshot)!==canonicalJson(manifest!.plan.geographicSearch)||
            canonicalJson(region.bounds)!==canonicalJson(manifest!.plan.request.bounds))
            throw new Error("Offline place search differs from its frozen source or extent");
        } else if(file.kind==='APPROACH_NETWORK_MANIFEST'||file.kind==='APPROACH_NETWORK_SHARD'){
          if(entry.size>16_777_216||file.sha256!==file.sourceSha256||file.byteSize!==file.sourceByteSize)throw Error('Authoring network file differs from its pinned source');
          const bytes=Buffer.alloc(entry.size);await readFully(h,bytes,offset);
          const value=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));
          const network=manifest!.plan.approachNetworks?.find(n=>n.binding.releaseId===file.sourceVersion);
          if(!network)throw Error('Unbound authoring network release');
          if(file.kind==='APPROACH_NETWORK_MANIFEST'){
            const parsed=ApproachNetworkManifestSchema.parse(value);
            if(canonicalJson(parsed)!==canonicalJson(network.manifest)||mapDigest(parsed)!==network.binding.manifestSha256)throw Error('Authoring network manifest changed');
          }else{
            const parsed=ApproachNetworkShardSchema.parse(value),descriptor=network.manifest.shards.find(s=>s.shardId===parsed.shardId);
            if(parsed.releaseId!==network.binding.releaseId||!network.shardIds.includes(parsed.shardId)||descriptor?.sha256!==file.sha256||
              canonicalJson(parsed.bounds)!==canonicalJson(descriptor.bounds))throw Error('Authoring network shard identity changed');
          }
        } else if(file.kind!=="ROUTING"&&file.kind!=="NAVIGATION_BUNDLE") {
          const bytes=Buffer.alloc(127);await readFully(h,bytes,offset);
          const header=parsePmtilesHeader(bytes,entry.size);
          if(header.minimumZoom<file.minimumZoom!||header.maximumZoom>file.maximumZoom!)throw new Error("Map tile zoom differs from plan");
        } else if(file.sha256!==file.sourceSha256||file.byteSize!==file.sourceByteSize)throw new Error("Routing graph differs from its exact source");
      }
      offset+=entry.size;const padding=padded(entry.size)-entry.size;
      if(padding) {const bytes=Buffer.alloc(padding);await readFully(h,bytes,offset,outer);if(!allZero(bytes))throw new Error("Map padding must be zero");offset+=padding;}
    }
    const end=Buffer.alloc(1024);await readFully(h,end,offset,outer);
    if(!manifest||!allZero(end)||offset+1024!==stat.size)throw new Error("Map bundle must end at its verified boundary");
    return {manifest,sha256:outer.digest("hex"),byteSize:stat.size};
  } finally {await h.close();}
}
