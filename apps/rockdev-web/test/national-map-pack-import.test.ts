import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, it, expect, vi } from "vitest";
import { RockdevMapCatalogV3Schema, type NationalMapPackPlan } from "@topomare/rockdev-contracts";
import { planNationalMapPack } from "@topomare/rockdev-map-delivery";
import { nationalMapCatalog } from "../../../services/api/src/rockdev/national-map-catalog.js";
import { buildPortableV3 } from "../../../services/map-pack-worker/src/portable-v3.js";
import { verifyAndMountNationalMapPack, openPersistentPmtiles } from "../src/offline-pmtiles.js";
import { portableImagery, clearPortableImagery } from "../src/portable-map-registry.js";

const digest=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const legacy=RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8")).catalog);
const catalog=nationalMapCatalog(legacy);
afterEach(()=>{clearPortableImagery();vi.unstubAllGlobals();});

describe("verified national map bundle import",()=>{
  it("validates the complete catalog plan before publication and replaces the previously mounted layers",async()=>{
    // Hashing uses the same real bytes; the browser's separate Worker thread is
    // substituted only because this test runs without a window.
    class HashWorker {
      onmessage?: (event:{data:unknown})=>void;
      postMessage({blob,maximumBytes}:{blob:Blob;maximumBytes:number}) {
        void blob.arrayBuffer().then(bytes=>this.onmessage?.({data:blob.size>maximumBytes
          ?{type:"ERROR",message:"Too large"}:{type:"COMPLETE",byteSize:blob.size,sha256:digest(new Uint8Array(bytes))}}));
      }
      terminate() {}
    }
    vi.stubGlobal("Worker",HashWorker);
    const stores=new Map<string,Map<string,Response>>();let writes=0;
    vi.stubGlobal("caches",{keys:async()=>[...stores.keys()],delete:async(name:string)=>stores.delete(name),open:async(name:string)=>{
      let map=stores.get(name);if(!map){map=new Map();stores.set(name,map);}
      return {match:async(key:string)=>map!.get(key)?.clone(),put:async(key:string,response:Response)=>{writes++;map!.set(key,response.clone());}};
    }});
    const root=await mkdtemp(join(tmpdir(),"national-import-"));
    const plan=(sourceIds:string[])=>planNationalMapPack(catalog,{schemaVersion:3,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
      bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:14,sourceIds,includeRouting:false},randomUUID(),new Date().toISOString());
    const bundle=async(frozen:NationalMapPackPlan)=>{
      const paths=[];
      for(const [i,binding] of frozen.files.entries()) {
        const bytes=Buffer.alloc(256);bytes.write("PMTiles");bytes[7]=3;bytes.writeBigUInt64LE(127n,8);bytes.writeBigUInt64LE(1n,16);
        bytes.writeBigUInt64LE(128n,56);bytes.writeBigUInt64LE(128n,64);bytes[100]=binding.minimumZoom!;bytes[101]=binding.maximumZoom!;
        const path=join(root,`${randomUUID()}-${i}.pmtiles`);await writeFile(path,bytes);paths.push(path);
      }
      const output=join(root,randomUUID());await buildPortableV3(frozen,paths,output,16*1024**2);
      const bytes=await readFile(output);return new File([bytes],`rockdev-portugal-${digest(bytes)}.rockdev-map-pack`);
    };
    try {
      const first=await bundle(plan(["ortofotos"]));await verifyAndMountNationalMapPack(first,catalog);
      const source=catalog.sources.find(s=>s.sourceId==="ortofotos")!,mounted=portableImagery(source.sourceId,source.sourceVersion);
      expect(mounted?.url).toContain("/portable/");const before=writes;
      const forged=plan(["ortofotos"]);forged.files[0]!.sourceSha256="a".repeat(64);
      await expect(verifyAndMountNationalMapPack(await bundle(forged),catalog)).rejects.toThrow(/approved map catalog/);
      expect(writes).toBe(before);expect(portableImagery(source.sourceId,source.sourceVersion)).toEqual(mounted);
      const tampered=new Uint8Array(await first.arrayBuffer());tampered[tampered.length-1025]=tampered[tampered.length-1025]!^1;
      await expect(verifyAndMountNationalMapPack(new File([tampered],`rockdev-portugal-${digest(tampered)}.rockdev-map-pack`),catalog)).rejects.toThrow(/digest|padding/);
      expect(writes).toBe(before);
      await verifyAndMountNationalMapPack(await bundle(plan(["portugal-vector"])),catalog);
      expect(portableImagery(source.sourceId,source.sourceVersion)).toBeUndefined();
      const vector=catalog.sources.find(s=>s.sourceId==="portugal-vector")!;
      if(!("archiveUrl" in vector))throw new Error("fixture vector archive absent");
      expect(openPersistentPmtiles(vector.archiveUrl,vector.sourceVersion).source.constructor.name).toBe("PortableBundleSource");
    } finally {await rm(root,{recursive:true,force:true});}
  });
});
