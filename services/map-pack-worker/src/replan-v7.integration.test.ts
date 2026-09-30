import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,expect,it} from 'vitest';
import {canonicalJson,GeographicSearchSnapshotSchema,MapLayerCatalogSchema,OfflineLnegRegionSchema,
  RockdevMapCatalogV3Schema} from '@topomare/rockdev-contracts';
import {mapDigest,planNationalMapPack} from '@topomare/rockdev-map-delivery';
import {emptyScanCoverage,rasterMapLayers} from '../../../scripts/tests/map-layer-fixture.js';
import {nationalMapCatalog} from '../../../scripts/tests/national-map-catalog-fixture.js';
import {discoveryDatabaseFixture} from '../../api/test/discovery-database-fixture.js';
import {digestNationalPackFile} from './portable-v5.js';
import {NationalMapPackWorker} from './national-worker.js';
const {pendingHeavyWork}=await import(new URL('../../../ops/production/pending-heavy-work.mjs',import.meta.url).href);

const databaseFile=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const legacy=RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(
  new URL('../../../scripts/tests/current-geospatial-fixture.json',import.meta.url),'utf8')).catalog);
describe.skipIf(!databaseFile)('interrupted v7 map download',()=>{
  it('replans v8 using an inactive frozen search snapshot and reuses a verified map file',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-replan-v7-'));
    try{await discoveryDatabaseFixture(databaseFile!,async(client,pool)=>{
      const id=randomUUID(),actor=randomUUID(),requestId=randomUUID(),releaseId=randomUUID();
      const bounds={west:-8.63,south:41.14,east:-8.61,north:41.16};
      const geography=GeographicSearchSnapshotSchema.parse({snapshotId:`replan-${id}`,sourceUrl:'https://example.test/osm.pbf',
        sourceSha256:'c'.repeat(64),snapshotAt:'2026-09-20T00:00:00.000Z',license:'ODbL-1.0',
        attribution:'OpenStreetMap contributors',territories:['MAINLAND','MADEIRA','AZORES']});
      await client.query('UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active');
      await client.query(`INSERT INTO rockdev.geographic_search_snapshots
        (snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,$3,$4,$5,$6,$7,0,true)`,[geography.snapshotId,geography.sourceUrl,geography.sourceSha256,
        geography.snapshotAt,geography.license,geography.attribution,
        JSON.stringify({state:'READY',territories:geography.territories,counts:{MAINLAND:0,MADEIRA:0,AZORES:0}})]);
      const layers=MapLayerCatalogSchema.parse({...rasterMapLayers,layers:rasterMapLayers.layers.map(layer=>
        layer.kind==='GEOLOGY'?{...layer,offlineAllowed:true,delivery:'LIVE',maximumZoom:15}:layer)});
      const packet=OfflineLnegRegionSchema.parse({schemaVersion:2,contract:'topomare.rockdev.offline-geology.v2',
        revision:'7',releaseId,manifestSha256:'d'.repeat(64),bounds,observedAt:'2026-09-20T00:00:00.000Z',features:[],maps:[]});
      const context=Buffer.from(canonicalJson(packet)),contextSha256=createHash('sha256').update(context).digest('hex');
      const oldCatalog={...nationalMapCatalog(legacy),catalogVersion:'replan-before-v7'};
      const currentCatalog={...oldCatalog,catalogVersion:'replan-current-v8'};
      delete currentCatalog.trailRoutingGraph;
      const request={schemaVersion:7 as const,requestId,catalogVersion:oldCatalog.catalogVersion,bounds,
        maximumZoom:14,sourceIds:['portugal-vector'],layerIds:['lneg-geological-sheets'],includeRouting:false};
      const old=planNationalMapPack(oldCatalog,request,id,new Date().toISOString(),geography,layers,emptyScanCoverage,
        {revision:'7',releaseId,manifestSha256:packet.manifestSha256,contextSha256,contextBytes:context.length,assets:[]});
      await client.query(`INSERT INTO rockdev.national_map_pack_requests
        (id,request_id,actor_user_id,request_sha256,plan,plan_sha256) VALUES($1,$2,$3,$4,$5,$6)`,
        [id,requestId,actor,mapDigest(request),JSON.stringify(old),mapDigest(old)]);
      await client.query("INSERT INTO rockdev.national_map_pack_work(pack_id,state) VALUES($1,'BUILDING')",[id]);
      const retained=join(root,`v7-${id}-0.part`),bytes=Buffer.alloc(256,1);
      bytes.write('PMTiles');bytes[7]=3;await writeFile(retained,bytes);
      const digest=await digestNationalPackFile(retained);
      await client.query(`INSERT INTO rockdev.national_map_pack_file_receipts(pack_id,ordinal,sha256,byte_size)
        VALUES($1,0,$2,$3)`,[id,digest.sha256,digest.byteSize]);
      await client.query('UPDATE rockdev.geographic_search_snapshots SET active=false WHERE snapshot_id=$1',[geography.snapshotId]);
      await writeFile(join(root,'catalog.json'),canonicalJson(currentCatalog));
      const worker=new NationalMapPackWorker({databaseUrl:'postgresql://unused',archiveRoot:root,dataRoot:root,
        pmtilesExecutable:'/unused',pollMilliseconds:1000});
      const scoped=await pool.connect();
      await client.query('SET LOCAL ROLE rockdev_map_pack_worker');
      expect(await worker.step(scoped)).toBe(true);
      await client.query('SET LOCAL ROLE NONE');
      const replan=(await client.query('SELECT new_pack_id FROM rockdev.national_map_pack_replans WHERE old_pack_id=$1',[id])).rows[0];
      expect(replan?.new_pack_id).toBeTruthy();
      const successor=replan.new_pack_id as string;
      const next=(await client.query('SELECT plan FROM rockdev.national_map_pack_requests WHERE id=$1',[successor])).rows[0].plan;
      expect(next.schemaVersion).toBe(8);
      expect(next.files.every((file:{kind:string})=>file.kind!=='ROUTING')).toBe(true);
      expect((await client.query('SELECT state FROM rockdev.national_map_pack_work WHERE pack_id=$1',[id])).rows[0].state).toBe('FAILED');
      // Exercise the real scheduler SQL against the successor, with its legacy
      // predecessor terminal. The native worker cannot be admitted without it.
      const pending=await pendingHeavyWork(pool,{dgtEnabled:false,discoveryEnabled:false});
      expect(pending['rockdev-map-pack'].foreground.queued).toBe(1);
      await client.query('SET LOCAL ROLE rockdev_map_pack_worker');
      expect(await worker.step(scoped)).toBe(true);
      await client.query('SET LOCAL ROLE NONE');
      const reused=join(root,`v8-${successor}-0.part`);
      expect((await stat(reused)).ino).toBe((await stat(retained)).ino);
      expect((await client.query(`SELECT sha256 FROM rockdev.national_map_pack_file_receipts
        WHERE pack_id=$1 AND ordinal=0`,[successor])).rows[0].sha256).toBe(digest.sha256);
    });}finally{await rm(root,{recursive:true,force:true});}
  },30000);
});
