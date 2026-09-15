import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type pg from "pg";
import { GeographicOfflineRegionSchema } from "@topomare/rockdev-contracts";
import { importGeographicSearch } from "../../../scripts/import-geographic-search.js";
import { GeographicSearchService } from "../src/rockdev/geographic-search-service.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const sha=(value:string)=>createHash("sha256").update(value).digest("hex");
async function inputFixture(root:string, territories=3) {
  const origins=[[-9.095,38.442,"Sesimbra"],[-16.91,32.65,"Funchal"],[-25.67,37.74,"Ponta Delgada"]] as const;
  const features=origins.slice(0,territories).flatMap(([lng,lat,city],territory)=>Array.from({length:110},(_,index)=>({
    type:"Feature",id:`test-${territory}-${index}`,geometry:{type:"Point",coordinates:[lng+index*.00001,lat]},
    properties:{"@type":"node","@id":String(territory*1000+index+1),
      name:index===0?"São Pedro":index===1?city:territory===0&&index===2?"Praia da Califórnia":index===3?(territory===2?"100％ beach":"100% beach"):`${city} fixture ${index}`,
      ...(index===2?{alt_name:"California Beach"}:{}),place:index===1?"town":"locality"},
  })));
  const body=features.map(feature=>JSON.stringify(feature)).join("\n")+"\n",path=join(root,"features.ndjson");
  await writeFile(path,body);
  return {path,receipt:{schemaVersion:5,contract:"topomare.rockdev.osm-geographic-extraction.v5",sourceUrl:"https://example.test/isolated-osm.pbf",
    sourceSha256:sha(randomUUID()),sourceByteSize:64,snapshotAt:"2026-09-13T20:21:20Z",license:"ODbL-1.0",attribution:"Isolated geographic fixture",
    featureSha256:sha(body),featureByteSize:Buffer.byteLength(body),counts:{points:features.length,lines:0,areas:0,invalidGeometry:0,oversizedGeometry:0},implementationSha256:"b".repeat(64)}};
}

