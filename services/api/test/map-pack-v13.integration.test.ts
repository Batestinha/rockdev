import {authorityRouteFixture} from '../../../scripts/tests/authority-route-fixture.js';
import {RockdevMapCatalogV6Schema,NationalMapPackPlanSchema} from '@topomare/rockdev-contracts';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {RockdevMapCatalogV3Schema,GeographicSearchSnapshotSchema} from '@topomare/rockdev-contracts';
import {mapDigest,planNationalMapPack} from '@topomare/rockdev-map-delivery';
import {MapLayerService} from '../src/rockdev/map-layer-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {publishedImageryFixture} from './published-imagery-fixture.js';
import {nationalMapCatalog} from '../../../scripts/tests/national-map-catalog-fixture.js';
import {emptyMapLayers,emptyScanCoverage,rasterMapLayers} from '../../../scripts/tests/map-layer-fixture.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const {trailRoutingGraph:retiredGraph,...oldCatalog}=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(
  await readFile(new URL('../../../scripts/tests/current-geospatial-fixture.json',import.meta.url),'utf8')).catalog));
void retiredGraph;
const catalog=RockdevMapCatalogV6Schema.parse({...oldCatalog,schemaVersion:6,contract:'topomare.rockdev.map-catalog.v6',navigationEnabled:false,navigationDatasets:[],sources:[...oldCatalog.sources,authorityRouteFixture().source]});
describe.skipIf(!file)('version 13 authority routes and existing imagery SQL boundary',()=>{
  it('admits standalone packs, freezes RGB rights and source facts, and rejects missing provenance',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const parent=await publishedImageryFixture(c),actor=randomUUID();
      const releaseId=randomUUID(),manifestSha256='e'.repeat(64);
      await c.query("INSERT INTO rockdev.lneg_raster_releases(id,manifest_sha256,manifest) VALUES($1,$2,'{}')",[releaseId,manifestSha256]);
      await c.query('UPDATE rockdev.lneg_raster_control SET release_id=$1,activated_at=clock_timestamp() WHERE singleton',[releaseId]);
      const snapshot=GeographicSearchSnapshotSchema.parse({snapshotId:`v11-${randomUUID()}`,sourceUrl:'https://fixture.invalid/portugal.osm.pbf',
        sourceSha256:'d'.repeat(64),snapshotAt:'2026-09-13T20:21:20.000Z',license:'ODbL-1.0',attribution:'Fixture',territories:['MAINLAND','MADEIRA','AZORES']});
      await c.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,$3,$4,$5,$6,$7,300,true)`,[snapshot.snapshotId,snapshot.sourceUrl,snapshot.sourceSha256,snapshot.snapshotAt,snapshot.license,snapshot.attribution,
        {state:'READY',territories:snapshot.territories,counts:{MAINLAND:100,MADEIRA:100,AZORES:100}}]);
      await c.query('SET LOCAL ROLE rockdev_api');
      const bounds={west:-8.63,south:41.14,east:-8.61,north:41.16};
      const imagery=await new MapLayerService(pool).freezeImagery(bounds,parent.revision,true);
      const request={schemaVersion:13 as const,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,bounds,maximumZoom:14,
        sourceIds:['portugal-vector','ortofotos'],layerIds:['lneg-geological-sheets'],savedSectorIds:[],mapRevision:parent.revision,
        presentation:{basemap:'PLAIN' as const,imageryPolicy:'resolution-first-v1' as const,localPublicationRevision:parent.revision}};
      const layers={...emptyMapLayers,revision:parent.revision,layers:rasterMapLayers.layers.filter(l=>l.kind==='GEOLOGY')
        .map(l=>({...l,revision:'1',offlineAllowed:true}))};
      const plan=planNationalMapPack(catalog,request,randomUUID(),new Date().toISOString(),snapshot,layers,emptyScanCoverage,
        {revision:'1',releaseId,manifestSha256,contextSha256:'f'.repeat(64),contextBytes:500,assets:[]},undefined,imagery);
      const insert=async(value:typeof plan)=>c.query(`INSERT INTO rockdev.national_map_pack_requests(id,request_id,actor_user_id,request_sha256,plan,plan_sha256)
        VALUES($1,$2,$3,$4,$5,$6)`,[value.packId,value.request.requestId,actor,mapDigest(value.request),value,mapDigest(value)]);
      expect(plan.files.filter(f=>f.kind==='AUTHORITY_ROUTE_EVIDENCE')).toHaveLength(1);
      expect(()=>NationalMapPackPlanSchema.parse({...plan,files:plan.files.filter(f=>f.kind!=='AUTHORITY_ROUTE_EVIDENCE')})).toThrow();
      await insert(plan);
      expect(plan.approachNetworks??[]).toEqual([]);
      expect(plan.files.filter(f=>f.kind==='IMAGERY_PROVENANCE')).toHaveLength(1);
      const altered=()=>({...plan,packId:randomUUID(),request:{...request,requestId:randomUUID()}});
      for(const variant of ['missing-evidence','wrong-evidence','missing-proof','wrong-date','wrong-rights','future-publication'] as const){
        const changed=altered();
        if(variant==='missing-evidence')changed.files=changed.files.filter(f=>f.kind!=='AUTHORITY_ROUTE_EVIDENCE');
        else if(variant==='wrong-evidence')changed.files=changed.files.map(f=>f.kind==='AUTHORITY_ROUTE_EVIDENCE'?{...f,sourceSha256:'0'.repeat(64)}:f);
        else if(variant==='missing-proof')changed.files=changed.files.filter(f=>f.kind!=='IMAGERY_PROVENANCE');
        else changed.imagery={...imagery,publications:imagery.publications.map(p=>variant==='wrong-date'?{...p,source:{...p.source,acquiredAt:'2026-01-01T00:00:00.000Z'}}:
          variant==='wrong-rights'?{...p,source:{...p.source,license:'analysis-only'}}:{...p,revision:'99999999'})};
        await c.query('SAVEPOINT invalid_pack');
        await expect(insert(changed)).rejects.toThrow();
        await c.query('ROLLBACK TO SAVEPOINT invalid_pack');
      }
      expect((await c.query('SELECT count(*)::int n FROM rockdev.national_map_pack_requests')).rows[0]!.n).toBe(1);
    });
  });
});
