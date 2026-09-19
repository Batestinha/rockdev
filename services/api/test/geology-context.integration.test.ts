import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {GeologyContextService} from '../src/rockdev/geology-context-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('point geology against PostGIS',()=>{
  it('uses the finest source, reports a shared boundary, falls back by scale, and handles missing coverage',async()=>{
    await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const fine=randomUUID(),coarse=randomUUID(),sha='a'.repeat(64);
      for(const [id,scale] of [[fine,50_000],[coarse,1_000_000]] as const)
        await client.query(`INSERT INTO rockdev.geology_snapshots
          (snapshot_id,source_id,source_version,source_sha256,metadata,active)
          VALUES($1,$1,'point-context-fixture',$2,$3::jsonb,true)`,[id,sha,JSON.stringify({scaleDenominator:scale})]);
      for(const [unit,id,bounds] of [
        ['west',fine,[-99.2,-.1,-99, .1]],
        ['east',fine,[-99,-.1,-98.8,.1]],
        ['coarse',coarse,[-99.4,-.2,-98.6,.2]],
      ] as const)
        await client.query(`INSERT INTO rockdev.geology_units(snapshot_id,unit_id,geometry,properties)
          VALUES($1,$2,ST_Multi(ST_MakeEnvelope($3,$4,$5,$6,4326)),$7::jsonb)`,
          [id,unit,...bounds,JSON.stringify({normalized:{unitName:unit,representativeLithology:'granite'},
            original:{'geUnit.representativeAge_label':'Carboniferous'}})]);
      const result=await new GeologyContextService(pool).atPoints({coordinates:[[-99.1,0],[-99,0],[-99.3,0],[-97,0]]});
      expect(result.samples).toMatchObject([
        {status:'MAPPED',degradedFallback:false,boundaryUncertain:false,units:[{unitId:'west',name:'west',age:'Carboniferous',scaleDenominator:50_000}]},
        {status:'AMBIGUOUS',degradedFallback:false,boundaryUncertain:true,units:[{unitId:'east'},{unitId:'west'}]},
        {status:'MAPPED',degradedFallback:true,units:[{unitId:'coarse',scaleDenominator:1_000_000}]},
        {status:'MISSING',units:[]},
      ]);
    });
  },30_000);
});
