import {emptyMapLayers,emptyScanCoverage} from "../../../scripts/tests/map-layer-fixture.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, it, expect, vi } from "vitest";
import { canonicalJson, OfflineGeologyRegionSchema, GeographicSearchSnapshotSchema, RockdevMapCatalogV3Schema, type NationalMapPackPlan } from "@topomare/rockdev-contracts";
import { planNationalMapPack } from "@topomare/rockdev-map-delivery";
import { nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";
import { buildPortableV5 } from "../../../services/map-pack-worker/src/portable-v5.js";
import { verifyAndMountNationalMapPack, openPersistentPmtiles } from "../src/offline-pmtiles.js";
import {readOfflineGeology} from '../src/offline-geology.js';
import {verifyPortableV5} from '../../../services/map-pack-worker/src/portable-v5.js';
import { portableImagery, clearPortableImagery } from "../src/portable-map-registry.js";

const geography=GeographicSearchSnapshotSchema.parse({snapshotId:"isolated-osm",sourceUrl:"https://example.test/portugal.osm.pbf",sourceSha256:"c".repeat(64),
  snapshotAt:"2026-09-13T20:21:20.000Z",license:"ODbL-1.0",attribution:"Isolated test",territories:["MAINLAND","MADEIRA","AZORES"]});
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
      return {keys:async()=>[...map!.keys()].map(url=>({url})),match:async(key:string|{url:string})=>map!.get(typeof key==="string"?key:key.url)?.clone(),put:async(key:string,response:Response)=>{writes++;map!.set(key,response.clone());}};
    }});
    vi.stubGlobal("window",{dispatchEvent:()=>true});
    vi.stubGlobal("location",{origin:"https://example.test"});
    const root=await mkdtemp(join(tmpdir(),"national-import-"));
    const plan=(sourceIds:string[])=>planNationalMapPack(catalog,{schemaVersion:5,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
      bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:14,sourceIds,includeRouting:false,layerIds:[]},randomUUID(),new Date().toISOString(), geography,emptyMapLayers,emptyScanCoverage);
    const packet=OfflineGeologyRegionSchema.parse({schemaVersion:1,contract:'topomare.rockdev.offline-geology.v1',revision:'13',releaseId:null,manifestSha256:null,
      bounds:plan(['ortofotos']).request.bounds,units:[],sheets:[],sourceSnapshots:[]});
    const bundle=async(frozen:NationalMapPackPlan)=>{
      const paths=[];
      for(const [i,binding] of frozen.files.entries()) {
        if(binding.kind==='GEOLOGY_CONTEXT'){const path=join(root,randomUUID()+'.json');await writeFile(path,canonicalJson(packet));paths.push(path);continue;}
        if(binding.kind==="GEOGRAPHIC_SEARCH") {
          const path=join(root,`${randomUUID()}-${i}.json`);
          await writeFile(path,canonicalJson({schemaVersion:5,contract:"topomare.rockdev.geographic-search-pack.v5",snapshot:geography,bounds:frozen.request.bounds,entries:[]}));paths.push(path);continue;
        }
        const bytes=Buffer.alloc(256);bytes.write("PMTiles");bytes[7]=3;bytes.writeBigUInt64LE(127n,8);bytes.writeBigUInt64LE(1n,16);
        bytes.writeBigUInt64LE(128n,56);bytes.writeBigUInt64LE(128n,64);bytes[100]=binding.minimumZoom!;bytes[101]=binding.maximumZoom!;
        const path=join(root,`${randomUUID()}-${i}.pmtiles`);await writeFile(path,bytes);paths.push(path);
      }
      const output=join(root,randomUUID());await buildPortableV5(frozen,paths,output,16*1024**2);
      await verifyPortableV5(output);const bytes=await readFile(output);return new File([bytes],`rockdev-portugal-${digest(bytes)}.rockdev-map-pack`);
    };
    try {
      const base=plan(['ortofotos']),context=new TextEncoder().encode(canonicalJson(packet));
      const v6=planNationalMapPack(catalog,{...base.request,schemaVersion:6},randomUUID(),base.createdAt,geography,emptyMapLayers,emptyScanCoverage,{
        revision:'13',releaseId:null,manifestSha256:null,contextSha256:digest(context),contextBytes:context.length,assets:[]});
      expect((await verifyAndMountNationalMapPack(await bundle(v6),catalog)).schemaVersion).toBe(6);
      expect(readOfflineGeology([[-8.62,41.15]])).toMatchObject({geologyRevision:'13',samples:[{status:'MISSING'}]});
      const first=await bundle(plan(["ortofotos"]));await verifyAndMountNationalMapPack(first,catalog);
      expect(()=>readOfflineGeology([[-8.62,41.15]])).toThrow(/no frozen geology/);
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
