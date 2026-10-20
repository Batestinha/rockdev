import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import type {PoolClient} from 'pg';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {applyUseFeedback} from '../src/rockdev/discovery-use-feedback.js';
import {candidatePipelineSettings,publishCandidateImport,updateCandidatePipeline} from '../src/rockdev/candidate-import-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function point(c:PoolClient,x:number,y:number){return (await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point($1,$2),3763),4326),8)::jsonb g',[x,y])).rows[0].g;}
async function polygon(c:PoolClient,b:number[]){return (await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326),8)::jsonb g',b)).rows[0].g;}
const sha=(n:number)=>n.toString(16).padStart(64,'0');

async function setup(c:PoolClient,pool:ConstructorParameters<typeof DiscoveryService>[0]){
  const actor=randomUUID(),discovery=new DiscoveryService(pool);
  await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-candidate-import-test',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
  const places=new RockdevPlaceService(pool,{currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as never);
  await c.query('SET LOCAL ROLE rockdev_api');
  const cave=async(key:string,x:number,y:number)=>({scope:'DIRECT' as const,recordKey:key,location:await point(c,x,y),footprint:null,uncertaintyMetres:25,
    label:`Gruta ${key}`,recordUrl:`https://espeleopt.com/cave.php?id=${key}`,scoreAdjustment:0,details:{verification:'Verificada',developmentMetres:120}});
  const snapshot=(pipeline:'ESPELEO_PT'|'OSM_FEATURES',n:number,records:unknown[])=>({contract:'topomare.rockdev.candidate-import.v1',pipeline,
    sourceSha256:sha(n),sourceUrl:'https://example.test/source',fetchedAt:new Date().toISOString(),records});
  const enable=async(key:'ESPELEO_PT'|'OSM_FEATURES',enabled=true)=>{
    const current=(await candidatePipelineSettings(c)).pipelines.find(p=>p.key===key)!;
    return updateCandidatePipeline(pool,actor,{key,expectedRevision:current.revision,enabled});
  };
  const current=async()=>(await c.query<{id:string;object_id:string;pipeline:string;modalities:string[];payload:Record<string,unknown>;excluded:boolean}>(
    `SELECT e.id,e.object_id,e.payload->>'pipeline' pipeline,e.modalities,e.payload,e.excluded FROM rockdev.discovery_effective_candidate_read(NULL) e
     WHERE e.payload->>'pipeline'<>'LIDAR_SCANNER' ORDER BY e.payload#>>'{origin,label}'`)).rows;
  return {c,pool,actor,places,discovery,cave,snapshot,enable,current};
}

describe.skipIf(!file)('imported candidate pipelines',()=>{
  it('publishes immutable snapshots that are visible only while the pipeline is enabled',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);
    const first=await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',1,[await f.cave('101',30800,-24790),await f.cave('102',31800,-24790)]),f.actor);
    expect(first).toMatchObject({created:true,candidates:2,newObjects:2});
    expect(await f.current()).toEqual([]);
    await f.enable('ESPELEO_PT');
    const rows=await f.current();
    expect(rows.map(r=>r.pipeline)).toEqual(['ESPELEO_PT','ESPELEO_PT']);
    expect(rows[0]!.modalities).toEqual(['EXTERNAL']);
    expect(rows[0]!.payload).toMatchObject({origin:{pipeline:'ESPELEO_PT',label:'Gruta 101',recordUrl:'https://espeleopt.com/cave.php?id=101'}});
    expect(rows[0]!.payload).not.toHaveProperty('scannerRevision');
    expect(rows[0]!.payload.exclusionReasons).not.toContain('BOULDER_HEIGHT_UNVERIFIED');
    // The same source bytes do not create a second snapshot.
    expect(await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',1,[await f.cave('101',30800,-24790)]),f.actor)).toMatchObject({created:false});
    // A later snapshot replaces the current set and keeps identity for records that stay in place.
    await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',2,[await f.cave('101',30810,-24790)]),f.actor);
    const replaced=await f.current();
    expect(replaced).toHaveLength(1);expect(replaced[0]!.object_id).toBe(rows[0]!.object_id);
    // Rows are immutable.
    await c.query('SAVEPOINT immutable');
    await expect(c.query("UPDATE rockdev.discovery_candidates SET score=0 WHERE pipeline='ESPELEO_PT'")).rejects.toThrow();
    await c.query('ROLLBACK TO SAVEPOINT immutable');
    await f.enable('ESPELEO_PT',false);
    expect(await f.current()).toEqual([]);
  }));

  it('merges co-located leads from different pipelines into one physical object',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);await f.enable('ESPELEO_PT');await f.enable('OSM_FEATURES');
    await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',3,[await f.cave('201',30800,-24790)]),f.actor);
    await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',4,[{...await f.cave('node/9',30808,-24790),label:'Gruta (OSM)',
      recordUrl:'https://www.openstreetmap.org/node/9',uncertaintyMetres:10,details:{natural:'cave_entrance'}}]),f.actor);
    const objects=(await c.query("SELECT DISTINCT object_id FROM rockdev.discovery_candidates WHERE pipeline<>'LIDAR_SCANNER'")).rows;
    expect(objects).toHaveLength(1);
    const fused=await f.current();
    expect(fused).toHaveLength(1);
    expect(fused[0]!.payload.importPipelines).toEqual(['ESPELEO_PT','OSM_FEATURES']);
  }));

  it('stores bare-rock areas with their type and never as boulders',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);await f.enable('OSM_FEATURES');
    const footprint=await polygon(c,[30700,-24900,30760,-24840]);
    await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',5,[{scope:'AREA',recordKey:'way/7',areaType:'EXPOSED_BEDROCK',
      location:await point(c,30730,-24870),footprint,label:'Bare rock',recordUrl:'https://www.openstreetmap.org/way/7',scoreAdjustment:0,details:{natural:'bare_rock'}}]),f.actor);
    const [area]=await f.current();
    expect(area!.payload).toMatchObject({areaType:'EXPOSED_BEDROCK'});
    expect((await c.query("SELECT kind,rockdev.discovery_area_type(kind,payload) type FROM rockdev.discovery_candidates WHERE source_record_key='way/7'")).rows)
      .toEqual([{kind:'SCOUTING_AREA',type:'EXPOSED_BEDROCK'}]);
  }));

  it('rejects geometry that is invalid or too large for its scope',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);
    const huge=await polygon(c,[0,0,5000,5000]);
    await expect(publishCandidateImport(pool,f.snapshot('OSM_FEATURES',6,[{scope:'AREA',recordKey:'way/8',areaType:'EXPOSED_BEDROCK',
      location:await point(c,2500,2500),footprint:huge,label:'Too big',recordUrl:null,scoreAdjustment:0,details:{}}]),f.actor))
      .rejects.toMatchObject({code:'candidate_import_geometry'});
  }));

  it('does not turn decisions about imported-only leads into scanner training labels',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool);await f.enable('ESPELEO_PT');
    await publishCandidateImport(pool,f.snapshot('ESPELEO_PT',7,[await f.cave('301',30800,-24790)]),f.actor);
    const [lead]=await f.current();
    await f.places.reviewDiscoveryCandidate(f.actor,lead!.id,{requestId:randomUUID(),expectedObservationRevision:0,lifecycle:'BUSTED',name:'Not a climbing cave'});
    await applyUseFeedback(c,f.discovery.learning);
    expect((await c.query('SELECT state FROM rockdev.discovery_use_feedback WHERE object_id=$1',[lead!.object_id])).rows.map(r=>r.state)).toEqual(['UNUSABLE']);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_point_examples WHERE object_id=$1',[lead!.object_id])).rows[0].n).toBe(0);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_point_proposal_examples WHERE object_id=$1',[lead!.object_id])).rows[0].n).toBe(0);
    expect((await c.query('SELECT rockdev.discovery_object_label_policy($1) p',[lead!.object_id])).rows[0].p).toBe('NONE');
  }));
});

