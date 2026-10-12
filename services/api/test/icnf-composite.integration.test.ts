import {landSnapshotFixture,rectangle} from './land-snapshot-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {installIcnfOverlays} from '../src/rockdev/overlay-registry.js';
import {icnfCatalog,icnfTile,identifyIcnf,refreshIcnfComposite} from '../src/rockdev/icnf-overlay-service.js';
import {requestScanningSourceRefresh,completeScanningSourceRefresh} from '../src/rockdev/scanning-selection-service.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('immutable ICNF union and original memberships',()=>{
  it('excludes PROF, sea and inland water in every band while retaining terrestrial holes, islets and original records',async()=>{
    await discoveryDatabaseFixture(file!,async(db,pool)=>{
      const actor=randomUUID();await installIcnfOverlays(pool,actor);
      const sources=(await db.query("SELECT id,key FROM rockdev.scanning_source_packages WHERE key=ANY($1) ORDER BY key",[['icnf.rnap','icnf.natura-habitats','icnf.peap-points','icnf.prof-regions']])).rows;
      const land=await landSnapshotFixture(db);try{
      const boundary=randomUUID();
      await db.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_Collect(ST_MakeEnvelope(-9.09,38.4,-9.02,38.48,4326),ST_MakeEnvelope(-9.115,38.43,-9.105,38.44,4326))),$2,$2,$3,clock_timestamp())`,[boundary,discoveryDigest(boundary),actor]);
      const area={type:'MultiPolygon',coordinates:[[
        ...rectangle(-9.1,38.4,-9.02,38.48).coordinates,...rectangle(-9.07,38.43,-9.06,38.44).coordinates],rectangle(-9.115,38.43,-9.105,38.44).coordinates]};
      for(const source of sources){const snapshotId=randomUUID();await requestScanningSourceRefresh(pool,actor,{requestId:snapshotId,sourceId:source.id,expectedRevision:1,reason:'ON_DEMAND'});
        const points=source.key==='icnf.peap-points';
        await completeScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId,sourceVersion:'fixture',acquiredAt:new Date().toISOString(),sha256:'a'.repeat(64),
          acquisition:{kind:'FILE',name:'fixture',byteSize:10,sha256:'a'.repeat(64)},features:[{id:'one',name:source.key,properties:{designation:source.key},geometry:points?{type:'Point',coordinates:[-9.05,38.46]}:source.key==='icnf.prof-regions'?rectangle(-9.07,38.43,-9.06,38.44):area},
            ...(points?[{id:'two',name:'Coincident point',properties:{designation:'second'},geometry:{type:'Point',coordinates:[-9.05,38.46]}},{id:'sea',name:'Sea point',properties:{},geometry:{type:'Point',coordinates:[-9.095,38.42]}},{id:'water',name:'Lake point',properties:{},geometry:{type:'Point',coordinates:[-9.035,38.41]}}]:[])]});}
      await db.query('SET LOCAL ROLE rockdev_api');await refreshIcnfComposite(pool);
      const catalog=await icnfCatalog(db),id=catalog.layer.snapshotId!;expect(catalog.sources).toHaveLength(3);expect(catalog.expectedSources).toBe(15);
      const stats=(await db.query(`SELECT kind,ST_AsText(ST_UnaryUnion(ST_Collect(ST_Transform(geometry,4326)))) wkt FROM rockdev.icnf_overlay_parts WHERE release_id=$1 AND zoom_band=16 GROUP BY kind`,[id])).rows;
      expect(stats.find(s=>s.kind==='point')?.wkt).toContain('POINT(');
      const areaValue=(await db.query("SELECT ST_Area(ST_UnaryUnion(ST_Collect(ST_Transform(geometry,4326)))) area FROM rockdev.icnf_overlay_parts WHERE release_id=$1 AND kind='fill' AND zoom_band=16",[id])).rows[0].area;
      expect(areaValue).toBeCloseTo(.00545,8);
      for(const band of [5,8,11,16]){
        const covered=(await db.query(`SELECT bool_or(ST_Covers(geometry,ST_Transform(ST_SetSRID(ST_MakePoint(-9.065,38.435),4326),3857))) hole,
          bool_or(ST_Covers(geometry,ST_Transform(ST_SetSRID(ST_MakePoint(-9.11,38.435),4326),3857))) island
          FROM rockdev.icnf_overlay_parts WHERE release_id=$1 AND kind='fill' AND zoom_band=$2`,[id,band])).rows[0];
        expect(covered.hole).toBe(false);expect(covered.island).toBe(true);
      }
      expect((await identifyIcnf(db,{coordinate:[-9.05,38.46]})).items).toHaveLength(4);
      expect((await identifyIcnf(db,{coordinate:[-9.065,38.435]})).items).toHaveLength(0);
      expect((await identifyIcnf(db,{coordinate:[-9.11,38.435]})).items).toHaveLength(2);
      expect((await icnfTile(db,{releaseId:id,z:0,x:0,y:0})).length).toBeGreaterThan(0);
      for(const z of [6,9,12]){
        const x=Math.floor((-9.05+180)/360*2**z),y=Math.floor((1-Math.asinh(Math.tan(38.46*Math.PI/180))/Math.PI)/2*2**z);
        expect((await icnfTile(db,{releaseId:id,z,x,y})).length).toBeGreaterThan(0);
      }
      expect(catalog.processingVersion).toBe(2);expect(catalog.sources.some(s=>s.key.startsWith('icnf.prof-'))).toBe(false);
      for(const coordinate of [[-9.095,38.42],[-9.035,38.41]])expect((await identifyIcnf(db,{coordinate})).items).toEqual([]);
      for(const band of [5,8,11,16]){
        const outside=(await db.query(`WITH mask AS(SELECT ST_Difference(ST_UnaryUnion(ST_Collect(geometry) FILTER(WHERE kind='land')),
          ST_UnaryUnion(ST_Collect(geometry) FILTER(WHERE kind='water'))) g FROM rockdev.icnf_terrestrial_mask_parts),
          parts AS(SELECT kind,ST_Difference(p.geometry,mask.g) g FROM rockdev.icnf_overlay_parts p,mask WHERE release_id=$1 AND zoom_band=$2)
          SELECT bool_and(ST_IsEmpty(g) OR ST_Area(g)<.000001 AND ST_Length(g)<.000001) clean FROM parts`,[id,band])).rows[0];
        expect(outside.clean).toBe(true);
      }
      expect((await db.query('SELECT count(*)::int n FROM rockdev.scanning_source_features WHERE snapshot_id IN(SELECT active_snapshot_id FROM rockdev.scanning_source_packages WHERE id=ANY($1))',[sources.map(s=>s.id)])).rows[0].n).toBe(7);
      await refreshIcnfComposite(pool);expect((await icnfCatalog(db)).layer.snapshotId).toBe(id);
      await db.query("UPDATE rockdev.scanning_source_packages SET next_refresh_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[sources[0].id]);
      expect((await icnfCatalog(db)).layer.status).toBe('STALE');
      expect((await identifyIcnf(db,{coordinate:[-9.05,38.46]})).status).toBe('STALE');
      await db.query('UPDATE rockdev.overlay_sources SET publication_allowed=false WHERE source_id=$1',[sources[0].id]);
      expect((await icnfCatalog(db)).layer.tiles).toBe(null);
      await expect(icnfTile(db,{releaseId:id,z:0,x:0,y:0})).rejects.toMatchObject({code:'overlay_object_unavailable'});
      await refreshIcnfComposite(pool);expect((await icnfCatalog(db)).sources).toHaveLength(2);
      expect((await db.query('SELECT count(*)::int n FROM rockdev.scanning_selections')).rows[0].n).toBe(0);
      }finally{await land.cleanup();}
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
