import {emptyMapLayers,emptyScanCoverage} from "../../../scripts/tests/map-layer-fixture.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, unlink, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import pg from "pg";
import { describe, it, expect } from "vitest";
import { canonicalJson, GeographicSearchSnapshotSchema, RockdevMapCatalogV3Schema } from "@topomare/rockdev-contracts";
import { mapDigest, planNationalMapPack } from "@topomare/rockdev-map-delivery";
import { nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";
import { NationalMapPackWorker } from "../../map-pack-worker/src/national-worker.js";
import { buildPortableV5, verifyPortableV5, digestNationalPackFile } from "../../map-pack-worker/src/portable-v5.js";

const geography=GeographicSearchSnapshotSchema.parse({snapshotId:"isolated-osm",sourceUrl:"https://example.test/portugal.osm.pbf",sourceSha256:"c".repeat(64),
  snapshotAt:"2026-09-13T20:21:20.000Z",license:"ODbL-1.0",attribution:"Isolated test",territories:["MAINLAND","MADEIRA","AZORES"]});
const databaseFile = process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!databaseFile)("restricted national pack publication and expiry recovery", () => {
  it("recovers both sides of rename, rejects changed bytes and retains evidence after expiry and a lost unlink acknowledgement", async () => {
    const url = new URL((await readFile(databaseFile!, "utf8")).trim());
    if (url.hostname !== "127.0.0.1" || url.port !== (process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_PORT ?? "55487") || url.pathname !== "/rockdev") throw new Error("owned isolated database required");
    const owner = new pg.Pool({ connectionString: url.toString(), max: 1 });
    const api = new pg.Pool({ connectionString: url.toString(), options: "-c role=rockdev_api", max: 1 });
    const workerPool = new pg.Pool({ connectionString: url.toString(), options: "-c role=rockdev_map_pack_worker", max: 1 });
    const client = await workerPool.connect();
    const root = await mkdtemp(join(tmpdir(), "national-pack-recovery-"));
    const legacy = RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(new URL("../../../scripts/tests/current-geospatial-fixture.json", import.meta.url), "utf8")).catalog);
    const catalog = nationalMapCatalog(legacy);
    const worker = new NationalMapPackWorker({ databaseUrl: url.toString(), dataRoot: root, archiveRoot: root,
      pmtilesExecutable: "/unused", pollMilliseconds: 1000 });
    try {
      // Retain the exact source required by the map-plan admission guard.
      await owner.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,$3,$4,$5,$6,$7,300,true)`,[geography.snapshotId,geography.sourceUrl,geography.sourceSha256,
        geography.snapshotAt,geography.license,geography.attribution,JSON.stringify({state:"READY",territories:geography.territories,
          counts:{MAINLAND:100,MADEIRA:100,AZORES:100}})]);
      for (const lostAcknowledgement of [false, true]) {
        const id = randomUUID();
        const request = { schemaVersion: 5 as const, requestId: randomUUID(), catalogVersion: catalog.catalogVersion,
          bounds: { west: -8.63, south: 41.14, east: -8.61, north: 41.16 }, maximumZoom: 15, sourceIds: ["portugal-vector"], includeRouting: false,layerIds:[] };
        const plan = planNationalMapPack(catalog, request, id, new Date().toISOString(), geography,emptyMapLayers,emptyScanCoverage);
        await api.query("INSERT INTO rockdev.national_map_pack_requests(id,request_id,actor_user_id,request_sha256,plan,plan_sha256) VALUES($1,$2,$3,$4,$5,$6)",
          [id, request.requestId, randomUUID(), mapDigest(request), JSON.stringify(plan), mapDigest(plan)]);
        await api.query("INSERT INTO rockdev.national_map_pack_work(pack_id,state) VALUES($1,'BUILDING')", [id]);
        // Header-only bytes isolate lifecycle/crash behavior; real PMTiles extraction
        // and decoding are separately exercised by the native selected-pack smoke.
        const part = join(root, `v5-${id}-0.part`), bytes = Buffer.alloc(256, 1);
        bytes.write("PMTiles", 0, 7, "ascii"); bytes[7] = 3;
        bytes.writeBigUInt64LE(127n, 8); bytes.writeBigUInt64LE(1n, 16);
        bytes.writeBigUInt64LE(128n, 56); bytes.writeBigUInt64LE(128n, 64);
        bytes[100] = plan.files[0]!.minimumZoom!; bytes[101] = plan.files[0]!.maximumZoom!;
        await writeFile(part, bytes);
        const file = await digestNationalPackFile(part);
        await client.query("INSERT INTO rockdev.national_map_pack_file_receipts(pack_id,ordinal,sha256,byte_size) VALUES($1,0,$2,$3)", [id, file.sha256, file.byteSize]);
        const staged = join(root, `v5-${id}-bundle.part`);
        const geographicPart=join(root,`v5-${id}-1.part`);
        await writeFile(geographicPart,canonicalJson({schemaVersion:5,contract:"topomare.rockdev.geographic-search-pack.v5",snapshot:geography,bounds:plan.request.bounds,entries:[]}));
        const geographicFile=await digestNationalPackFile(geographicPart);
        await client.query("INSERT INTO rockdev.national_map_pack_file_receipts(pack_id,ordinal,sha256,byte_size) VALUES($1,1,$2,$3)",[id,geographicFile.sha256,geographicFile.byteSize]);
        await buildPortableV5(plan, [part,geographicPart], staged, 16 * 1024 ** 2);
        const verified = await verifyPortableV5(staged), fileName = `rockdev-portugal-${verified.sha256}.rockdev-map-pack`, final = join(root, fileName);
        await client.query(`INSERT INTO rockdev.national_map_pack_publications(pack_id,manifest,manifest_sha256,sha256,byte_size,file_name,recorded_at,expires_at)
          VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()-interval '8 days',clock_timestamp()-interval '1 day')`,
          [id, JSON.stringify(verified.manifest), verified.manifest.manifestSha256, verified.sha256, verified.byteSize, fileName]);
        if (lostAcknowledgement) {
          await writeFile(final, await readFile(staged)); await unlink(staged);
        } else {
          const original = await readFile(staged), changed = Buffer.from(original); changed[changed.length - 1] = 1;
          await writeFile(staged, changed);
          await worker.step(client);
          expect((await client.query("SELECT state,failure_code FROM rockdev.national_map_pack_work WHERE pack_id=$1", [id])).rows[0]).toEqual({ state: "QUEUED", failure_code: "map_build_failed" });
          await writeFile(staged, original);
          await client.query("UPDATE rockdev.national_map_pack_work SET retry_after=clock_timestamp() WHERE pack_id=$1", [id]);
        }
        expect(await worker.step(client)).toBe(true);
        expect((await client.query("SELECT state FROM rockdev.national_map_pack_work WHERE pack_id=$1", [id])).rows[0].state).toBe("READY");
        expect((await verifyPortableV5(final)).sha256).toBe(verified.sha256);
        await expect(access(part)).rejects.toMatchObject({ code: "ENOENT" });
        if (lostAcknowledgement) {
          await client.query("INSERT INTO rockdev.national_map_pack_events(pack_id,event,detail) VALUES($1,'FILE_REMOVAL_AUTHORIZED',$2)",
            [id, JSON.stringify({ fileName, sha256: verified.sha256, byteSize: verified.byteSize })]);
          await unlink(final);
        }
        expect(await worker.step(client)).toBe(true);
        await expect(access(final)).rejects.toMatchObject({ code: "ENOENT" });
        expect((await client.query("SELECT state FROM rockdev.national_map_pack_work WHERE pack_id=$1", [id])).rows[0].state).toBe("EXPIRED");
        const removed = (await client.query("SELECT detail FROM rockdev.national_map_pack_events WHERE pack_id=$1 AND event='FILE_REMOVED' AND detail->>'fileName'=$2", [id, fileName])).rows;
        expect(removed).toHaveLength(1);
        expect(removed[0].detail).toMatchObject({ sha256: verified.sha256, byteSize: verified.byteSize, ...(lostAcknowledgement ? { recoveredMissing: true } : {}) });
        expect((await client.query("SELECT count(*)::int n FROM rockdev.national_map_pack_publications WHERE pack_id=$1", [id])).rows[0].n).toBe(1);
        await expect(client.query("DELETE FROM rockdev.national_map_pack_publications WHERE pack_id=$1", [id])).rejects.toMatchObject({ code: "42501" });
        await expect(client.query("UPDATE rockdev.national_map_pack_work SET state='QUEUED' WHERE pack_id=$1", [id])).rejects.toThrow(/terminal/);
      }
      expect(await worker.step(client)).toBe(false);
    } finally { client.release(); await api.end(); await workerPool.end(); await owner.end(); await rm(root, { recursive: true, force: true }); }
  }, 30000);
});
