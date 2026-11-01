import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile, unlink, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { canonicalJson, GeographicSearchSnapshotSchema, NationalMapPackPlanSchema, RockdevMapCatalogV3Schema } from "@topomare/rockdev-contracts";
import { loadGeographicRegion } from "@topomare/rockdev-map-delivery";
import { NationalMapPackService } from "../src/rockdev/national-map-pack-service.js";
import { nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";
import { NationalMapPackWorker } from "../../map-pack-worker/src/national-worker.js";
import { RetiredMapPackRetention } from "../../map-pack-worker/src/retired-map-pack-retention.js";
import { buildPortableV5, digestNationalPackFile, verifyPortableV5 } from "../../map-pack-worker/src/portable-v5.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";
import { lnegCoverage } from "../src/rockdev/lneg-ogc-coverage.js";
import { PublishedGeologyService } from "../src/rockdev/published-geology-service.js";
import { MapLayerService } from "../src/rockdev/map-layer-service.js";
import { MapLayerCatalogSchema } from '@topomare/rockdev-contracts';
import { rasterMapLayers } from '../../../scripts/tests/map-layer-fixture.js';
import {authoringNetworkFixture} from '../../../apps/rockdev-web/test/approach-network-fixture.js';
import {ApproachNetworkService} from '../src/rockdev/approach-network-service.js';
import {mapDigest} from '@topomare/rockdev-map-delivery';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const {trailRoutingGraph:retiredGraph,...catalog}=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(
  JSON.parse(await readFile(new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8")).catalog));
void retiredGraph;
describe.skipIf(!file)("current map pack SQL boundaries",()=>{
  it("freezes geographic source identity, enforces API ownership, and recovers publication and expiry acknowledgements",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-v4-pack-sql-"));
    const archiveRoot=await mkdtemp(join(tmpdir(),"rockdev-v9-network-source-"));
    const coverage=vi.spyOn(lnegCoverage,"forBounds").mockResolvedValue({observedAt:"2026-09-13T20:21:20.000Z",features:[]});
    const geologyRelease=randomUUID();
    const geological=vi.spyOn(PublishedGeologyService.prototype,'read').mockImplementation(async (work:any)=>
      work({forBounds:async()=>({observedAt:'2026-09-13T20:21:20.000Z',features:[]})},
        {revision:'1',packet:{id:geologyRelease,manifestSha256:'d'.repeat(64)}}));
    const layers=vi.spyOn(MapLayerService.prototype,'catalog').mockResolvedValue(MapLayerCatalogSchema.parse({
      ...rasterMapLayers,layers:rasterMapLayers.layers.filter(layer=>layer.kind==='GEOLOGY').map(layer=>({
        ...layer,revision:'1',offlineAllowed:true,delivery:'LIVE',maximumZoom:15}))}));
    try {await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const snapshot=GeographicSearchSnapshotSchema.parse({snapshotId:`isolated-${randomUUID()}`,sourceUrl:"https://example.test/portugal.pbf",sourceSha256:"c".repeat(64),
        snapshotAt:"2026-09-13T20:21:20.000Z",license:"ODbL-1.0",attribution:"Isolated pack fixture",territories:["MAINLAND","MADEIRA","AZORES"]});
      await client.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
      await client.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,$3,$4,$5,$6,$7,300,true)`,[snapshot.snapshotId,snapshot.sourceUrl,snapshot.sourceSha256,snapshot.snapshotAt,snapshot.license,snapshot.attribution,
        JSON.stringify({state:"READY",territories:snapshot.territories,counts:{MAINLAND:100,MADEIRA:100,AZORES:100}})]);
      const release=randomUUID();
      await client.query("INSERT INTO rockdev.lneg_raster_releases(id,manifest_sha256,manifest) VALUES($1,$2,'{}')",[release,"d".repeat(64)]);
      await client.query("UPDATE rockdev.lneg_raster_control SET release_id=$1,activated_at=clock_timestamp() WHERE singleton",[release]);
      const service=new NationalMapPackService(pool,catalog),actor=randomUUID();
      const request={schemaVersion:8 as const,layerIds:["lneg-geological-sheets"],requestId:randomUUID(),catalogVersion:catalog.catalogVersion,bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:14,sourceIds:["portugal-vector"]};
      await client.query("SET LOCAL ROLE rockdev_api");
      await expect(service.create(actor,{...request,schemaVersion:5,includeRouting:false,layerIds:[]})).rejects.toMatchObject({code:"source_unavailable"});
      const created=await service.create(actor,request);expect(created.pack.totalFiles).toBe(5);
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
      const geology=(await client.query("SELECT packet FROM rockdev.national_map_pack_geology WHERE pack_id=$1",[id])).rows[0].packet;
      const paths=[];
      for(const [index,file] of plan.files.entries()){
        const path=join(root,`v8-${id}-${index}.part`);paths.push(path);
        if(file.kind==='GEOGRAPHIC_SEARCH')await writeFile(path,canonicalJson(geographic));
        else if(file.kind==='GEOLOGY_CONTEXT')await writeFile(path,canonicalJson(geology));
        else if(['PMTILES','DERIVED_RASTER','DERIVED_VALUES','GEOLOGY_USAGE'].includes(file.kind)){
          const tile=Buffer.alloc(256);tile.write("PMTiles");tile[7]=3;tile.writeBigUInt64LE(127n,8);tile.writeBigUInt64LE(1n,16);
          tile.writeBigUInt64LE(128n,56);tile.writeBigUInt64LE(128n,64);tile[100]=file.minimumZoom!;tile[101]=file.maximumZoom!;
          await writeFile(path,tile);
        } else throw Error(`Unexpected fixture file ${file.kind}`);
      }
      for(const [index,path] of paths.entries()){
        const digest=await digestNationalPackFile(path);
        await client.query("INSERT INTO rockdev.national_map_pack_file_receipts(pack_id,ordinal,sha256,byte_size) VALUES($1,$2,$3,$4)",[id,index,digest.sha256,digest.byteSize]);
      }
      const staged=join(root,`v8-${id}-bundle.part`);await buildPortableV5(plan,paths,staged,16*1024**2);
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
      await client.query('SET LOCAL ROLE NONE');
      const network=authoringNetworkFixture();
      await client.query('INSERT INTO rockdev.approach_network_releases(release_id,manifest_sha256,manifest) VALUES($1,$2,$3)',
        [network.manifest.releaseId,network.selection.binding.manifestSha256,network.manifest]);
      await client.query('UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp(),network_release_id=$1 WHERE singleton',[network.manifest.releaseId]);
      await client.query('UPDATE rockdev.geographic_search_snapshots SET active=true WHERE snapshot_id=$1',[snapshot.snapshotId]);
      await client.query('SET LOCAL ROLE rockdev_api');
      const sharedPacks=new NationalMapPackService(pool,catalog,new ApproachNetworkService(pool,root));
      const next={...request,schemaVersion:10 as const,requestId:randomUUID(),savedSectorIds:[],
        bounds:{west:-9.09,south:38.44,east:-9.08,north:38.45}};
      const packed=await sharedPacks.create(actor,next);
      const {pendingHeavyWork}=await import(new URL('../../../ops/production/pending-heavy-work.mjs',import.meta.url).href);
      const admission=await pendingHeavyWork(client,{dgtEnabled:false,discoveryEnabled:false,dgt:{},discovery:{}});
      expect(admission['rockdev-map-pack'].foreground.queued).toBe(1);
      const frozen=NationalMapPackPlanSchema.parse((await client.query('SELECT plan FROM rockdev.national_map_pack_requests WHERE id=$1',[packed.pack.packId])).rows[0].plan);
      expect(frozen.approachNetworks).toEqual([network.selection]);
      expect(frozen.savedSectorContext).toEqual({workspaceContract:'topomare.rockdev.offline.v14',sectorIds:[]});
      expect(frozen.files.filter(f=>f.kind.startsWith('APPROACH_NETWORK_'))).toHaveLength(2);
      expect(frozen.files.some(f=>f.kind==='ROUTING')).toBe(false);
      expect((await client.query(`SELECT release_id,reference_id,actor_user_id FROM rockdev.approach_network_references
        WHERE reference_kind='MAP_PACK' AND reference_id=$1`,[packed.pack.packId])).rows)
        .toEqual([{release_id:network.manifest.releaseId,reference_id:packed.pack.packId,actor_user_id:actor}]);
      expect((await sharedPacks.create(actor,next)).replayed).toBe(true);
      const forged=structuredClone(frozen);forged.packId=randomUUID();forged.request.requestId=randomUUID();
      forged.approachNetworks![0]!.binding.manifestSha256='f'.repeat(64);
      await client.query('SAVEPOINT forged_network');
      await expect(client.query(`INSERT INTO rockdev.national_map_pack_requests(id,request_id,actor_user_id,request_sha256,plan,plan_sha256)
        VALUES($1,$2,$3,$4,$5,$6)`,[forged.packId,forged.request.requestId,actor,mapDigest(forged.request),forged,mapDigest(forged)]))
        .rejects.toThrow(/immutable registered source/);
      await client.query('ROLLBACK TO SAVEPOINT forged_network');
      await client.query('SET LOCAL ROLE rockdev_map_pack_worker');
      // Resume a v10 bundle from verified map checkpoints and build its frozen
      // network files through the actual worker. The replayed plan must retain
      // those source bindings before assembly, publication, and cleanup.
      await mkdir(join(archiveRoot,'approach-network',network.manifest.releaseId),{recursive:true});
      await writeFile(join(archiveRoot,network.manifest.shards[0]!.path),network.bytes);
      const frozenGeography=await loadGeographicRegion(client,frozen.request.bounds,frozen.geographicSearch);
      const frozenGeology=(await client.query('SELECT packet FROM rockdev.national_map_pack_geology WHERE pack_id=$1',[packed.pack.packId])).rows[0].packet;
      for(const [index,file] of frozen.files.entries()){
        if(file.kind.startsWith('APPROACH_NETWORK_'))continue;
        const path=join(root,`v10-${packed.pack.packId}-${index}.part`);
        if(file.kind==='GEOGRAPHIC_SEARCH')await writeFile(path,canonicalJson(frozenGeography));
        else if(file.kind==='GEOLOGY_CONTEXT')await writeFile(path,canonicalJson(frozenGeology));
        else if(['PMTILES','DERIVED_RASTER','DERIVED_VALUES','GEOLOGY_USAGE'].includes(file.kind)){
          const tile=Buffer.alloc(256);tile.write('PMTiles');tile[7]=3;tile.writeBigUInt64LE(127n,8);tile.writeBigUInt64LE(1n,16);
          tile.writeBigUInt64LE(128n,56);tile.writeBigUInt64LE(128n,64);tile[100]=file.minimumZoom!;tile[101]=file.maximumZoom!;
          await writeFile(path,tile);
        }else throw Error(`Unexpected fixture file ${file.kind}`);
        const digest=await digestNationalPackFile(path);
        await client.query('INSERT INTO rockdev.national_map_pack_file_receipts(pack_id,ordinal,sha256,byte_size) VALUES($1,$2,$3,$4)',
          [packed.pack.packId,index,digest.sha256,digest.byteSize]);
      }
      const networkWorker=new NationalMapPackWorker({databaseUrl:'postgresql://unused',archiveRoot,dataRoot:root,pmtilesExecutable:'/unused',pollMilliseconds:1000,diskReserveFraction:0});
      for(let step=0;step<4;step++)await expect(networkWorker.step(client)).resolves.toBe(true);
      expect((await client.query('SELECT state,failure_code FROM rockdev.national_map_pack_work WHERE pack_id=$1',[packed.pack.packId])).rows)
        .toEqual([{state:'READY',failure_code:null}]);
      const published=(await client.query('SELECT file_name FROM rockdev.national_map_pack_publications WHERE pack_id=$1',[packed.pack.packId])).rows[0];
      const verifiedNetworkPack=await verifyPortableV5(join(root,published.file_name));
      expect(verifiedNetworkPack.manifest.schemaVersion).toBe(10);
      expect(verifiedNetworkPack.manifest.plan.approachNetworks).toEqual([network.selection]);
      expect(verifiedNetworkPack.manifest.files.filter(f=>f.kind.startsWith('APPROACH_NETWORK_')).map(f=>f.sha256))
        .toEqual(frozen.files.filter(f=>f.kind.startsWith('APPROACH_NETWORK_')).map(f=>f.sourceSha256));
      await client.query('SET LOCAL ROLE rockdev_api');
      const failedPack=await sharedPacks.create(actor,{...next,requestId:randomUUID()});
      await client.query('SET LOCAL ROLE rockdev_map_pack_worker');
      await client.query("UPDATE rockdev.national_map_pack_work SET state='FAILED',failure_code='test_failure' WHERE pack_id=$1",[failedPack.pack.packId]);
      // A current v10 failure uses the current worker's retention path. Treating
      // it as retired v3/v4 staging would reject it as an unknown version.
      const retention=new RetiredMapPackRetention({dataRoot:root});
      await expect(retention.runOnce(client)).resolves.toBe(false);
    });}finally{layers.mockRestore();geological.mockRestore();coverage.mockRestore();await rm(root,{recursive:true,force:true});await rm(archiveRoot,{recursive:true,force:true});}
  },30000);
});
