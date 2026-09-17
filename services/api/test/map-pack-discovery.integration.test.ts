import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, unlink, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { canonicalJson, GeographicSearchSnapshotSchema, NationalMapPackPlanSchema, RockdevMapCatalogV3Schema } from "@topomare/rockdev-contracts";
import { loadGeographicRegion } from "@topomare/rockdev-map-delivery";
import { NationalMapPackService } from "../src/rockdev/national-map-pack-service.js";
import { nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";
import { NationalMapPackWorker } from "../../map-pack-worker/src/national-worker.js";
import { buildPortableV5, digestNationalPackFile, verifyPortableV5 } from "../../map-pack-worker/src/portable-v5.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const catalog=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8")).catalog));
describe.skipIf(!file)("current map pack SQL boundaries",()=>{
  it("freezes geographic source identity, enforces API ownership, and recovers publication and expiry acknowledgements",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-v4-pack-sql-"));
    try {await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const snapshot=GeographicSearchSnapshotSchema.parse({snapshotId:`isolated-${randomUUID()}`,sourceUrl:"https://example.test/portugal.pbf",sourceSha256:"c".repeat(64),
        snapshotAt:"2026-09-13T20:21:20.000Z",license:"ODbL-1.0",attribution:"Isolated pack fixture",territories:["MAINLAND","MADEIRA","AZORES"]});
      await client.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
      await client.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,$3,$4,$5,$6,$7,300,true)`,[snapshot.snapshotId,snapshot.sourceUrl,snapshot.sourceSha256,snapshot.snapshotAt,snapshot.license,snapshot.attribution,
        JSON.stringify({state:"READY",territories:snapshot.territories,counts:{MAINLAND:100,MADEIRA:100,AZORES:100}})]);
      const service=new NationalMapPackService(pool,catalog),actor=randomUUID();
      const request={schemaVersion:5 as const,layerIds:[],requestId:randomUUID(),catalogVersion:catalog.catalogVersion,bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:14,sourceIds:["portugal-vector"],includeRouting:false};
      await client.query("SET LOCAL ROLE rockdev_api");
      const created=await service.create(actor,request);expect(created.pack.totalFiles).toBe(2);
      expect((await service.create(actor,request)).replayed).toBe(true);
      await expect(service.read(randomUUID(),created.pack.packId)).rejects.toMatchObject({code:"map_pack_not_found"});
      await expect(service.create(actor,{...request,maximumZoom:15})).rejects.toMatchObject({code:"idempotency_conflict"});
      const id=created.pack.packId;
      const plan=NationalMapPackPlanSchema.parse((await client.query("SELECT plan FROM rockdev.national_map_pack_requests WHERE id=$1",[id])).rows[0].plan);
      expect(plan.geographicSearch).toEqual(snapshot);
      await client.query("SET LOCAL ROLE NONE");
      // A later activation must not substitute a source into the queued bundle.
      await client.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE snapshot_id=$1",[snapshot.snapshotId]);
      await client.query("SET LOCAL ROLE rockdev_map_pack_worker");
      const geographic=await loadGeographicRegion(client,plan.request.bounds,plan.geographicSearch);
      expect(geographic.snapshot).toEqual(snapshot);
      await client.query("UPDATE rockdev.national_map_pack_work SET state='BUILDING' WHERE pack_id=$1",[id]);
      const tile=Buffer.alloc(256);tile.write("PMTiles");tile[7]=3;tile.writeBigUInt64LE(127n,8);tile.writeBigUInt64LE(1n,16);
      tile.writeBigUInt64LE(128n,56);tile.writeBigUInt64LE(128n,64);tile[100]=plan.files[0]!.minimumZoom!;tile[101]=plan.files[0]!.maximumZoom!;
      const paths=[join(root,`v5-${id}-0.part`),join(root,`v5-${id}-1.part`)];
      await writeFile(paths[0]!,tile);await writeFile(paths[1]!,canonicalJson(geographic));
      for(const [index,path] of paths.entries()){
        const digest=await digestNationalPackFile(path);
        await client.query("INSERT INTO rockdev.national_map_pack_file_receipts(pack_id,ordinal,sha256,byte_size) VALUES($1,$2,$3,$4)",[id,index,digest.sha256,digest.byteSize]);
      }
      const staged=join(root,`v5-${id}-bundle.part`);await buildPortableV5(plan,paths,staged,16*1024**2);
      const verified=await verifyPortableV5(staged),name=`rockdev-portugal-${verified.sha256}.rockdev-map-pack`,final=join(root,name);
      await client.query(`INSERT INTO rockdev.national_map_pack_publications(pack_id,manifest,manifest_sha256,sha256,byte_size,file_name,recorded_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()-interval '8 days',clock_timestamp()-interval '1 day')`,
        [id,verified.manifest,verified.manifest.manifestSha256,verified.sha256,verified.byteSize,name]);
      const worker=new NationalMapPackWorker({databaseUrl:"postgresql://unused",archiveRoot:root,dataRoot:root,pmtilesExecutable:"/unused",pollMilliseconds:1000});
      await expect(worker.step(client)).resolves.toBe(true);
      expect((await client.query("SELECT state FROM rockdev.national_map_pack_work WHERE pack_id=$1",[id])).rows[0].state).toBe("READY");
      expect((await verifyPortableV5(final)).sha256).toBe(verified.sha256);
      await expect(access(paths[0]!)).rejects.toMatchObject({code:"ENOENT"});
      await client.query("INSERT INTO rockdev.national_map_pack_events(pack_id,event,detail) VALUES($1,'FILE_REMOVAL_AUTHORIZED',$2)",[id,{fileName:name,sha256:verified.sha256,byteSize:verified.byteSize}]);
      await unlink(final);
      await expect(worker.step(client)).resolves.toBe(true);
      expect((await client.query("SELECT state FROM rockdev.national_map_pack_work WHERE pack_id=$1",[id])).rows[0].state).toBe("EXPIRED");
      expect((await client.query("SELECT detail FROM rockdev.national_map_pack_events WHERE pack_id=$1 AND event='FILE_REMOVED' AND detail->>'fileName'=$2",[id,name])).rows)
        .toEqual([{detail:{fileName:name,sha256:verified.sha256,byteSize:verified.byteSize,recoveredMissing:true}}]);
      await expect(worker.step(client)).resolves.toBe(false);
    });}finally{await rm(root,{recursive:true,force:true});}
  },30000);
});
