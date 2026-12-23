import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import type {PoolClient} from 'pg';
import {areaLearningSupport,stageLearningEvidence} from '@topomare/rockexplorer/climbing/learning';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {writeAreaLearningEvidence,pointAreaBags} from '../src/rockdev/discovery-area-learning.js';
import {recordPhysicalPosition,recordPhysicalStage} from '../src/rockdev/physical-place-stage.js';
import {pointFeedbackPartition} from '../src/rockdev/discovery-point-learning.js';
import {applyUseFeedback} from '../src/rockdev/discovery-use-feedback.js';
import {DiscoveryLearningService} from '../src/rockdev/discovery-learning-service.js';
import {prepareNativeScanner} from './native-scanner-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {applyClimbingReplica} from '../src/rockdev/climbing-cache.js';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {corePointInputs} from '../src/rockdev/discovery-core-learning.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,sha='a'.repeat(64);
async function setup(c:PoolClient){
  const placeId=randomUUID(),actor=randomUUID(),object=randomUUID();
  await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-area-learning-test',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,actor]);
  await c.query("SELECT set_config('rockdev.actor_service','rockdev.catalog-import',true)");
  const point=(await c.query("SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point(-85000,-165000),3763),4326),15)::jsonb point")).rows[0].point;
  await c.query(`INSERT INTO rockdev.boulders(id,site_id,name,created_by,source_kind,place_epoch,location,position_source,
    aggregate_revision,geometry_revision,creation_origin,standalone_lifecycle,feature_kind,membership_mode)
    VALUES($1,NULL,'Independent area fixture',NULL,'DIRECT',2,ST_GeomFromGeoJSON($2),'CATALOG',1,1,'CATALOG','DEVELOPMENT_ADVANCED','BOULDER','AUTOMATIC')`,[placeId,JSON.stringify(point)]);
  await c.query(`INSERT INTO rockdev.discovery_objects(id,boulder_id,initial_kind,location,footprint)
    SELECT $1,id,'BOULDER',location,ST_Buffer(location::geography,2)::geometry FROM rockdev.boulders WHERE id=$2`,[object,placeId]);
  const support=(radius=100)=>areaLearningSupport({kind:'BOULDER',stage:'DEVELOPMENT_ADVANCED',
    spatial:{point,footprint:null,precision:'APPROXIMATE',horizontalUncertaintyMetres:radius,evidenceIds:['source-observation']},
    establishment:[{id:'source-observation',revision:1,origin:'SOURCE',independent:true,scannerDerived:false,uncertain:false,
      withdrawn:false,presence:'PRESENT',position:point,horizontalUncertaintyMetres:radius,citationId:'guidebook:page:1'}]});
  return {placeId,actor,object,point,support};
}
async function scan(c:PoolClient,point:unknown,existingJob?:string){
  const job=existingJob??randomUUID(),candidate=randomUUID(),object=randomUUID();
  if(!existingJob)await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,discoveryDigest(job),
    {configuration:{engine:'POINT_CLOUD_V1'},terrain:{source:{sourceId:'area-fixture',nativeCrs:'EPSG:3763',format:'LAS_LAZ'},cell:{bounds:[-85248,-165376,-84736,-164864]}}}]);
  const payload={score:.5,measurementStatus:{contract:'topomare.rockdev.point-measurement-status.v2'},
    metrics:{heightMetres:4,faceSlopeDegrees:65,prominenceMetres:4},pointEvidence:{surfacePoints:100,facePoints:40,
      competingClassFraction:0,multipleReturnFraction:0,medianPlanarity:.5,medianScattering:.05,elongation:1}};
  await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
    VALUES($1,'BOULDER',ST_GeomFromGeoJSON($2),ST_Buffer(ST_GeomFromGeoJSON($2)::geography,2)::geometry)`,[object,JSON.stringify(point)]);
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
    SELECT $1::uuid,$2::uuid,$3::uuid,$1::text,'BOULDER','LIDAR','POINT_CLOUD_V1','area-fixture',$4,location,footprint,.5,$5,false
    FROM rockdev.discovery_objects WHERE id=$2`,[candidate,object,job,sha,payload]);
  return {job,candidate};
}
describe.skipIf(!file)('independent approximate locations in point-cloud learning',()=>{
  it('learns precise owner evidence once, excludes ambiguous matches, and invalidates withdrawn inputs',async()=>discoveryDatabaseFixture(file!,async c=>{
    const f=await setup(c),s=await scan(c,f.point),id='canonical-object:'+randomUUID();
    const record=ClimbingRecordSchema.parse({id,revision:1,kind:'BOULDER',parentId:'retained-sector',name:'Established object',description:'',visibility:'PUBLIC',
      stage:'DEVELOPMENT_ADVANCED',generated:false,spatial:{point:f.point,footprint:null,precision:'PRECISE',horizontalUncertaintyMetres:1,evidenceIds:['precise-source']},
      sources:[],characteristics:[],media:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null,
      establishment:[{id:'precise-source',revision:1,origin:'SOURCE',independent:true,scannerDerived:false,uncertain:false,withdrawn:false,
        presence:'PRESENT',position:f.point,horizontalUncertaintyMetres:1,citationId:'guidebook:survey:1'}]});
    const page={consumer:'rockdev-cache' as const,through:'1',hasMore:false,entries:[{id,revision:1,available:true,aliases:[id,f.placeId],record}]};
    await c.query('UPDATE rockdev.climbing_cache_state SET configured=true');
    await c.query('SET LOCAL ROLE rockdev_api');await applyClimbingReplica(c,'0',page);
    let inputs=await corePointInputs(c,'BOULDER',pointFeedbackPartition);
    expect(inputs.examples).toHaveLength(1);expect(inputs.unmatched).toEqual([]);
    expect(inputs.examples[0]).toMatchObject({physical_place_id:id,candidate_id:s.candidate,coreEvidence:{placeId:id,evidenceId:'precise-source'}});
    expect(inputs.examples[0]).not.toHaveProperty('observation_id');
    const model='c'.repeat(64),snapshot='d'.repeat(64),evidence=inputs.examples[0]!.coreEvidence;
    await c.query(`INSERT INTO rockdev.discovery_point_rank_models(sha256,kind,snapshot_sha256,snapshot,model)
      VALUES($1,'BOULDER',$2,'{}',$3)`,[model,snapshot,{featureSchema:'point-measurements-v2',weights:[1,...Array(10).fill(0)]}]);
    await c.query(`INSERT INTO rockdev.discovery_point_core_dependencies(model_sha256,place_id,evidence_sha256,candidate_id,scan_job_id)
      VALUES($1,$2,$3,$4,$5)`,[model,id,evidence.evidenceSha256,s.candidate,s.job]);
    await c.query(`INSERT INTO rockdev.discovery_point_rank_active(kind,model_sha256) VALUES('BOULDER',$1)`,[model]);
    const ranked=async()=>Number((await c.query('SELECT rockdev.discovery_point_rank(payload,kind,score) score FROM rockdev.discovery_candidates WHERE id=$1',[s.candidate])).rows[0].score);
    expect(await ranked()).toBeGreaterThan(.5);
    await c.query("UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()-interval '61 seconds'");
    expect(await ranked()).toBe(.5);expect((await corePointInputs(c,'BOULDER',pointFeedbackPartition)).examples).toEqual([]);
    await c.query('UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()');
    await c.query('UPDATE rockdev.climbing_cache_state SET configured=false');
    expect((await c.query("SELECT invalidated FROM rockdev.discovery_point_rank_active WHERE kind='BOULDER'")).rows[0].invalidated).toBe(true);
    await c.query('UPDATE rockdev.climbing_cache_state SET configured=true');
    await c.query("UPDATE rockdev.discovery_point_rank_active SET invalidated=false WHERE kind='BOULDER'");
    await c.query('RESET ROLE');await scan(c,f.point,s.job);await c.query('SET LOCAL ROLE rockdev_api');
    inputs=await corePointInputs(c,'BOULDER',pointFeedbackPartition);
    expect(inputs.examples).toEqual([]);expect(inputs.unmatched[0]).toMatchObject({placeId:id,status:'AMBIGUOUS_MATCH'});
    expect((await c.query('SELECT invalidated FROM rockdev.discovery_point_rank_active WHERE kind=$1',['BOULDER'])).rows[0].invalidated).toBe(true);
    await c.query("UPDATE rockdev.discovery_point_rank_active SET invalidated=false WHERE kind='BOULDER'");
    await applyClimbingReplica(c,'1',{...page,through:'2',entries:[{...page.entries[0]!,revision:2,available:false,record:{...record,revision:2}}]});
    expect((await c.query('SELECT invalidated FROM rockdev.discovery_point_rank_active WHERE kind=$1',['BOULDER'])).rows[0].invalidated).toBe(true);
    expect(await ranked()).toBe(.5);expect((await corePointInputs(c,'BOULDER',pointFeedbackPartition)).examples).toEqual([]);
  }));
  it('takes an owner correction from boulder to cliff under the same id: one row, no boulder learning (11-20)',async()=>discoveryDatabaseFixture(file!,async c=>{
    // Rockingest corrects misread rocks (Ponta Atlântica: Boulder Azul, Blocos de Gulliver, Gaivota) BOULDER→CLIFF as the same id with a new revision.
    const f=await setup(c),s=await scan(c,f.point),id='canonical-object:'+randomUUID();
    const boulder=ClimbingRecordSchema.parse({id,revision:1,kind:'BOULDER',parentId:'retained-sector',name:'Misread rock',description:'',visibility:'PUBLIC',
      stage:'DEVELOPMENT_ADVANCED',generated:false,spatial:{point:f.point,footprint:null,precision:'PRECISE',horizontalUncertaintyMetres:1,evidenceIds:['precise-source']},
      sources:[],characteristics:[],media:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null,
      establishment:[{id:'precise-source',revision:1,origin:'SOURCE',independent:true,scannerDerived:false,uncertain:false,withdrawn:false,
        presence:'PRESENT',position:f.point,horizontalUncertaintyMetres:1,citationId:'guidebook:survey:1'}]});
    const page={consumer:'rockdev-cache' as const,through:'1',hasMore:false,entries:[{id,revision:1,available:true,aliases:[id,f.placeId],record:boulder}]};
    await c.query('UPDATE rockdev.climbing_cache_state SET configured=true');
    await c.query('SET LOCAL ROLE rockdev_api');await applyClimbingReplica(c,'0',page);
    expect((await corePointInputs(c,'BOULDER',pointFeedbackPartition)).examples.map(e=>e.physical_place_id)).toEqual([id]);
    expect(s.candidate).toBeTruthy();
    const cliff=ClimbingRecordSchema.parse({...boulder,revision:2,kind:'CLIFF'});
    await applyClimbingReplica(c,'1',{...page,through:'2',entries:[{...page.entries[0]!,revision:2,record:cliff}]});
    const rows=(await c.query("SELECT revision,record->>'kind' kind FROM rockdev.climbing_cache WHERE id=$1",[id])).rows;
    expect(rows).toEqual([{revision:'2',kind:'CLIFF'}]);
    expect((await corePointInputs(c,'BOULDER',pointFeedbackPartition)).examples).toEqual([]);
    expect((await c.query('SELECT active,kind FROM rockdev.discovery_core_learning_evidence WHERE place_id=$1',[id])).rows.every(r=>r.active===false)).toBe(true);
    expect(Number((await c.query('SELECT count(*) FROM rockdev.discovery_area_learning_evidence WHERE place_id::text=$1 AND active',[id])).rows[0].count)).toBe(0);
  }));
  it('uses canonical area evidence without inventing a boulder and retires it with its owner',async()=>discoveryDatabaseFixture(file!,async c=>{
    const f=await setup(c),s=await scan(c,f.point);
    const polygon=(await c.query('SELECT ST_AsGeoJSON(ST_Buffer(ST_GeomFromGeoJSON($1)::geography,100)::geometry,15)::jsonb polygon',[JSON.stringify(f.point)])).rows[0].polygon;
    const record=ClimbingRecordSchema.parse({id:'source-area:canonical',revision:1,kind:'AREA',parentId:null,name:'Bouldering area',description:'',
      visibility:'PUBLIC',stage:'DEVELOPMENT_ADVANCED',generated:false,spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:['stated-area']},
      sources:[],characteristics:[],media:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null,
      establishment:[{id:'stated-area',revision:1,origin:'SOURCE',independent:true,scannerDerived:false,uncertain:false,withdrawn:false,
        presence:'PRESENT',position:null,horizontalUncertaintyMetres:null,containingArea:polygon,boulderingPresence:'AT_LEAST_ONE',citationId:'guidebook:page:5'}]});
    const page={consumer:'rockdev-cache' as const,through:'1',hasMore:false,entries:[{id:record.id,revision:1,available:true,aliases:['saved-area'],record}]};
    await c.query('UPDATE rockdev.climbing_cache_state SET configured=true');
    await c.query(`INSERT INTO rockdev.discovery_scan_resolutions(resolution_key,generation,kind,job_id,native_crs,cell_x,cell_y,core,assessed,excluded,mask_sha256,provenance)
      SELECT $1,1,'SCAN',$2,3763,-167,-323,area,area,ST_GeomFromText('POLYGON EMPTY',4326),$3,'{}'
      FROM (SELECT ST_Buffer(ST_GeomFromGeoJSON($4)::geography,250)::geometry area) shape`,[randomUUID(),s.job,sha,JSON.stringify(f.point)]);
    await c.query('SET LOCAL ROLE rockdev_api');
    await applyClimbingReplica(c,'0',page);
    expect((await pointAreaBags(c,'BOULDER',pointFeedbackPartition)).map(b=>({id:b.placeId,kind:b.kind,n:b.candidates.length})))
      .toEqual([{id:record.id,kind:'AREA',n:1}]);
    await applyClimbingReplica(c,'1',{...page,through:'2',entries:[{...page.entries[0]!,revision:2,available:false,record:{...record,revision:2}}]});
    expect(await pointAreaBags(c,'BOULDER',pointFeedbackPartition)).toEqual([]);
    await applyClimbingReplica(c,'2',{...page,through:'3'});
    expect((await c.query('SELECT revision,available FROM rockdev.climbing_cache WHERE id=$1',[record.id])).rows[0]).toMatchObject({revision:'2',available:false});
    expect(await pointAreaBags(c,'BOULDER',pointFeedbackPartition)).toEqual([]);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.boulders')).rows[0].n).toBe(1);
  }));
  it('preserves geographic validation and model invalidation in the complete ranker workflow',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await prepareNativeScanner(c,pool);
    const {pointCommunityChecks}=await import('../../../scripts/tests/point-community-fixture.mjs');
    const checks=await pointCommunityChecks(c);expect(checks.length).toBeGreaterThan(10);
    expect(checks.every((check:{passed:boolean})=>check.passed)).toBe(true);
  }),30_000);
  it('requires assessed coverage, keeps candidate labels unknown and excludes duplicate precise places',async()=>discoveryDatabaseFixture(file!,async c=>{
    const f=await setup(c);await writeAreaLearningEvidence(c,f.placeId,'source:fixture',f.support());
    const s=await scan(c,f.point);
    // A completed job or its display extent does not prove observed coverage.
    expect(await pointAreaBags(c,'BOULDER',pointFeedbackPartition)).toEqual([]);
    await c.query(`INSERT INTO rockdev.discovery_scan_resolutions(resolution_key,generation,kind,job_id,native_crs,cell_x,cell_y,core,assessed,excluded,mask_sha256,provenance)
      SELECT $1,1,'SCAN',$2,3763,-167,-323,area,area,ST_GeomFromText('POLYGON EMPTY',4326),$3,'{"fixture":"retained assessed point support"}'
      FROM (SELECT ST_Buffer(ST_GeomFromGeoJSON($4)::geography,250)::geometry area) shape`,[randomUUID(),s.job,sha,JSON.stringify(f.point)]);
    await c.query('SET LOCAL ROLE rockdev_api');
    const bags=await pointAreaBags(c,'BOULDER',pointFeedbackPartition);
    expect(bags).toHaveLength(1);expect(bags[0]).toMatchObject({placeId:f.placeId,scanJobIds:[s.job],candidates:[{id:s.candidate}]});
    expect(bags[0]!.candidates[0]).not.toHaveProperty('presence');
    expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_observations')).rows[0].n).toBe(0);
    expect(await pointAreaBags(c,'BOULDER',pointFeedbackPartition,[f.placeId])).toEqual([]);
    // Candidate measurements and retained coverage can come from separate scans.
    // Both scanners must remain dependencies when a newer candidate is selected.
    await c.query('RESET ROLE');
    const earlier=await scan(c,f.point);
    await c.query('SET LOCAL ROLE rockdev_api');
    const combined=await pointAreaBags(c,'BOULDER',pointFeedbackPartition);
    expect(combined[0]!.scanJobIds).toEqual([s.job,earlier.job].sort());
    expect(combined[0]!.candidates.map(candidate=>candidate.id)).toEqual([earlier.candidate]);
    await writeAreaLearningEvidence(c,f.placeId,'source:fixture',f.support(300));
    expect(await pointAreaBags(c,'BOULDER',pointFeedbackPartition)).toEqual([]);
  }));
  it('invalidates dependent models on a correction or withdrawal without writing absence labels',async()=>discoveryDatabaseFixture(file!,async c=>{
    const f=await setup(c),support=f.support();await c.query('SET LOCAL ROLE rockdev_api');
    await writeAreaLearningEvidence(c,f.placeId,'source:fixture',support);
    const model=discoveryDigest(f.placeId);
    await c.query(`INSERT INTO rockdev.discovery_point_rank_models(sha256,kind,snapshot_sha256,snapshot,model)
      VALUES($1,'BOULDER',$1,'{}',$2)`,[model,{contract:'topomare.rockdev.point-community-ranker.v1',weights:Array(11).fill(0)}]);
    await c.query(`INSERT INTO rockdev.discovery_point_area_dependencies(model_sha256,place_id,evidence_key,evidence_sha256,scan_job_ids)
      VALUES($1,$2,'source:fixture',$3,'{}')`,[model,f.placeId,discoveryDigest(support)]);
    await c.query("INSERT INTO rockdev.discovery_point_rank_active(kind,model_sha256) VALUES('BOULDER',$1)",[model]);
    const invalid=async()=>(await c.query('SELECT invalidated FROM rockdev.discovery_point_rank_active')).rows[0].invalidated;
    await writeAreaLearningEvidence(c,f.placeId,'source:fixture',support);expect(await invalid()).toBe(false);
    await writeAreaLearningEvidence(c,f.placeId,'source:fixture',f.support(200));expect(await invalid()).toBe(true);
    await c.query('UPDATE rockdev.discovery_point_rank_active SET invalidated=false');
    await writeAreaLearningEvidence(c,f.placeId,'source:fixture',{eligible:false,reason:'NO_CURRENT_INDEPENDENT_PRESENCE'});
    expect(await invalid()).toBe(true);
    expect((await c.query('SELECT active FROM rockdev.discovery_area_learning_evidence')).rows[0].active).toBe(false);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_observations')).rows[0].n).toBe(0);
  }));
  it('retains development accuracy and never carries it onto a later unmeasured geometry',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c);await c.query('SET LOCAL ROLE rockdev_api');
    let mutation=randomUUID();await recordPhysicalPosition(c,f.actor,f.placeId,mutation,100);
    await recordPhysicalStage(c,pool,f.actor,f.placeId,mutation,f.object);
    const observation=async()=>(await c.query('SELECT id,observation FROM rockdev.discovery_effective_observations WHERE object_id=$1',[f.object])).rows[0];
    const first=await observation();expect(first.observation.horizontalUncertaintyMetres).toBe(100);
    expect((await c.query("SELECT active FROM rockdev.discovery_area_learning_evidence WHERE evidence_key='development-stage'")).rows[0].active).toBe(true);
    await applyUseFeedback(c,new DiscoveryLearningService(pool));
    expect((await c.query('SELECT state FROM rockdev.discovery_use_feedback WHERE object_id=$1',[f.object])).rows[0].state).toBe('UNUSABLE');
    expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_point_examples')).rows[0].n).toBe(0);
    await c.query('UPDATE rockdev.boulders SET geometry_revision=geometry_revision+1,aggregate_revision=aggregate_revision+1 WHERE id=$1',[f.placeId]);
    mutation=randomUUID();await recordPhysicalStage(c,pool,f.actor,f.placeId,mutation,f.object);
    expect((await observation()).observation.horizontalUncertaintyMetres).toBeNull();
    expect((await c.query("SELECT active FROM rockdev.discovery_area_learning_evidence WHERE evidence_key='development-stage'")).rows[0].active).toBe(false);
    await recordPhysicalPosition(c,f.actor,f.placeId,randomUUID(),2);
    await recordPhysicalStage(c,pool,f.actor,f.placeId,randomUUID(),f.object);
    const precise=(await observation()).observation;
    expect(stageLearningEvidence(precise.lifecycle,'PRESENT',precise.horizontalUncertaintyMetres)).toBe(true);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.physical_place_position_evidence')).rows[0].n).toBe(2);
  }));
});
