import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {describe,it,expect} from 'vitest';
import {DiscoveryPlaceReviewRequestSchema} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {DiscoveryObservationService} from '../src/rockdev/discovery-observation-service.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import type {AccessService} from '../src/access-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function seed(c:PoolClient,kind='BOULDER') {
  await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-discovery-review-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),randomUUID()]);
  const job=randomUUID(),object=randomUUID(),candidate=randomUUID();
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,discoveryDigest(job),JSON.stringify({configuration:{policyVersion:job},terrain:{source:{sourceId:job,nativeCrs:'EPSG:3763'},cell:{bounds:[30720,-25088,31232,-24576]}}})]);
  await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
    VALUES($1,$2,ST_Transform(ST_SetSRID(ST_MakePoint(30801.5,-24998.5),3763),4326),ST_Transform(ST_MakeEnvelope(30800,-25000,30803,-24997,3763),4326))`,[object,kind]);
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
    SELECT $1::uuid,id,$3::uuid,$1::uuid::text,$4,'LIDAR','GEOMETRY',$3::uuid::text,$5,location,footprint,.7,$6,false FROM rockdev.discovery_objects WHERE id=$2`,[candidate,object,job,kind,'a'.repeat(64),JSON.stringify({score:.7,base:null,sourceFace:null,reasonCodes:[],reviewFlags:[],metrics:{heightMetres:kind==='CLIFF_TO_APRON'?12:3,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:null,areaSquareMetres:9},geology:{lithologies:[],contexts:[],behavior:[],composition:'UNSPECIFIED',coverage:'MISSING',conflictingObjectEvidence:false},geologicalGate:{decision:'NO_VETO',scoreContribution:0,reasonCodes:[],evidenceIds:[]},exclusionReasons:[]})]);
  return {object,candidate,job};
}
const access=(actor:string)=>({currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})}) as unknown as AccessService;
const display=(stage:string)=>stage==='POTENTIAL_UNVISITED'?'DEVELOPMENT_STARTED':stage;
const request=(lifecycle:'POTENTIAL_UNVISITED'|'BUSTED'|'DEVELOPMENT_STARTED'|'DEVELOPMENT_ADVANCED')=>({requestId:randomUUID(),expectedObservationRevision:0,lifecycle,name:'Reviewed scan lead'});
describe.skipIf(!file)('shared discovery/place lifecycle (isolated PostGIS)',()=>{
  it.each(['POTENTIAL_UNVISITED','BUSTED'] as const)('folds a candidate into %s exactly once with explicit stage provenance',async stage=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),places=new RockdevPlaceService(pool,access(actor)),discovery=new DiscoveryService(pool);
      const {candidate,object}=await seed(c),body=request(stage);
      await c.query('SET LOCAL ROLE rockdev_api');
      expect(await discovery.candidate(candidate)).toMatchObject({status:'UNREVIEWED',reviewedPlaceId:null});
      const first=await places.reviewDiscoveryCandidate(actor,candidate,body);
      expect(first.place).toMatchObject({kind:'BOULDER',lifecycle:display(stage),management:{deletion:{status:'BLOCKED',blockers:['HAS_DISCOVERY_EVIDENCE']}}});
      expect((await places.reviewDiscoveryCandidate(actor,candidate,body))).toEqual({...first,replayed:true});
      expect(await discovery.candidate(candidate)).toMatchObject({status:display(stage),reviewedPlaceId:first.place.placeId});
      expect((await discovery.map({west:-10,south:36,east:-6,north:42,includeExcluded:'true'})).candidates.some(c=>c.objectId===object)).toBe(false);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_observations WHERE object_id=$1',[object])).rows[0].n).toBe(1);
      expect((await c.query('SELECT method,presence FROM rockdev.discovery_observations WHERE object_id=$1',[object])).rows[0]).toMatchObject({method:'PLACE_STAGE',presence:stage==='BUSTED'?'ABSENT':'PRESENT'});
      await expect(places.reviewDiscoveryCandidate(actor,candidate,{...body,requestId:randomUUID()})).rejects.toThrow(/already reviewed/);
      const next=stage==='BUSTED'?'POTENTIAL_UNVISITED':'BUSTED';
      const moved=await places.transition(actor,first.place.placeId,{mutationId:randomUUID(),expectedAggregateRevision:first.place.aggregateRevision,
        expectedGeometryRevision:first.place.geometryRevision,lifecycle:next,reason:'Further field evidence'});
      expect(moved).toHaveProperty('place.lifecycle',display(next));
      expect(await discovery.candidate(candidate)).toMatchObject({status:display(next),reviewedPlaceId:first.place.placeId});
      const detail=await places.detail(actor,first.place.placeId);
      expect(detail?.place.management.deletion).toMatchObject({status:'BLOCKED',blockers:expect.arrayContaining(['HAS_DISCOVERY_EVIDENCE'])});
      await expect(places.delete(actor,first.place.placeId,{mutationId:randomUUID(),expectedAggregateRevision:moved.place.aggregateRevision})).rejects.toThrow(/HAS_DISCOVERY_EVIDENCE/);
    });
  });
  it.each(['DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'] as const)('rejects %s before a problem exists',async stage=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),places=new RockdevPlaceService(pool,access(actor)),{candidate}=await seed(c);
      await expect(places.reviewDiscoveryCandidate(actor,candidate,request(stage))).rejects.toMatchObject({code:'invalid_place_kind'});
    });
  });
  it.each(['BOULDER','CLIFF_TO_APRON'])('maps %s to the current physical model, preserving candidate provenance',async kind=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),places=new RockdevPlaceService(pool,access(actor)),{candidate}=await seed(c,kind);
      await c.query('SET LOCAL ROLE rockdev_api');
      const result=await places.reviewDiscoveryCandidate(actor,candidate,request('POTENTIAL_UNVISITED'));
      expect(result.place).toMatchObject(kind==='BOULDER'?{kind:'BOULDER',featureKind:'BOULDER',lifecycle:'DEVELOPMENT_STARTED'}:{kind:'SEARCH_AREA',footprintMode:'PROVISIONAL',lifecycle:'DEVELOPMENT_STARTED'});
      expect(await new DiscoveryService(pool).candidate(candidate)).toMatchObject({candidateKind:kind==='BOULDER'?'BOULDER':kind,reviewedPlaceId:result.place.placeId});
      expect((await c.query('SELECT kind FROM rockdev.discovery_candidates WHERE id=$1',[candidate])).rows).toEqual([{kind}]);
    });
  });
  it.each(['BOULDER'])('keeps reviewed %s evidence after an empty rescan and reuses its identity for field work',async kind=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),places=new RockdevPlaceService(pool,access(actor)),discovery=new DiscoveryService(pool);
      const {candidate,object,job}=await seed(c,kind),before=await discovery.candidate(candidate);
      await c.query('SET LOCAL ROLE rockdev_api');
      const result=await places.reviewDiscoveryCandidate(actor,candidate,request('POTENTIAL_UNVISITED'));
      const scan=randomUUID();
      await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at,queued_at)
        SELECT $1,$2,'SCAN',payload,$2,territory,'COMPLETED',clock_timestamp(),clock_timestamp() FROM rockdev.discovery_jobs WHERE id=$3`,[scan,discoveryDigest(scan),job]);
      expect(await discovery.candidate(candidate)).toMatchObject({status:'DEVELOPMENT_STARTED',reviewedPlaceId:result.place.placeId});
      if(result.place.kind==='BOULDER'){
        const observations=new DiscoveryObservationService(pool,discovery.learning);
        expect(await observations.createObject(actor,{requestId:randomUUID(),boulderId:result.place.placeId,kind:'BOULDER',location:result.place.location,footprint:before!.footprint})).toEqual({objectId:object,replayed:true});
        await places.positionBoulder(actor,result.place.placeId,{mutationId:randomUUID(),expectedAggregateRevision:result.place.aggregateRevision,
          expectedGeometryRevision:result.place.geometryRevision,
          location:{type:'Point',coordinates:[before!.location.coordinates[0]+.0001,before!.location.coordinates[1]]},positionSource:'MANUAL',reason:'Corrected field coordinate'});
        expect((await c.query('SELECT object_id FROM rockdev.discovery_boulder_changes WHERE boulder_id=$1',[result.place.placeId])).rows).toEqual([{object_id:object}]);
        expect((await c.query('SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1',[result.place.placeId])).rowCount).toBe(0);
      }
    });
  });
  it('rejects obsolete stages and stale review preconditions before creating work',async()=>{
    for(const lifecycle of ['SCOUTED','ARCHIVED','CONFIRMED','NEGATIVE','UNSURE'])expect(DiscoveryPlaceReviewRequestSchema.safeParse({...request('POTENTIAL_UNVISITED'),lifecycle}).success).toBe(false);
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),places=new RockdevPlaceService(pool,access(actor)),{candidate,object}=await seed(c);
      await expect(places.reviewDiscoveryCandidate(actor,candidate,{...request('BUSTED'),expectedObservationRevision:1})).rejects.toThrow(/evidence changed/);
      expect((await c.query('SELECT 1 FROM rockdev.discovery_place_reviews WHERE object_id=$1',[object])).rowCount).toBe(0);
    });
  });
  it('rolls back the place, geometry and audit if the evidence binding fails',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),places=new RockdevPlaceService(pool,access(actor)),{candidate,object}=await seed(c,'BOULDER');
      const before=(await c.query('SELECT count(*)::int n FROM rockdev.development_place_containers')).rows[0].n;
      await c.query(`CREATE FUNCTION rockdev.test_reject_place_review() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected binding failure'; END $$;
        CREATE TRIGGER test_reject_review BEFORE INSERT ON rockdev.discovery_place_reviews FOR EACH ROW EXECUTE FUNCTION rockdev.test_reject_place_review()`);
      await expect(places.reviewDiscoveryCandidate(actor,candidate,request('BUSTED'))).rejects.toThrow(/injected binding failure/);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.development_place_containers')).rows[0].n).toBe(before);
      expect((await c.query('SELECT 1 FROM rockdev.discovery_place_reviews WHERE object_id=$1',[object])).rowCount).toBe(0);
      expect((await c.query('SELECT 1 FROM rockdev.place_actions WHERE actor_user_id=$1',[actor])).rowCount).toBe(0);
    });
  });
});
