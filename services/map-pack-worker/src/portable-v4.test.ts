import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect } from "vitest";
import { canonicalJson, GeographicSearchSnapshotSchema, RockdevMapCatalogV3Schema, nationalPackTiles } from "@topomare/rockdev-contracts";
import { planNationalMapPack } from "@topomare/rockdev-map-delivery";
import { nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";
import { buildPortableV4, verifyPortableV4 } from "./portable-v4.js";

const geography=GeographicSearchSnapshotSchema.parse({snapshotId:"isolated-osm",sourceUrl:"https://example.test/portugal.osm.pbf",sourceSha256:"c".repeat(64),
  snapshotAt:"2026-09-13T20:21:20.000Z",license:"ODbL-1.0",attribution:"Isolated test",territories:["MAINLAND","MADEIRA","AZORES"]});
const legacy=RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8")).catalog);
const catalog=nationalMapCatalog(legacy);
const request=()=>({schemaVersion:4 as const,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
  bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:15,sourceIds:["ortofotos","portugal-vector"],includeRouting:false});

describe("selected national portable maps",()=>{
  it("plans a mainland selection independently of places and rejects unavailable rights and oversized requests",()=>{
    const plan=planNationalMapPack(catalog,request(),randomUUID(),new Date().toISOString(), geography);
    expect(plan.files.map(f=>f.kind)).toEqual(["ORTHOPHOTO_MOSAIC","PMTILES","GEOGRAPHIC_SEARCH"]);
    expect(plan.files.filter(f=>f.kind!=="GEOGRAPHIC_SEARCH").every(f=>f.plannedTiles>0)).toBe(true);
    expect(()=>planNationalMapPack(catalog,{...request(),bounds:{west:-16.92,south:32.64,east:-16.9,north:32.66}},randomUUID(),new Date().toISOString(), geography)).toThrow(/rights/);
    expect(()=>planNationalMapPack(catalog,{...request(),bounds:{west:-25.68,south:37.73,east:-25.66,north:37.75}},randomUUID(),new Date().toISOString(), geography)).toThrow(/cover this selection/);
    expect(()=>nationalPackTiles({west:-9,south:38,east:-8,north:39},0,19)).toThrow(/20,000/);
  });
  it("round trips a deterministic multi-source bundle and detects byte, source-plan and trailing-data tampering",async()=>{
    const root=await mkdtemp(join(tmpdir(),"national-pack-"));
    try {
      const plan=planNationalMapPack(catalog,request(),randomUUID(),new Date().toISOString(), geography);
      const paths:string[]=[];
      for(const [index,file] of plan.files.entries()) {
        const path=join(root,`${index}.part`);
        if(file.kind==="GEOGRAPHIC_SEARCH") {
          await writeFile(path,canonicalJson({schemaVersion:5,contract:"topomare.rockdev.geographic-search-pack.v5",snapshot:geography,bounds:plan.request.bounds,entries:[]}));paths.push(path);continue;
        }
        const bytes=Buffer.alloc(256,index+1);
        bytes.write("PMTiles",0,7,"ascii");bytes[7]=3;bytes.writeBigUInt64LE(127n,8);bytes.writeBigUInt64LE(1n,16);
        bytes.writeBigUInt64LE(128n,56);bytes.writeBigUInt64LE(128n,64);bytes[100]=file.minimumZoom!;bytes[101]=file.maximumZoom!;
        await writeFile(path,bytes);paths.push(path);
      }
      const first=join(root,"first.part"),second=join(root,"second.part");
      await buildPortableV4(plan,paths,first,16*1024**2);await buildPortableV4(plan,paths,second,16*1024**2);
      expect(await readFile(first)).toEqual(await readFile(second));
      const verified=await verifyPortableV4(first);expect(verified.manifest.plan).toEqual(plan);
      const bytes=await readFile(first),offset=bytes.lastIndexOf(Buffer.from("maps/1.pmtiles"))+512;
      bytes[offset+200]^=0xff;await writeFile(second,bytes);
      await expect(verifyPortableV4(second)).rejects.toThrow(/digest/);
      await writeFile(second,Buffer.concat([await readFile(first),Buffer.alloc(512)]));
      await expect(verifyPortableV4(second)).rejects.toThrow(/boundary/);
      await expect(buildPortableV4(plan,paths,join(root,"small.part"),1000)).rejects.toThrow(/bound/);
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
