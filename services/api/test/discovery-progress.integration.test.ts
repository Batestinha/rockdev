import {queueNativeFixture,publishNativeFixture} from './native-scanner-fixture.js';
import {DiscoverySourceRegistrationSchema,DiscoveryWorkSchema} from '@topomare/rockdev-contracts';
import {freezeJobPriority} from '../src/rockdev/discovery-priority-service.js';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../src/database.js';
async function registerProgressSource(c:PoolClient,pool:DatabasePool,raw:unknown){const input=DiscoverySourceRegistrationSchema.parse(raw);return (await queueNativeFixture(c,pool,undefined,input.source.assets[0]!.metricBounds)).registered;}
async function completeProgressJob(c:PoolClient,pool:DatabasePool,id:string,empty=false){
  // Read-model scenarios control the lifecycle, but completion still passes all
  // source, artifact, admission and spatial-receipt guards.
  const lease=randomUUID();await freezeJobPriority(c,id);
  const row=(await c.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1 RETURNING *",[id,lease])).rows[0];
  return publishNativeFixture(new DiscoveryService(pool),DiscoveryWorkSchema.parse({schemaVersion:6,contract:'topomare.rockdev.discovery-work.v6',kind:'SCAN',jobId:id,leaseId:lease,jobKey:row.job_key,workSha256:row.work_sha256,payload:row.payload}),empty);
}

import {selectFixtureCells} from './scanning-selection-fixture.js';
import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {discoveryScanCoverage,discoveryProgress} from '../src/rockdev/discovery-progress-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('discovery lifecycle read models',()=>{
  it('bounds a mainland-sized acquisition grid using synthetic geography',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      // Synthetic rectangle exercises national-scale bounds; it is not reviewed production geography.
      const boundary={type:'Polygon',coordinates:[[[-9.6,36.9],[-6.1,36.9],[-6.1,42.2],[-9.6,42.2],[-9.6,36.9]]]};
      const id=randomUUID(),actor=randomUUID(),hash=discoveryDigest(boundary);
      await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_GeomFromGeoJSON($2)),$3,$3,$4,clock_timestamp())`,[id,JSON.stringify(boundary),hash,actor]);
      const plan=randomUUID();
      await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
        VALUES($1,$2,$3,$4,'{"maximumQueuedCells":2,"maximumDownloadBytes":1073741824}')`,[plan,id,actor,hash]);
      // Seed the geographic workload without benchmarking the acquisition planner.
      await c.query(`WITH land AS MATERIALIZED(SELECT ST_Transform(boundary,3763) g FROM rockdev.dgt_reviewed_mainland_boundaries WHERE id=$2)
        INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y)
        SELECT gen_random_uuid(),$1,grid.i,grid.j FROM land CROSS JOIN LATERAL ST_SquareGrid(8000,land.g) grid WHERE ST_Intersects(grid.geom,land.g)`,[plan,id]);
      // Select a bounded sample across the national grid; the unselected backlog
      // must remain invisible and unadmitted regardless of its size.
      const selected=(await c.query(`SELECT floor((cell_x*8000+4000)/512.0)::int x,floor((cell_y*8000+4000)/512.0)::int y
        FROM rockdev.national_acquisition_cells WHERE plan_id=$1 ORDER BY cell_y,cell_x`,[plan])).rows;
      const cells=selected.filter((_,i)=>i%20===0);
      const selection=await selectFixtureCells(c,pool,actor,cells);
      const started=performance.now();
      const progress=await discoveryProgress(pool),coverage=await discoveryScanCoverage(pool,{west:-9.6,south:36.9,east:-6.1,north:42.2,zoom:7});
      expect(selected.length).toBeGreaterThan(1500);
      expect(progress.acquisition.total).toBe(selection.cellCount);
      expect(coverage.summary?.areas).toBeGreaterThanOrEqual(progress.acquisition.total);expect(coverage.features.length).toBeLessThanOrEqual(500);
      expect(coverage.summary?.stage).toBe('AWAITING_DATA');
      expect(coverage.cellSizeMetres/512).toBe(64);
      expect(coverage.features.some(f=>f.properties.center[1]>41)).toBe(true);
      expect(coverage.features.some(f=>f.properties.center[1]<38)).toBe(true);
      for(const zoom of [8,10,12]) {
        const local=await discoveryScanCoverage(pool,{west:-9.1,south:38.4,east:-9.0,north:38.5,zoom});
        expect(Math.log2(local.cellSizeMetres/512)%1).toBe(0);
        expect(local.features.length).toBeLessThanOrEqual(500);
        expect(local.features.every(f=>f.properties.stage==='AWAITING_DATA')).toBe(true);
      }
      console.log(JSON.stringify({mainlandCoverageMilliseconds:Math.round(performance.now()-started),areas:progress.acquisition.total,features:coverage.features.length}));
    });
  },180000);
  it('loads scan coverage without querying candidate results independent of candidate visibility',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const geometry=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,512,512,3763),4326))::jsonb g')).rows[0].g;
      await registerProgressSource(c,pool,{source:{sourceId:randomUUID(),sourceVersion:'v1',nativeCrs:'EPSG:3763',resolutionMetres:0.5,
        analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:discoveryDigest('fast'),byteSize:100,metricBounds:[0,0,512,512]}]},
        geography:geometry,modality:'LIDAR',territory:'MAINLAND',priority:0});
      const q={west:-8.14,south:39.66,east:-8.12,north:39.68,zoom:15};
      const statusOnly={...pool,connect:async()=>{const client=await pool.connect();return {
        ...client,release:()=>client.release(),query:async(sql:string,values?:unknown[])=>{
          if(/discovery_(?:effective_candidates|current_evidence|candidates)/u.test(sql))throw Error('Candidate evaluation must not block scan coverage');
          return client.query(sql,values);
        },
      };}} as typeof pool;
      const fast=await discoveryScanCoverage(statusOnly,q);
      expect(fast.schemaVersion).toBe(7);expect(fast.features.length).toBeGreaterThan(0);
      expect(fast.summary).not.toHaveProperty('candidateCount');
      expect(fast.summary?.sourceCoverage.lidar.validAreaSquareMetres).toBeNull();

    });
  },60000);
  it('keeps full native cells fixed across panning and status changes without counting boundary neighbours',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      const geometry=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,1536,512,3763),4326))::jsonb g')).rows[0].g;
      await registerProgressSource(c,pool,{source:{sourceId:randomUUID(),sourceVersion:'v1',nativeCrs:'EPSG:3763',resolutionMetres:0.5,
        analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:discoveryDigest('adjacent'),byteSize:100,metricBounds:[0,0,1536,512]}]},
        geography:geometry,modality:'LIDAR',territory:'MAINLAND',priority:0});
      const ids=(await c.query("SELECT id FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='QUEUED' ORDER BY (payload->'terrain'->'cell'->'bounds'->>0)::float")).rows.map(r=>r.id);
      expect(ids).toHaveLength(3);
      await c.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",[ids[0],randomUUID()]);
      await completeProgressJob(c,pool,ids[1]);
      const view=async(bounds:number[])=>{
        const q=(await c.query('SELECT ST_XMin(g) west,ST_YMin(g) south,ST_XMax(g) east,ST_YMax(g) north FROM (SELECT ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326) g) b',bounds)).rows[0];
        return discoveryScanCoverage(pool,{...q,zoom:16});
      };
      await c.query('SET LOCAL ROLE rockdev_api');
      const before=await view([100,50,1400,400]),pan=await view([300,60,1200,480]);
      expect(before.cellSizeMetres).toBe(512);expect(before.features).toHaveLength(3);
      expect(before.features.map(f=>[f.id,f.properties.stage,f.properties.scans.total])).toEqual([
        ['512:0:0','SCANNING',1],['512:1:0','SCANNED',1],['512:2:0','QUEUED',1]]);
      for(const f of before.features){
        const shared=pan.features.find(p=>p.id===f.id)!;
        expect(shared.geometry).toEqual(f.geometry);expect(shared.properties.center).toEqual(f.properties.center);
        const area=(await c.query('SELECT ST_Area(ST_Transform(ST_GeomFromGeoJSON($1),3763)) a',[JSON.stringify(f.geometry)])).rows[0].a;
        expect(area).toBeCloseTo(512*512,0);
      }
      await c.query('RESET ROLE');
      await completeProgressJob(c,pool,ids[0]);
      const done=await view([100,50,1400,400]);expect(done.features[0]!.properties.stage).toBe('SCANNED');
      expect(done.features.map(f=>f.geometry)).toEqual(before.features.map(f=>f.geometry));
    });
  },60000);
  it('separates running, expired, retrying and completed work without changing jobs',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query("UPDATE rockdev.national_processing_control SET paused=false,priority=37 WHERE territory='MAINLAND'");
      const geometry=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,2048,512,3763),4326))::jsonb g')).rows[0].g;
      const registration=await registerProgressSource(c,pool,{source:{sourceId:randomUUID(),sourceVersion:'v1',nativeCrs:'EPSG:3763',
        resolutionMetres:0.5,analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:discoveryDigest('fixture'),byteSize:100,metricBounds:[0,0,2048,512]}]},
        geography:geometry,modality:'LIDAR',territory:'MAINLAND',priority:0});
      const ids=(await c.query("SELECT id FROM rockdev.discovery_jobs WHERE payload->'terrain'->>'sourceManifestSha256'=$1 ORDER BY id",[registration.sourceManifestSha256])).rows.map(r=>r.id);
      expect(ids).toHaveLength(4);
      await c.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",[ids[0],randomUUID()]);
      await c.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()-interval '1 minute' WHERE id=$1",[ids[1],randomUUID()]);
      await c.query("UPDATE rockdev.discovery_jobs SET failure_code='provider_unavailable',retry_after=clock_timestamp()+interval '10 minutes',attempts=2 WHERE id=$1",[ids[2]]);
      await completeProgressJob(c,pool,ids[3]);
      await c.query('SET LOCAL ROLE rockdev_api');
      const progress=await discoveryProgress(pool);
      expect(progress.priority).toBe(37);expect(progress.scans).toEqual({total:4,running:1,queued:1,completed:1,retrying:1,skipped:0,unavailable:0});
      expect(progress.active.map(j=>j.id)).toEqual([ids[0]]);expect(progress.problems.map(j=>j.id)).toEqual([ids[2]]);
      const coverage=await discoveryScanCoverage(pool,{west:-8.3,south:39.5,east:-7.9,north:39.9,zoom:13});
      expect(coverage.features.length).toBeLessThanOrEqual(500);
      expect(coverage.summary?.scans).toEqual(progress.scans);
      expect(coverage.features.some(f=>f.properties.stage==='SCANNING')).toBe(true);
      expect((await c.query('SELECT state FROM rockdev.discovery_jobs WHERE id=$1',[ids[1]])).rows[0].state).toBe('RUNNING');
      await c.query('RESET ROLE');await c.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");
      const paused=await discoveryProgress(pool);expect(paused.paused).toBe(true);expect(paused.active).toHaveLength(0);expect(paused.scans.running).toBe(0);
    });
  },60000);
  it('keeps job counts separate from unknown source area through a rescan',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      const geometry=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,512,512,3763),4326))::jsonb g')).rows[0].g;
      await registerProgressSource(c,pool,{source:{sourceId:randomUUID(),sourceVersion:'v1',nativeCrs:'EPSG:3763',resolutionMetres:0.5,
        analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:discoveryDigest('raster'),byteSize:100,metricBounds:[0,0,512,512]}]},
        geography:geometry,modality:'LIDAR',territory:'MAINLAND',priority:0});
      const old=(await c.query("SELECT * FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='QUEUED' LIMIT 1")).rows[0];
      await completeProgressJob(c,pool,old.id,true);
      const prior=await discoveryProgress(pool),id=randomUUID(),sha=discoveryDigest(id);
      await c.query("INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory) VALUES($1,$2,'SCAN',$3,$2,'MAINLAND')",[id,sha,JSON.stringify({...old.payload,configuration:{...old.payload.configuration,replacement:true}})]);
      const q={west:-8.14,south:39.66,east:-8.12,north:39.68,zoom:15};
      const during=await discoveryScanCoverage(pool,q);expect(during.summary?.updating).toBe(true);
      expect(during.summary?.stage).toBe('QUEUED');expect(during.summary?.scans.total).toBe(1);
      await completeProgressJob(c,pool,id,true);
      const done=await discoveryScanCoverage(pool,q);expect(done.summary?.stage).toBe('SCANNED');expect(done.summary?.sourceCoverage.lidar.validAreaSquareMetres).toBeNull();
      expect(done.summary?.scans.completed).toBe(1);expect((await discoveryProgress(pool)).resultsRevision).not.toBe(prior.resultsRevision);
      const outside=await discoveryScanCoverage(pool,{west:-30,south:37,east:-29,north:38,zoom:9});expect(outside.features).toEqual([]);
    });
  },60000);
  it('shows a live scan when a newer refresh of the same cell is queued',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      const geometry=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,512,512,3763),4326))::jsonb g')).rows[0].g;
      await registerProgressSource(c,pool,{source:{sourceId:randomUUID(),sourceVersion:'v1',nativeCrs:'EPSG:3763',resolutionMetres:0.5,
        analysisAllowed:true,license:'Fixture',attribution:'Fixture',assets:[{fileName:'fixture.tif',sha256:discoveryDigest('live-refresh'),byteSize:100,metricBounds:[0,0,512,512]}]},
        geography:geometry,modality:'LIDAR',territory:'MAINLAND',priority:0});
      const active=(await c.query("SELECT * FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='QUEUED' LIMIT 1")).rows[0];
      await c.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",[active.id,randomUUID()]);
      const replacementId=randomUUID(),replacementSha=discoveryDigest(replacementId);
      await c.query("INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,queued_at) VALUES($1,$2,'SCAN',$3,$2,'MAINLAND',clock_timestamp()+interval '1 minute')",
        [replacementId,replacementSha,JSON.stringify({...active.payload,configuration:{...active.payload.configuration,replacement:true}})]);
      const q={west:-8.14,south:39.66,east:-8.12,north:39.68,zoom:15};
      await c.query('SET LOCAL ROLE rockdev_api');
      const coverage=await discoveryScanCoverage(pool,q);
      expect(coverage.summary?.stage).toBe('SCANNING');expect(coverage.summary?.scans.running).toBe(1);
      expect(coverage.features.some(feature=>feature.properties.stage==='SCANNING')).toBe(true);
      await c.query('RESET ROLE');
    });
  },60000);
});
