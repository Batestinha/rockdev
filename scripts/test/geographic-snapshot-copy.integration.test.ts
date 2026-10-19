import {createHash,randomUUID} from "node:crypto";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {gzipSync,gunzipSync} from "node:zlib";
import pg from "pg";
import {describe,expect,it} from "vitest";
import {GeographicCopyReceiptSchema,exportGeographicSnapshot,installGeographicSnapshot} from "../geographic-snapshot-copy.js";
import {isolatedDatabaseUrl} from '../lib/backend-integration.mjs';

const credential=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const sha=(value:string|Buffer)=>createHash("sha256").update(value).digest("hex");
function source() {
  const sourceSha=sha(randomUUID()),featureSha=sha(randomUUID()),classifierSha=sha(randomUUID());
  const snapshotAt="2026-09-13T20:21:20.000Z",snapshotId=`osm-portugal-2026-09-13-${sourceSha.slice(0,12)}-${featureSha.slice(0,12)}-${classifierSha.slice(0,12)}`;
  const snapshot={snapshotId,sourceUrl:"https://example.test/copy-fixture.pbf",sourceSha256:sourceSha,snapshotAt,
    license:"ODbL-1.0",attribution:"Isolated COPY fixture",territories:["MAINLAND","MADEIRA","AZORES"]};
  return {snapshot,entryCount:300,createdAt:snapshotAt,coverage:{state:"READY",territories:snapshot.territories,
    counts:{MAINLAND:100,MADEIRA:100,AZORES:100},classifierSha256:classifierSha,
    receipt:{schemaVersion:5,contract:"topomare.rockdev.osm-geographic-extraction.v5",sourceUrl:snapshot.sourceUrl,sourceSha256:sourceSha,
      sourceByteSize:123,snapshotAt,license:snapshot.license,attribution:snapshot.attribution,featureSha256:featureSha,featureByteSize:123,
      counts:{points:300,lines:0,areas:2,invalidGeometry:0,oversizedGeometry:0},implementationSha256:"d".repeat(64)}}};
}
const emptyBinding={fileName:"entries.copy.gz",sha256:"a".repeat(64),byteSize:20,payloadSha256:sha(""),payloadByteSize:0};
function receiptFixture() {return {schemaVersion:1,contract:"topomare.rockdev.geographic-copy.v1",format:"POSTGRES_COPY_TEXT_UTF8_GZIP",
  columnContract:"GEOGRAPHIC_ENTRIES_13_EXCLUSIONS_5_EWKB_NDR_V1",source:source(),exportedAt:new Date().toISOString(),postgresVersion:"180001",
  postgisVersion:"3.6.0",implementationSha256:"f".repeat(64),exclusionCounts:{BUILDING:1,PAVED_AREA:0,ROAD_SURFACE:1,ARTIFICIAL_STRUCTURE:0},
  files:{entries:emptyBinding,exclusions:{...emptyBinding,fileName:"exclusions.copy.gz"}}};}

describe("geographic snapshot COPY contract",()=>{
  it("binds classifier, extraction bytes, territory counts and fixed data file names",()=>{
    const raw=receiptFixture();expect(GeographicCopyReceiptSchema.parse(raw).source.entryCount).toBe(300);
    expect(GeographicCopyReceiptSchema.safeParse({...raw,source:{...raw.source,entryCount:301}}).success).toBe(false);
    expect(GeographicCopyReceiptSchema.safeParse({...raw,source:{...raw.source,coverage:{...raw.source.coverage,classifierSha256:"0".repeat(64)}}}).success).toBe(false);
    expect(GeographicCopyReceiptSchema.safeParse({...raw,files:{...raw.files,entries:{...emptyBinding,fileName:"../entries.copy.gz"}}}).success).toBe(false);
    expect(GeographicCopyReceiptSchema.safeParse({...raw,source:{...raw.source,coverage:{...raw.source.coverage,counts:{MAINLAND:200,MADEIRA:100,AZORES:0}}}}).success).toBe(false);
  });
});

