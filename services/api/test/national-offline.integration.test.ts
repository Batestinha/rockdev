import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,it,expect} from 'vitest';
import {RockdevMapCatalogV3Schema} from '@topomare/rockdev-contracts';
import {nationalMapCatalog} from '../../../scripts/tests/national-map-catalog-fixture.js';
import {RockdevOfflineFieldService} from '../src/rockdev/offline-field-service.js';
import {NationalMapPackService} from '../src/rockdev/national-map-pack-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import type {AccessService} from '../src/access-service.js';

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
const catalog=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(
  new URL('../../../scripts/tests/current-geospatial-fixture.json',import.meta.url),'utf8')).catalog));
describe.skipIf(!file)('national offline PostgreSQL boundaries',()=>{
  it('serves workspace v11 from Rockdev grants and rejects retired map downloads',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID();
      const access={check:async()=>({allowed:true})} as unknown as AccessService;
      const offline=new RockdevOfflineFieldService(pool,access,catalog);
      const packs=new NationalMapPackService(pool,catalog);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-national-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      const workspace=await offline.nationalWorkspaceManifestV11(actor);
      expect(workspace).toMatchObject({schemaVersion:11,contract:'topomare.rockdev.offline.v11',fieldSchemaVersion:'rockdev-field-v7',
        projectId:null,projectVersion:null,projectedPlaces:[],problems:[],fieldRevisions:[]});
      const denied=new RockdevOfflineFieldService(pool,{check:async()=>({allowed:false})} as unknown as AccessService,catalog);
      await expect(denied.nationalWorkspaceManifestV11(actor)).rejects.toMatchObject({code:'permission_denied'});
      const retired={schemaVersion:5 as const,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
        bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:14,
        sourceIds:['portugal-vector'],includeRouting:false,layerIds:[]};
      await expect(packs.create(actor,retired)).rejects.toMatchObject({code:'source_unavailable'});
      expect((await owner.query('SELECT id FROM rockdev.national_map_pack_requests WHERE request_id=$1',[retired.requestId])).rows).toEqual([]);
      await owner.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,'https://example.test/portugal.pbf',$2,'2026-09-13T20:21:20Z','ODbL-1.0','Isolated national offline fixture',$3,300,true)`,
        [`isolated-national-${randomUUID()}`,'c'.repeat(64),JSON.stringify({state:'READY',territories:['MAINLAND','MADEIRA','AZORES'],counts:{MAINLAND:100,MADEIRA:100,AZORES:100}})]);
      await expect(packs.create(actor,retired)).rejects.toMatchObject({code:'source_unavailable'});
      expect((await owner.query('SELECT id FROM rockdev.national_map_pack_requests WHERE request_id=$1',[retired.requestId])).rows).toEqual([]);
    });
  });
});
