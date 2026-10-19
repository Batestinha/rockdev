import {selectFixtureCells} from './scanning-selection-fixture.js';
import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import type {PoolClient} from 'pg';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {pendingPolygonReplacements,queuePolygonReplacements,polygonCandidateExclusions} from '../src/rockdev/discovery-polygon-policy.js';
import {refreshDiscoveryContexts} from '../src/rockdev/discovery-context-service.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const sha='a'.repeat(64);
async function shape(c:PoolClient,b:number[]){return (await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g',b)).rows[0].g;}
const terrain={source:{sourceId:'polygon-fixture',sourceVersion:'v1',nativeCrs:'EPSG:3763',resolutionMetres:.5,license:'Fixture',attribution:'Fixture',analysisAllowed:true,
 assets:[{fileName:'fixture.tif',sha256:sha,byteSize:100,metricBounds:[0,0,512,512]}]},sourceManifestSha256:sha,cell:{bounds:[0,0,512,512],haloMetres:256}};
terrain.sourceManifestSha256=discoveryDigest(terrain.source);
describe.skipIf(!file)('Polygon scan exclusions (isolated PostGIS)',()=>{
 it('requires explicit selection before replacing unmasked jobs, preserving pauses and original identities',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
  expect((await c.query("SELECT to_regprocedure('rockdev.discovery_legacy_scan_gate(jsonb,text)') old,to_regprocedure('rockdev.discovery_geology_scan_gate(jsonb,text)') geology")).rows[0]).toEqual({old:null,geology:null});
  const job=randomUUID(),hash=discoveryDigest(job),payload={terrain,configuration:{},models:{}};
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory) VALUES($1,$2,'SCAN',$3,$2,'MAINLAND')`,[job,hash,JSON.stringify(payload)]);
  expect((await c.query('SELECT state,failure_code FROM rockdev.discovery_jobs WHERE id=$1',[job])).rows[0]).toEqual({state:'CANCELLED',failure_code:'POLYGON_MASK_REQUIRED'});
  await c.query('INSERT INTO rockdev.discovery_polygon_replacement_requests(job_id) VALUES($1)',[job]);
  expect(await pendingPolygonReplacements(pool)).toBe(false);expect(await queuePolygonReplacements(c)).toBe(0);
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  expect(await pendingPolygonReplacements(pool)).toBe(false);expect(await queuePolygonReplacements(c)).toBe(0);
  const source={...terrain.source},actor=randomUUID(),boundary=randomUUID();
  // Retain the source identity used by the historical request, then explicitly select its cell.
  await c.query(`INSERT INTO rockdev.discovery_sources(manifest_sha256,source_id,source_version,modality,territory,manifest,geography) VALUES($1,$2,'v1','LIDAR','MAINLAND',$3,ST_GeomFromGeoJSON($4))`,[terrain.sourceManifestSha256,source.sourceId,source,JSON.stringify(await shape(c,[0,0,512,512]))]);
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at) VALUES($1,$1,ST_Multi(ST_GeomFromGeoJSON($2)),$3,$3,$4,clock_timestamp())`,[boundary,JSON.stringify(await shape(c,[-512,-512,1024,1024])),discoveryDigest(boundary),actor]);
  await selectFixtureCells(c,pool,actor,[{x:0,y:0}]);
  expect(await pendingPolygonReplacements(pool)).toBe(true);expect(await queuePolygonReplacements(c)).toBe(1);expect(await queuePolygonReplacements(c)).toBe(0);
  const next=(await c.query('SELECT j.* FROM rockdev.discovery_polygon_replacements p JOIN rockdev.discovery_jobs j ON j.id=p.replacement_job_id WHERE p.job_id=$1',[job])).rows[0];
  expect(next.state).toBe('QUEUED');expect(next.id).not.toBe(job);expect(next.payload.terrain.scanPolicyMask).toMatchObject({version:'partial-exclusion-v1',fullyExcluded:false});
  expect((await c.query('SELECT payload FROM rockdev.discovery_jobs WHERE id=$1',[job])).rows[0].payload).toEqual(payload);
 }));
 it('reassesses completed results per polygon and removes unsuitable candidates from effective results',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
  const job=randomUUID(),hash=discoveryDigest(job);
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at) VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,hash,JSON.stringify({terrain,configuration:{}})]);
  const objects=[];
  for(const x of [100,400]){
   const id=randomUUID(),object=randomUUID(),footprint=await shape(c,[x,100,x+3,103]),point=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint($1,101.5),3763),4326))::jsonb g',[x+1.5])).rows[0].g;
   objects.push(object);await c.query('INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,\'BOULDER\',ST_GeomFromGeoJSON($2),ST_GeomFromGeoJSON($3))',[object,JSON.stringify(point),JSON.stringify(footprint)]);
   await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
    VALUES($1::uuid,$2,$3,$1::text,'BOULDER','LIDAR','GEOMETRY','polygon-fixture',$4,ST_GeomFromGeoJSON($5),ST_GeomFromGeoJSON($6),.7,'{"metrics":{"heightMetres":3,"heightUncertaintyMetres":null},"reviewFlags":[],"exclusionReasons":[]}',false)`,[id,object,job,sha,JSON.stringify(point),JSON.stringify(footprint)]);
  }
  const snapshot=randomUUID();await c.query(`INSERT INTO rockdev.geology_snapshots(snapshot_id,source_id,source_version,source_sha256,metadata,active) VALUES($1,$1,'v1',$2,'{"scaleDenominator":50000}',true)`,[snapshot,discoveryDigest(snapshot)]);
  await c.query(`INSERT INTO rockdev.geology_units(snapshot_id,unit_id,geometry,properties) VALUES($1,'sand',ST_Multi(ST_GeomFromGeoJSON($2)),'{"normalized":{"unitName":"Areias"}}')`,[snapshot,JSON.stringify(await shape(c,[-1000,-1000,256,1000]))]);
  expect((await refreshDiscoveryContexts(c)).refreshed).toBe(2);
  const rows=(await pool.query('SELECT object_id,excluded,exclusion_reasons FROM rockdev.discovery_effective_candidate_read($1)',[objects])).rows;
  expect(rows.find(r=>r.object_id===objects[0])).toMatchObject({excluded:true});expect(rows.find(r=>r.object_id===objects[0]).exclusion_reasons).toEqual(expect.arrayContaining([expect.stringMatching(/^SCAN_POLICY_GEOLOGY:/)]));
  expect(rows.find(r=>r.object_id===objects[1])).toMatchObject({excluded:false});
  expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_candidates WHERE job_id=$1 AND NOT excluded',[job])).rows[0].n).toBe(2);
  // The map-unit uncertainty margin and unmapped remainder stay eligible.
  expect(await polygonCandidateExclusions(pool,await shape(c,[240,100,243,103]),'EPSG:3763')).toEqual([]);
  expect(await polygonCandidateExclusions(pool,await shape(c,[400,100,403,103]),'EPSG:3763')).toEqual([]);
 }));
});