// This fixture preserves COPY stream identity: pg.query(CopyStream) must return
// the stream itself, while ordinary SQL transactions become savepoints.
async function database(run:(client:pg.PoolClient,pool:pg.Pool)=>Promise<void>) {
  const url=isolatedDatabaseUrl();
  if((await readFile(credential!,"utf8")).trim()!==url.href)throw new Error("Dedicated COPY fixture database required");
  const actual=new pg.Pool({connectionString:url.toString(),max:1}),client=await actual.connect();let sequence=0;const transactions:string[]=[];
  const scoped={query:(sql:string,values?:unknown[])=>{
    if(typeof sql==="string"&&/^BEGIN(?:\s|$)/u.test(sql)){const point=`copy_test_${++sequence}`;transactions.push(point);return client.query(`SAVEPOINT ${point}`);}
    if(sql==="COMMIT")return client.query(`RELEASE SAVEPOINT ${transactions.pop()!}`);
    if(sql==="ROLLBACK")return client.query(`ROLLBACK TO SAVEPOINT ${transactions.pop()!}`);
    return client.query(sql,values);
  },release:()=>undefined} as unknown as pg.PoolClient;
  try{await client.query("BEGIN");await run(client,{connect:async()=>scoped} as pg.Pool);}
  finally{await client.query("ROLLBACK");client.release();await actual.end();}
}
async function seed(client:pg.PoolClient,metadata:ReturnType<typeof source>) {
  const s=metadata.snapshot;
  await client.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
  await client.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,created_at,active)
    VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,300,$4,true)`,[s.snapshotId,s.sourceUrl,s.sourceSha256,s.snapshotAt,s.license,s.attribution,JSON.stringify(metadata.coverage)]);
  await client.query(`INSERT INTO rockdev.geographic_search_entries(snapshot_id,feature_id,name,normalized_name,aliases,search_text,category,locality,territory,location,bounds,importance,properties)
    SELECT $1,'fixture:'||i,$2::text||i,'sao pedro '||i,ARRAY[$3::text||i],'sao pedro '||i,'locality',NULL,
      CASE WHEN i<100 THEN 'MAINLAND' WHEN i<200 THEN 'MADEIRA' ELSE 'AZORES' END,
      ST_SetSRID(ST_MakePoint(CASE WHEN i<100 THEN -9.09 WHEN i<200 THEN -16.91 ELSE -25.67 END,CASE WHEN i<100 THEN 38.44 WHEN i<200 THEN 32.65 ELSE 37.74 END),4326),
      NULL,0.65,jsonb_build_object('localityRelation','UNKNOWN','counter',i) FROM generate_series(0,299) i`,[s.snapshotId,"São\tPedro\n100% ","Alias\\"]);
  await client.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
    SELECT $1,'exclusion:'||i,CASE WHEN i=0 THEN 'BUILDING' ELSE 'ROAD_SURFACE' END,
      ST_Multi(ST_GeomFromText('POLYGON((-9.1 38.44,-9.09 38.44,-9.09 38.45,-9.1 38.44))',4326)),jsonb_build_object('uncertain',i=1) FROM generate_series(0,1) i`,[s.snapshotId]);
}

describe.skipIf(!credential)("exact geographic COPY PostgreSQL roundtrip",()=>{
  it("exports immutable escaped rows, restores atomically and verifies an identical replay",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-copy-"));
    console.info(JSON.stringify({owner:'geographic-copy-integration',root,removalCondition:'fixture finally'}));
    try {await database(async(client,pool)=>{
      const metadata=source();await client.query("SAVEPOINT before_copy_source");await seed(client,metadata);
      const receipt=await exportGeographicSnapshot(pool,metadata.snapshot.snapshotId,root,"e".repeat(64));
      expect(receipt.source.coverage.counts).toEqual({MAINLAND:100,MADEIRA:100,AZORES:100});
      expect(gunzipSync(await readFile(join(root,receipt.files.entries.fileName))).toString("utf8")).toContain("São\\tPedro\\n100%");
      await client.query("ROLLBACK TO SAVEPOINT before_copy_source");
      expect(await installGeographicSnapshot(pool,root,receipt)).toMatchObject({replayed:false});
      expect(await installGeographicSnapshot(pool,root,receipt)).toMatchObject({replayed:true});
      const rows=await client.query("SELECT name,ST_SRID(location) srid,importance FROM rockdev.geographic_search_entries WHERE snapshot_id=$1 ORDER BY feature_id LIMIT 1",[metadata.snapshot.snapshotId]);
      expect(rows.rows[0]).toMatchObject({name:"São\tPedro\n100% 0",srid:4326});
      const file=join(root,receipt.files.entries.fileName),bytes=await readFile(file);bytes[bytes.length-5]!^=1;await writeFile(file,bytes);
      await expect(installGeographicSnapshot(pool,root,receipt)).rejects.toThrow();
      expect((await client.query("SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active")).rows[0]?.snapshot_id).toBe(metadata.snapshot.snapshotId);
    });}finally{await rm(root,{recursive:true,force:true});}
  },60000);
  it("rejects foreign row IDs and false island counts without activating any partial snapshot",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-copy-reject-"));
    console.info(JSON.stringify({owner:'geographic-copy-integration',root,removalCondition:'fixture finally'}));
    try {await database(async(client,pool)=>{
      const metadata=source();await client.query("SAVEPOINT before_invalid_copy");await seed(client,metadata);
      const receipt=await exportGeographicSnapshot(pool,metadata.snapshot.snapshotId,root,"e".repeat(64));
      await client.query("ROLLBACK TO SAVEPOINT before_invalid_copy");
      const before=(await client.query("SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active")).rows;
      const entries=join(root,receipt.files.entries.fileName),original=gunzipSync(await readFile(entries));
      const payload=Buffer.from(original.toString("utf8").replace(metadata.snapshot.snapshotId,"foreign-snapshot")),compressed=gzipSync(payload);
      await writeFile(entries,compressed);
      const changed={...receipt,files:{...receipt.files,entries:{...receipt.files.entries,sha256:sha(compressed),byteSize:compressed.length,payloadSha256:sha(payload),payloadByteSize:payload.length}}};
      await expect(installGeographicSnapshot(pool,root,changed)).rejects.toThrow(/foreign identities/);
      expect((await client.query("SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active")).rows).toEqual(before);
    });}finally{await rm(root,{recursive:true,force:true});}
  },60000);
});
