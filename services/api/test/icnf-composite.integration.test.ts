import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {installIcnfOverlays} from '../src/rockdev/overlay-registry.js';
import {icnfCatalog,icnfTile,identifyIcnf,refreshIcnfComposite} from '../src/rockdev/icnf-overlay-service.js';
import {requestScanningSourceRefresh,completeScanningSourceRefresh} from '../src/rockdev/scanning-selection-service.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('immutable ICNF union and original memberships',()=>{
  it('deduplicates fill, coincident boundaries and points without losing holes, islands, attributes or source memberships',async()=>{
    await discoveryDatabaseFixture(file!,async(db,pool)=>{
      const actor=randomUUID();await installIcnfOverlays(pool,actor);
      const sources=(await db.query("SELECT id,key FROM rockdev.scanning_source_packages WHERE key=ANY($1) ORDER BY key",[['icnf.rnap','icnf.natura-habitats','icnf.peap-points']])).rows;
      const area={type:'MultiPolygon',coordinates:[[[[-10,38],[-6,38],[-6,42],[-10,42],[-10,38]],[[-9,39],[-8,39],[-8,40],[-9,40],[-9,39]]],[[[-17,32],[-16,32],[-16,33],[-17,33],[-17,32]]]]};
      for(const source of sources){const snapshotId=randomUUID();await requestScanningSourceRefresh(pool,actor,{requestId:snapshotId,sourceId:source.id,expectedRevision:1,reason:'ON_DEMAND'});
        const points=source.key==='icnf.peap-points';
        await completeScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId,sourceVersion:'fixture',acquiredAt:new Date().toISOString(),sha256:'a'.repeat(64),
          acquisition:{kind:'FILE',name:'fixture',byteSize:10,sha256:'a'.repeat(64)},features:[{id:'one',name:source.key,properties:{designation:source.key},geometry:points?{type:'Point',coordinates:[-7,41]}:area},
            ...(points?[{id:'two',name:'Coincident point',properties:{designation:'second'},geometry:{type:'Point',coordinates:[-7,41]}}]:[])]});}
      await db.query('SET LOCAL ROLE rockdev_api');await refreshIcnfComposite(pool);
      const catalog=await icnfCatalog(db),id=catalog.layer.snapshotId!;expect(catalog.sources).toHaveLength(3);expect(catalog.expectedSources).toBe(18);
      const stats=(await db.query(`SELECT kind,ST_AsText(ST_UnaryUnion(ST_Collect(ST_Transform(geometry,4326)))) wkt FROM rockdev.icnf_overlay_parts WHERE release_id=$1 AND zoom_band=16 GROUP BY kind`,[id])).rows;
      expect(stats.find(s=>s.kind==='point')?.wkt).toContain('POINT(');
      const areaValue=(await db.query("SELECT ST_Area(ST_UnaryUnion(ST_Collect(ST_Transform(geometry,4326)))) area FROM rockdev.icnf_overlay_parts WHERE release_id=$1 AND kind='fill' AND zoom_band=16",[id])).rows[0].area;
      expect(areaValue).toBeCloseTo(16,5);
      for(const band of [5,8,11,16]){
        const covered=(await db.query(`SELECT bool_or(ST_Covers(geometry,ST_Transform(ST_SetSRID(ST_MakePoint(-8.5,39.5),4326),3857))) hole,
          bool_or(ST_Covers(geometry,ST_Transform(ST_SetSRID(ST_MakePoint(-16.5,32.5),4326),3857))) island
          FROM rockdev.icnf_overlay_parts WHERE release_id=$1 AND kind='fill' AND zoom_band=$2`,[id,band])).rows[0];
        expect(covered.hole).toBe(false);expect(covered.island).toBe(true);
      }
      expect((await identifyIcnf(db,{coordinate:[-7,41]})).items).toHaveLength(4);
      expect((await identifyIcnf(db,{coordinate:[-8.5,39.5]})).items).toHaveLength(0);
      expect((await identifyIcnf(db,{coordinate:[-16.5,32.5]})).items).toHaveLength(2);
      expect((await icnfTile(db,{releaseId:id,z:0,x:0,y:0})).length).toBeGreaterThan(0);
      for(const z of [6,9,12]){
        const x=Math.floor((-7+180)/360*2**z),y=Math.floor((1-Math.asinh(Math.tan(41*Math.PI/180))/Math.PI)/2*2**z);
        expect((await icnfTile(db,{releaseId:id,z,x,y})).length).toBeGreaterThan(0);
      }
      await refreshIcnfComposite(pool);expect((await icnfCatalog(db)).layer.snapshotId).toBe(id);
      await db.query("UPDATE rockdev.scanning_source_packages SET next_refresh_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[sources[0].id]);
      expect((await icnfCatalog(db)).layer.status).toBe('STALE');
      expect((await identifyIcnf(db,{coordinate:[-7,41]})).status).toBe('STALE');
      await db.query('UPDATE rockdev.overlay_sources SET publication_allowed=false WHERE source_id=$1',[sources[0].id]);
      expect((await icnfCatalog(db)).layer.tiles).toBe(null);
      await expect(icnfTile(db,{releaseId:id,z:0,x:0,y:0})).rejects.toMatchObject({code:'overlay_object_unavailable'});
      await refreshIcnfComposite(pool);expect((await icnfCatalog(db)).sources).toHaveLength(2);
      expect((await db.query('SELECT count(*)::int n FROM rockdev.scanning_selections')).rows[0].n).toBe(0);
    });
  },30000);
  it('upgrades the AICNF adapter once while preserving operator settings',async()=>{
    await discoveryDatabaseFixture(file!,async(db,pool)=>{
      const actor=randomUUID();await installIcnfOverlays(pool,actor);
      const source=(await db.query("SELECT id,adapter_config FROM rockdev.scanning_source_packages WHERE key='icnf.refloa-aicnf'")).rows[0];
      const old={...source.adapter_config,url:source.adapter_config.url.replace('/FeatureServer/','/MapServer/')};
      await db.query('UPDATE rockdev.scanning_source_packages SET adapter_config=$2,enabled=false,refresh_days=60 WHERE id=$1',[source.id,JSON.stringify(old)]);
      await db.query('UPDATE rockdev.overlay_sources SET manifest_version=1 WHERE source_id=$1',[source.id]);
      const before=(await db.query('SELECT revision FROM rockdev.scanning_source_packages WHERE id=$1',[source.id])).rows[0];
      await installIcnfOverlays(pool,actor);await installIcnfOverlays(pool,actor);
      const after=(await db.query('SELECT enabled,refresh_days,revision,adapter_config FROM rockdev.scanning_source_packages WHERE id=$1',[source.id])).rows[0];
      expect(after.enabled).toBe(false);expect(after.refresh_days).toBe(60);expect(Number(after.revision)).toBe(Number(before.revision)+1);
      expect(after.adapter_config.url).toContain('/FeatureServer/1');
    });
  });
});
