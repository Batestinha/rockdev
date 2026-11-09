import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {describe,expect,it} from 'vitest';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {queueHumanFindSources} from '../src/rockdev/discovery-human-finds.js';
import {reconcileDiscoveryScans} from '../src/rockdev/discovery-scan-reconciliation.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {queueNativeFixture} from './native-scanner-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const point=async(c:PoolClient,x:number,y:number)=>
  (await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),3763),4326))::jsonb g',[x,y])).rows[0].g;
const cellScans=async(c:PoolClient,manifest:string)=>(await c.query<{id:string;state:string;failure_code:string|null;human:boolean}>(
  `SELECT id,state,failure_code,payload->'configuration' ? 'humanFindBoulderId' human FROM rockdev.discovery_jobs
    WHERE kind='SCAN' AND payload#>>'{terrain,sourceManifestSha256}'=$1 ORDER BY queued_at,id`,[manifest])).rows;

describe.skipIf(!file)('human finds share one scan per cell',()=>{
  it('links every boulder found in a selected cell to that cell\'s single scan and cancels legacy duplicates',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),{jobs,registered}=await queueNativeFixture(c,pool,service);
      expect(jobs).toHaveLength(1);
      const actor=randomUUID(),sha=discoveryDigest(randomUUID());
      if(!(await c.query('SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2')).rowCount)
        await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-fixture',$2)",[sha,actor]);
      const places=new RockdevPlaceService(pool,{check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:actor})} as never);
      const boulders=[];
      for(const [x,y] of [[120,140],[360,300]] as const)
        boulders.push((await places.createBoulder(actor,{mutationId:randomUUID(),name:`Human find ${x}`,parentPlaceId:null,
          expectedParentAggregateRevision:null,location:await point(c,x,y),positionSource:'MANUAL'})).place.placeId);
      const queue=()=>queueHumanFindSources(c,(request,client,cause)=>service.register(request,null,client,cause));
      expect(await queue()).toBe(2);
      // Both finds are recorded against the cell, which keeps exactly one scan.
      expect((await c.query('SELECT boulder_id FROM rockdev.discovery_human_find_sources WHERE boulder_id=ANY($1)',[boulders])).rowCount).toBe(2);
      expect((await c.query('SELECT 1 FROM rockdev.discovery_objects WHERE boulder_id=ANY($1)',[boulders])).rowCount).toBe(2);
      expect((await cellScans(c,registered.sourceManifestSha256)).map(j=>[j.state,j.human])).toEqual([['QUEUED',false]]);

      // Duplicates queued before this fix: one full-cell scan per boulder.
      for(const boulder of boulders){
        const revision=(await c.query('SELECT geometry_revision FROM rockdev.boulders WHERE id=$1',[boulder])).rows[0]!.geometry_revision;
        const payload={...jobs[0]!.payload,configuration:{...jobs[0]!.payload.configuration,humanFindBoulderId:boulder,humanFindGeometryRevision:Number(revision)}};
        const key=discoveryDigest({kind:'SCAN',payload});
        await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
          VALUES($1,$2,'SCAN',$3,$2,'MAINLAND',90)`,[randomUUID(),key,JSON.stringify(payload)]);
      }
      expect(await cellScans(c,registered.sourceManifestSha256)).toHaveLength(3);
      await reconcileDiscoveryScans(c);
      const after=await cellScans(c,registered.sourceManifestSha256);
      expect(after.filter(j=>!j.human).map(j=>j.state)).toEqual(['QUEUED']);
      expect(after.filter(j=>j.human).map(j=>[j.state,j.failure_code])).toEqual([['CANCELLED','covered_by_cell_scan'],['CANCELLED','covered_by_cell_scan']]);
      // A later pass finds nothing new to queue for the same boulders.
      expect(await queue()).toBe(0);
      expect((await cellScans(c,registered.sourceManifestSha256)).filter(j=>j.state==='QUEUED')).toHaveLength(1);
    });
  },120000);
});
