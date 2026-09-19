import {randomUUID} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';

describe('combined written place inventory',()=>{
  it('rejects invalid inventory cursors before touching the database',async()=>{
    const service=new RockdevPlaceService({connect:vi.fn()} as never,{check:vi.fn(async()=>({allowed:true}))} as never);
    await expect(service.inventory('00000000-0000-4000-8000-000000000001',{cursor:'C:bad'}))
      .rejects.toMatchObject({code:'invalid_cursor'});
  });
  it('publishes the provenance-bearing inventory contract',async()=>{
    const actor='00000000-0000-4000-8000-000000000001',place='00000000-0000-4000-8000-000000000002';
    const client={query:vi.fn(async(sql:string)=>sql.includes('WITH available')?{rows:[{id:place,entry:{recordType:'PLACE',placeId:place,
      name:'Sector',kind:'SECTOR',source:'DIRECT',lifecycle:'POTENTIAL_UNVISITED',parentPlaceId:null,location:null,
      breadcrumbs:[],createdAt:'2026-09-18T10:00:00Z',createdById:actor,lastHumanEditAt:null,lastHumanEditorId:null}}]}:{rows:[]}),release:vi.fn()};
    const service=new RockdevPlaceService({connect:vi.fn(async()=>client)} as never,{check:vi.fn(async()=>({allowed:true}))} as never);
    const response=await service.inventory(actor,{includeCandidates:false});
    expect(response).toMatchObject({schemaVersion:2,contract:'topomare.rockdev.place-inventory.v2',
      entries:[{createdById:actor,lastHumanEditorId:null}]});
  });
});

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('written place inventory against PostGIS',()=>{
  it('lists saved places, pages beyond excluded candidate batches and preserves filters with actual SQL',async()=>{
    await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const actor=randomUUID(),region=randomUUID();
      await client.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-place-inventory-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      await client.query(`INSERT INTO rockdev.development_place_containers
        (id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by)
        VALUES($1,'REGION',0,'Inventory region','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),
          ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),'CURATED','DIRECT',$2)`,[region,actor]);
      const job=randomUUID(),object=randomUUID(),candidate=randomUUID(),sha=discoveryDigest(job);
      await client.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
        VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,sha,JSON.stringify({terrain:{source:{sourceId:job,nativeCrs:'EPSG:3763'},cell:{bounds:[0,0,512,512]}}})]);
      await client.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
        VALUES($1,'LOW_CLIFF',ST_SetSRID(ST_Point(-8.5,40),4326),ST_MakeEnvelope(-8.5001,39.9999,-8.4999,40.0001,4326))`,[object]);
      await client.query(`INSERT INTO rockdev.discovery_candidates
        (id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
        SELECT $1::uuid,id,$3::uuid,$1::uuid::text,'LOW_CLIFF','LIDAR','GEOMETRY',$3::uuid::text,$4,location,footprint,.7,$5,false
        FROM rockdev.discovery_objects WHERE id=$2`,[candidate,object,job,sha,JSON.stringify({score:.7,base:{},metrics:{heightMetres:3,faceSlopeDegrees:60,baseMeanSlopeDegrees:5,baseP90SlopeDegrees:7,baseMaxStepMetres:.2},
          geology:{lithologies:[],contexts:[],behavior:[],composition:'UNSPECIFIED',coverage:'MISSING',conflictingObjectEvidence:false},
          geologicalGate:{decision:'NO_VETO',scoreContribution:0,reasonCodes:[],evidenceIds:[]},exclusionReasons:[]})]);
      await client.query('SET LOCAL ROLE rockdev_api');
      const service=new RockdevPlaceService(pool,{check:vi.fn(async()=>({allowed:true}))} as never);
      expect((await service.inventory(actor,{includeCandidates:false})).entries).toMatchObject([
        {recordType:'PLACE',placeId:region,name:'Inventory region',kind:'REGION',breadcrumbs:[],createdById:actor,
          lastHumanEditorId:actor},
      ]);
      expect((await service.inventory(actor,{})).entries).toMatchObject([
        {recordType:'PLACE',placeId:region},
        {recordType:'CANDIDATE',candidateId:candidate,kind:'LOW_CLIFF',parentPlaceId:region,jobId:job,
          breadcrumbs:[{placeId:region,name:'Inventory region'}]},
      ]);
      expect((await service.inventory(actor,{kind:'LOW_CLIFF',lifecycle:'UNREVIEWED'})).entries).toMatchObject([
        {recordType:'CANDIDATE',candidateId:candidate},
      ]);
      expect((await service.inventory(actor,{q:'nonexistent',includeCandidates:false})).entries).toEqual([]);
      expect((await service.inventory(actor,{q:'Inventory region',includeCandidates:false})).entries)
        .toMatchObject([{recordType:'PLACE',placeId:region}]);
      expect((await service.inventory(actor,{q:'Inventory region'})).nextCursor).toBeNull();
      expect((await service.inventory(actor,{lifecycle:'UNREVIEWED'})).entries).toMatchObject([{recordType:'CANDIDATE',candidateId:candidate}]);
      expect((await service.inventory(actor,{lifecycle:'DEVELOPMENT_ADVANCED'})).entries).toEqual([]);
      // More than one raw batch is excluded by the current height policy. A later
      // eligible candidate still has to be reachable through the inventory cursor.
      await client.query('RESET ROLE');
      await client.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
        SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'LOW_CLIFF',
          ST_SetSRID(ST_Point(-8.5,40),4326),ST_MakeEnvelope(-8.5001,39.9999,-8.4999,40.0001,4326)
        FROM generate_series(1,1001) n`);
      await client.query(`INSERT INTO rockdev.discovery_candidates
        (id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
        SELECT ('00000001-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,object.id,$1,
          object.id::text,'LOW_CLIFF','LIDAR','GEOMETRY',$1::uuid::text,$2,
          object.location,object.footprint,.7,jsonb_build_object('score',.7,'base',jsonb_build_object(),
            'metrics',jsonb_build_object('heightMetres',CASE WHEN n<=1000 THEN 14 ELSE 3 END,
              'faceSlopeDegrees',60,'baseMeanSlopeDegrees',5,'baseP90SlopeDegrees',7,'baseMaxStepMetres',.2),
            'geology',jsonb_build_object('lithologies',jsonb_build_array(),'contexts',jsonb_build_array(),'behavior',jsonb_build_array(),
              'composition','UNSPECIFIED','coverage','MISSING','conflictingObjectEvidence',false),
            'geologicalGate',jsonb_build_object('decision','NO_VETO','scoreContribution',0,'reasonCodes',jsonb_build_array(),
              'evidenceIds',jsonb_build_array()),'exclusionReasons',jsonb_build_array()),false
        FROM generate_series(1,1001) n JOIN rockdev.discovery_objects object
          ON object.id=('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid`,[job,sha]);
      await client.query('SET LOCAL ROLE rockdev_api');
      const page=await service.inventory(actor,{lifecycle:'UNREVIEWED',limit:1});
      expect(page.entries).toEqual([]);
      expect(page.nextCursor).toMatch(/^C:/u);
      const next=await service.inventory(actor,{lifecycle:'UNREVIEWED',limit:1,cursor:page.nextCursor});
      expect(next.entries).toMatchObject([{objectId:'00000000-0000-4000-8000-000000001001'}]);
    });
  },30_000);
});