describe.skipIf(!file)("geographic PostgreSQL import and query",()=>{
  it("resumes a committed inactive staging checkpoint without publishing partial results",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-geographic-resume-"));
    try { const fixture=await inputFixture(root);
      await discoveryDatabaseFixture(file!,async(client,pool)=>{
        const previous=(await client.query("SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active")).rows;
        const scoped=await pool.connect();let batches=0;
        const interrupted={connect:async()=>({query:async(sql:string,values?:unknown[])=>{
          if(sql.includes("INSERT INTO rockdev.geographic_import_entries")&&++batches===2)throw new Error("Simulated operator interruption");
          return scoped.query(sql,values);
        },release:()=>undefined})} as unknown as pg.Pool;
        await expect(importGeographicSearch(interrupted,fixture.path,fixture.receipt)).rejects.toThrow(/operator interruption/);
        const retained=(await client.query("SELECT snapshot_id,active,coverage FROM rockdev.geographic_search_snapshots WHERE source_sha256=$1",[fixture.receipt.sourceSha256])).rows[0];
        expect(retained.active).toBe(false);expect(retained.coverage).toMatchObject({state:"IMPORTING",processedFeatures:250,preparedFeatures:250});
        expect(Number((await client.query("SELECT count(*) FROM rockdev.geographic_import_entries WHERE snapshot_id=$1",[retained.snapshot_id])).rows[0].count)).toBe(250);
        expect(Number((await client.query("SELECT count(*) FROM rockdev.geographic_search_entries WHERE snapshot_id=$1",[retained.snapshot_id])).rows[0].count)).toBe(0);
        expect((await client.query("SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active")).rows).toEqual(previous);
        const completed=await importGeographicSearch(pool as pg.Pool,fixture.path,fixture.receipt);
        expect(completed.count).toBe(330);expect(completed.snapshot.snapshotId).toBe(retained.snapshot_id);
        expect(Number((await client.query("SELECT count(*) FROM rockdev.geographic_import_entries WHERE snapshot_id=$1",[retained.snapshot_id])).rows[0].count)).toBe(0);
      });
    }finally{await rm(root,{recursive:true,force:true});}
  },30000);
  it("atomically imports mainland and islands, matches accents/aliases/typos, pages homonyms and freezes offline evidence",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-geographic-query-"));
    try { const fixture=await inputFixture(root);
      await discoveryDatabaseFixture(file!,async(client,pool)=>{
        const imported=await importGeographicSearch(pool as pg.Pool,fixture.path,fixture.receipt);
        expect(imported.counts).toEqual({MAINLAND:110,MADEIRA:110,AZORES:110});
        const calls:unknown[][]=[];
        const service=new GeographicSearchService(pool,{browse:async(...args:unknown[])=>{
          calls.push(args);return {places:[],nextCursor:null} as never;
        }});
        const first=await service.search(randomUUID(),{q:"Sao Pedro",scope:"ALL",kind:"BOULDER",limit:2});
        expect(first.rockdev.state).toBe("READY");expect(first.geographic.state).toBe("READY");
        expect(first.geographic.entries).toHaveLength(2);expect(first.geographic.nextCursor).not.toBeNull();
        expect(calls[0]?.[2]).toMatchObject({kind:"BOULDER",q:"Sao Pedro"});
        const second=await service.search(randomUUID(),{q:"Sao Pedro",scope:"GEOGRAPHIC",geographicCursor:first.geographic.nextCursor,limit:2});
        expect(new Set([...first.geographic.entries,...second.geographic.entries].map(entry=>entry.territory)).size).toBe(3);
        for(const q of ["California Beach","californa","Califórnia"]){
          const result=await service.search(randomUUID(),{q,scope:"GEOGRAPHIC"});
          expect(result.geographic.state).toBe("READY");
          expect(result.geographic.entries.some(entry=>entry.name==="Praia da Califórnia")).toBe(true);
        }
        const literal=await service.search(randomUUID(),{q:"%",scope:"GEOGRAPHIC"});
        expect(literal.geographic.state).toBe("READY");expect(literal.geographic.entries.map(entry=>entry.name).sort()).toEqual(["100% beach","100% beach","100％ beach"].sort());
        expect((await service.search(randomUUID(),{q:"％",scope:"GEOGRAPHIC"})).geographic.entries).toEqual(literal.geographic.entries);
        expect((await service.search(randomUUID(),{q:"_",scope:"GEOGRAPHIC"})).geographic.entries).toEqual([]);
        expect((await service.search(randomUUID(),{q:"",scope:"GEOGRAPHIC"})).geographic).toMatchObject({state:"READY",entries:[],nextCursor:null});
        const cursor=JSON.parse(Buffer.from(first.geographic.nextCursor!,"base64url").toString("utf8"));
        expect(Number.isFinite(cursor.rank)).toBe(true);
        for(const fields of [{rank:null},{featureId:"nonexistent-source-feature"}]){
          const invalidCursor=Buffer.from(JSON.stringify({...cursor,...fields})).toString("base64url");
          expect((await service.search(randomUUID(),{q:"Sao Pedro",scope:"GEOGRAPHIC",geographicCursor:invalidCursor})).geographic.state).toBe("UNAVAILABLE");
        }
        const invalid=await service.search(randomUUID(),{q:"Funchal",scope:"GEOGRAPHIC",geographicCursor:first.geographic.nextCursor});
        expect(invalid.geographic.state).toBe("UNAVAILABLE");expect(invalid.geographic.message).toMatch(/changed/);
        const region=GeographicOfflineRegionSchema.parse(await service.offlineRegion(randomUUID(),{west:-9.096,south:38.44,east:-9.092,north:38.444}));
        expect(region.snapshot.snapshotId).toBe(imported.snapshot.snapshotId);expect(region.entries).toHaveLength(110);
        expect(region.entries.find(entry=>entry.name==="Praia da Califórnia")?.localityRelation).toBe("NEAR");
        await client.query("SAVEPOINT geographic_immutable");
        await expect(client.query("UPDATE rockdev.geographic_search_entries SET name='Changed' WHERE snapshot_id=$1",[imported.snapshot.snapshotId])).rejects.toThrow(/immutable/);
        await client.query("ROLLBACK TO SAVEPOINT geographic_immutable");
      });
    }finally{await rm(root,{recursive:true,force:true});}
  },30000);
  it.each(["missing-islands","changed-bytes"])("does not activate an incomplete or corrupted snapshot: %s",async(reason)=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-geographic-invalid-"));
    try {const fixture=await inputFixture(root,reason==="missing-islands"?1:3);
      if(reason==="changed-bytes")await writeFile(fixture.path,(await readFile(fixture.path,"utf8")).replace("São Pedro","Nao Pedro"));
      await discoveryDatabaseFixture(file!,async(client,pool)=>{
        const previous=(await client.query("SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active")).rows;
        await expect(importGeographicSearch(pool as pg.Pool,fixture.path,fixture.receipt)).rejects.toThrow(reason==="missing-islands"?/coverage/:/digest|bytes/);
        expect((await client.query("SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active")).rows).toEqual(previous);
      });
    }finally{await rm(root,{recursive:true,force:true});}
  },30000);
});
