import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {scannerFixture} from './scanner-test-fixture.js';
describe.skipIf(!process.env.ROCKDEV_TEST_DATABASE_URL)('scouting-area review on PostgreSQL',()=>{
  it('preserves the receiving-area footprint and its exclusion hole without claiming an individual boulder',async()=>scannerFixture(async(c,db)=>{
    const actor=randomUUID(),job=randomUUID(),object=randomUUID(),candidate=randomUUID();
    await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'synthetic-scouting-area',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
    await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
      VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,discoveryDigest(job),JSON.stringify({configuration:{policyVersion:job},terrain:{source:{sourceId:job,nativeCrs:'EPSG:3763'},cell:{bounds:[30720,-25088,31232,-24576]}}})]);
    await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
      VALUES($1,'SCOUTING_AREA',ST_Transform(ST_SetSRID(ST_Point(30801.5,-24998.5),3763),4326),
        ST_Transform(ST_Difference(ST_MakeEnvelope(30800,-25000,30860,-24960,3763),ST_MakeEnvelope(30810,-24990,30820,-24980,3763)),4326))`,[object]);
    const metrics={heightMetres:null,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:null,areaSquareMetres:2300};
    await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
      SELECT $1::uuid,id,$3::uuid,$1::uuid::text,'SCOUTING_AREA','LIDAR','GEOMETRY',$3::uuid::text,$4,location,footprint,.7,$5,false FROM rockdev.discovery_objects WHERE id=$2`,
      [candidate,object,job,'a'.repeat(64),JSON.stringify({score:.7,base:null,sourceFace:null,reasonCodes:[],reviewFlags:[],metrics,
        geology:{lithologies:[],contexts:[],behavior:[],composition:'UNSPECIFIED',coverage:'MISSING',conflictingObjectEvidence:false},geologicalGate:{decision:'NO_VETO',scoreContribution:0,reasonCodes:[],evidenceIds:[]},exclusionReasons:[]})]);
    const service=new RockdevPlaceService(db,{currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as never);
    await c.query('SET LOCAL ROLE rockdev_api');
    await expect(service.reviewDiscoveryCandidate(actor,candidate,{requestId:randomUUID(),expectedObservationRevision:0,lifecycle:'DEVELOPMENT_STARTED',name:'Prospecting area'})).rejects.toMatchObject({code:'invalid_place_kind'});
    const saved=await service.reviewDiscoveryCandidate(actor,candidate,{requestId:randomUUID(),expectedObservationRevision:0,lifecycle:'POTENTIAL_UNVISITED',name:'Prospecting area'});
    expect(saved.place.kind).toBe('SEARCH_AREA');if(saved.place.kind==='BOULDER')throw Error('Expected area');
    expect(saved.place.footprint.coordinates).toHaveLength(2);
    const retained=(await c.query(`SELECT ST_NumInteriorRings(footprint) holes,ST_Area(ST_Transform(footprint,3763)) area,
      footprint_mode FROM rockdev.development_place_containers WHERE id=$1`,[saved.place.placeId])).rows[0];
    expect(retained.holes).toBe(1);expect(Number(retained.area)).toBeCloseTo(2300,0);expect(retained.footprint_mode).toBe('PROVISIONAL');
    expect((await c.query('SELECT count(*)::int n FROM rockdev.boulders')).rows[0].n).toBe(0);
  }));
});