describe.skipIf(!file)('search-area find feedback',()=>{
  async function area(f:Awaited<ReturnType<typeof setup>>,c:PoolClient,pool:ConstructorParameters<typeof DiscoveryService>[0]){
    await f.enable('OSM_FEATURES');
    // A 100 m square with a 20 m hole in its centre.
    const footprint=(await c.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_Difference(ST_MakeEnvelope(30700,-24900,30800,-24800,3763),
      ST_MakeEnvelope(30740,-24860,30760,-24840,3763)),4326),8)::jsonb g`)).rows[0].g;
    await publishCandidateImport(pool,f.snapshot('OSM_FEATURES',11,[{scope:'AREA',recordKey:'way/11',areaType:'EXPOSED_BEDROCK',
      location:await point(c,30710,-24890),footprint,label:'Bare rock',recordUrl:null,scoreAdjustment:0,details:{}}]),f.actor);
    const [row]=await f.current();
    return {id:row!.id,object:row!.object_id};
  }
  const score=async(c:PoolClient,id:string)=>(await c.query<{score:number}>('SELECT score FROM rockdev.discovery_effective_candidate_read(NULL) WHERE id=$1',[id])).rows[0]!.score;
  const boulder=async(f:Awaited<ReturnType<typeof setup>>,c:PoolClient,x:number,y:number)=>(await f.places.createBoulder(f.actor,{mutationId:randomUUID(),
    name:'Found boulder',parentPlaceId:null,expectedParentAggregateRevision:null,featureKind:'BOULDER',location:await point(c,x,y),positionSource:'MANUAL'})).place;

  it('adds the configured increment for each boulder found inside the polygon, excluding holes and outside points, up to the cap',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool),a=await area(f,c,pool),baseline=await score(c,a.id);
    await boulder(f,c,30750,-24850);   // inside the hole
    await boulder(f,c,30900,-24850);   // outside
    expect(await score(c,a.id)).toBeCloseTo(baseline,6);
    await boulder(f,c,30720,-24880);
    expect(await score(c,a.id)).toBeCloseTo(baseline+.04,6);
    expect(await f.discovery.candidate(a.id)).toMatchObject({areaType:'EXPOSED_BEDROCK',areaFeedback:{geometryBasis:'FOOTPRINT',boulderCount:1}});
    for(const x of [30705,30710,30715,30725,30730,30735])await boulder(f,c,x,-24810);
    expect(await score(c,a.id)).toBeCloseTo(Math.min(1,baseline+.2),6);
    expect((await f.discovery.candidate(a.id))?.areaFeedback).toMatchObject({boulderCount:7,scoreContribution:.2});
  }));

  it('does not count busted boulders',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const f=await setup(c,pool),a=await area(f,c,pool),baseline=await score(c,a.id);
    const found=await boulder(f,c,30720,-24880);
    expect(await score(c,a.id)).toBeCloseTo(baseline+.04,6);
    await c.query('RESET ROLE');
    await c.query("UPDATE rockdev.boulders SET standalone_lifecycle='BUSTED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[found.placeId]);
    expect(await score(c,a.id)).toBeCloseTo(baseline,6);
  }));
});
