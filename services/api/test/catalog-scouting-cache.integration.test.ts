import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {refreshPublicScoutingContext} from '../src/rockdev/catalog-scouting-cache.js';
import {scannerFixture} from './scanner-test-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
describe.skipIf(!process.env.ROCKDEV_TEST_DATABASE_URL)('public source context for scanner priority',()=>{
  it('uses a sector reference point without inventing its extent, and excludes scanner feedback and parking',async()=>scannerFixture(async(c,db)=>{
    const point=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point(100,100),3763),4326))::jsonb g')).rows[0].g;
    const evidence={reference:{sourceSystem:'CLIMBING_INGEST',sourceId:'fixture',observationId:'sector',revisionId:randomUUID()},name:'Known sector',kind:'BOULDER_AREA',
      location:{normalized:{geometry:point},extent:null},independentOfScanner:true,qualificationLabel:false};
    const feed={read:async(...args:unknown[])=>{expect(args).toEqual([{bbox:'-10,36,-6,43'}]);return {schemaVersion:1,contract:'rockdev.catalog-scouting-context.v1',through:7,complete:true,readAt:new Date().toISOString(),items:[evidence,
      {...evidence,reference:{...evidence.reference,observationId:'scanner'},independentOfScanner:false},
      {...evidence,reference:{...evidence.reference,observationId:'parking'},kind:'ACCESS_CONTEXT'}]};}};
    expect(await refreshPublicScoutingContext(db,feed as never)).toEqual({through:7,count:1});
    expect((await c.query('SELECT GeometryType(geometry) kind FROM rockdev.catalog_scouting_context_cache')).rows[0].kind).toBe('POINT');
    const job=randomUUID(),payload={configuration:{policyVersion:job},terrain:{source:{sourceId:job,nativeCrs:'EPSG:3763'},cell:{bounds:[0,0,512,512]}}};
    await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
      VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,discoveryDigest(job),JSON.stringify(payload)]);
    const priority=(await c.query('SELECT rockdev.catalog_scouting_job_priority(j) p FROM rockdev.discovery_jobs j WHERE id=$1',[job])).rows[0].p;
    expect(priority).toMatchObject({score:1,purpose:'SCOUTING_PRIORITY_ONLY',qualificationLabel:false});expect(priority.references).toHaveLength(1);
    await c.query("UPDATE rockdev.catalog_scouting_context_cache SET expires_at=clock_timestamp()-interval '1 second'");
    expect((await c.query('SELECT rockdev.catalog_scouting_job_priority(j) p FROM rockdev.discovery_jobs j WHERE id=$1',[job])).rows[0].p.score).toBe(0);
  }));
});
