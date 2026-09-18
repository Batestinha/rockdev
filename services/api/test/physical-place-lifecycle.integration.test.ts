import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {DiscoveryObservationService} from '../src/rockdev/discovery-observation-service.js';
import {DiscoveryLearningService} from '../src/rockdev/discovery-learning-service.js';
import type {AccessService} from '../src/access-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {recordPhysicalStage} from '../src/rockdev/physical-place-stage.js';
import {RockdevOfflineFieldService} from '../src/rockdev/offline-field-service.js';
import {prepareActiveMerginLedgerFixture,finalizeMerginLedgerFixture} from './mergin-provisioning-ledger-fixture.js';
import {mapDigest} from '@topomare/rockdev-map-delivery';
import {reconcilePlaceGroups} from '../src/rockdev/place-grouping.js';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../src/database.js';
import type {RockdevPlaceV4,RockdevPlaceLifecycle} from '@topomare/rockdev-contracts';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const access=(actor:string,allowed=true)=>({currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed})}) as unknown as AccessService;
type Fixture = {c:PoolClient;pool:DatabasePool;actor:string;service:RockdevPlaceService;
 create:(offset:number,kind?:'BOULDER'|'LOW_CLIFF')=>Promise<RockdevPlaceV4>;
 detail:(id:string|null)=>Promise<RockdevPlaceV4>;
 stage:(id:string|null,lifecycle:RockdevPlaceLifecycle)=>ReturnType<RockdevPlaceService['transition']>};
async function fixture(run:(ctx:Fixture)=>Promise<void>){await discoveryDatabaseFixture(file!,async(c,pool)=>{
 const actor=randomUUID();await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-physical-place-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
 const service=new RockdevPlaceService(pool,access(actor));
 const detail=async(id:string|null)=>{if(!id)throw new Error("Expected a saved group");return (await service.detail(actor,id))!.place;};
 const create=async(offset:number,kind:'BOULDER'|'LOW_CLIFF'='BOULDER')=>(await service.createBoulder(actor,{mutationId:randomUUID(),name:`Object ${offset}`,parentPlaceId:null,expectedParentAggregateRevision:null,featureKind:kind,location:{type:'Point',coordinates:[-8.5+offset,40]},positionSource:'MANUAL'})).place;
 const stage=async(id:string|null,lifecycle:RockdevPlaceLifecycle)=>{const p=await detail(id);return service.transition(actor,p.placeId,{mutationId:randomUUID(),expectedAggregateRevision:p.aggregateRevision,lifecycle});};
 await c.query('SET LOCAL ROLE rockdev_api');await run({c,pool,actor,service,create,stage,detail});
});}
describe.skipIf(!file)('physical leaves and sector lifecycle',()=>{
 it('forms transitive 50m sectors only through Early/Advanced objects, then splits when the bridge returns to Potential',async()=>fixture(async({c,create,stage,detail})=>{
  const a=await create(0),b=await create(.0004,'LOW_CLIFF'),d=await create(.0008);
  await stage(a.placeId,'DEVELOPMENT_STARTED');await stage(d.placeId,'DEVELOPMENT_ADVANCED');
  expect((await detail(a.placeId)).parentPlaceId).toBeNull();expect((await detail(d.placeId)).parentPlaceId).toBeNull();
  await stage(b.placeId,'DEVELOPMENT_STARTED');
  const sector=(await detail(a.placeId)).parentPlaceId;expect(sector).not.toBeNull();
  expect((await detail(b.placeId)).parentPlaceId).toBe(sector);expect((await detail(d.placeId)).parentPlaceId).toBe(sector);
  expect(await detail(sector)).toMatchObject({kind:'SECTOR',lifecycle:'DEVELOPMENT_STARTED',groupCounts:{eligible:3,advanced:1}});
  expect(await detail(b.placeId)).toMatchObject({featureKind:'LOW_CLIFF',lifecycle:'DEVELOPMENT_STARTED'});
  await stage(b.placeId,'POTENTIAL_UNVISITED');
  for(const p of [a,b,d])expect((await detail(p.placeId)).parentPlaceId).toBeNull();
  expect((await c.query('SELECT tombstone_reason FROM rockdev.development_place_containers WHERE id=$1',[sector])).rows[0].tombstone_reason).toBe('automatic_sector_retired');
 }));
 it('preserves manual exclusions and split memberships while adding a new qualifying neighbour',async()=>fixture(async({create,stage,detail,service,actor})=>{
  const a=await create(0),b=await create(.0003);await stage(a.placeId,'DEVELOPMENT_STARTED');await stage(b.placeId,'DEVELOPMENT_ADVANCED');
  const sector=(await detail(a.placeId)).parentPlaceId;
  const member=await detail(b.placeId);
  const request={mutationId:randomUUID(),members:[{placeId:b.placeId,expectedAggregateRevision:member.aggregateRevision}],parentPlaceId:null,expectedParentAggregateRevision:null};
  const saved=await service.reconfigureGroups(actor,request);expect(await service.reconfigureGroups(actor,request)).toEqual({...saved,replayed:true});
  const d=await create(.0002);await stage(d.placeId,'DEVELOPMENT_STARTED');
  expect((await detail(a.placeId)).parentPlaceId).toBe(sector);expect((await detail(d.placeId)).parentPlaceId).toBe(sector);
  expect((await detail(b.placeId)).parentPlaceId).toBeNull();
  expect(await detail(sector)).toMatchObject({groupCounts:{eligible:2,advanced:0},groupingMode:'MANUAL'});
 }));
 it('counts unique descendant leaves, excludes Busted, and never accepts a manual group stage',async()=>fixture(async({create,stage,detail,service,actor})=>{
  const a=await create(0),b=await create(.0002),d=await create(.0004);
  await stage(a.placeId,'DEVELOPMENT_ADVANCED');await stage(b.placeId,'DEVELOPMENT_ADVANCED');await stage(d.placeId,'DEVELOPMENT_STARTED');
  const sector=(await detail(a.placeId)).parentPlaceId;
  expect(await detail(sector)).toMatchObject({lifecycle:'DEVELOPMENT_ADVANCED',groupCounts:{eligible:3,advanced:2}});
  await stage(a.placeId,'BUSTED');expect((await detail(a.placeId)).lifecycle).toBe('BUSTED');
  const current=(await detail(b.placeId)).parentPlaceId;
  expect(await detail(current)).toMatchObject({lifecycle:'DEVELOPMENT_STARTED',groupCounts:{eligible:2,advanced:1}});
  await expect(stage(current,'POTENTIAL_UNVISITED')).rejects.toThrow(/derived/);
  const potential=await create(.0001);const p=await detail(potential.placeId),group=await detail(current);
  await service.reconfigureGroups(actor,{mutationId:randomUUID(),members:[{placeId:p.placeId,expectedAggregateRevision:p.aggregateRevision}],parentPlaceId:current,expectedParentAggregateRevision:group.aggregateRevision});
  expect(await detail(current)).toMatchObject({groupCounts:{eligible:3,advanced:1}});
 }));
 it('corrects saved stages from source evidence atomically and checks transition permission',async()=>fixture(async({c,pool,actor,service,create,stage,detail})=>{
  const p=await create(0);await stage(p.placeId,'DEVELOPMENT_ADVANCED');
  const object=(await c.query('SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1',[p.placeId])).rows[0].id;
  const scene=randomUUID();await c.query(`INSERT INTO rockdev.discovery_scenes(id,source_sha256,modality,spatial_group,partition,registration,registration_sha256,bounds)
    VALUES($1,$2,'VISUAL','fixture','TRAIN','{}',$2,ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326))`,[scene,'a'.repeat(64)]);
  const learning=new DiscoveryLearningService(pool),observations=new DiscoveryObservationService(pool,learning,service.correctFromObservation.bind(service));
  const observe=async(presence:string,serviceOverride=observations)=>{const revision=(await c.query('SELECT max(revision)::int n FROM rockdev.discovery_observations WHERE object_id=$1',[object])).rows[0].n;
    return serviceOverride.observe(actor,{requestId:randomUUID(),objectId:object,expectedRevision:revision,method:'IMAGERY',sceneId:scene,presence,kind:'BOULDER',location:p.location,observedAt:new Date().toISOString()});};
  await observe('ABSENT');expect((await detail(p.placeId)).lifecycle).toBe('BUSTED');
  const denied=new RockdevPlaceService(pool,access(actor,false));
  await expect(observe('PRESENT',new DiscoveryObservationService(pool,learning,denied.correctFromObservation.bind(denied)))).rejects.toThrow(/permission|denied|missing rockdev/i);
  expect((await detail(p.placeId)).lifecycle).toBe('BUSTED');
  await observe('PRESENT');expect((await detail(p.placeId)).lifecycle).toBe('POTENTIAL_UNVISITED');
  await stage(p.placeId,'DEVELOPMENT_ADVANCED');await observe('PRESENT');expect((await detail(p.placeId)).lifecycle).toBe('DEVELOPMENT_ADVANCED');
 }));

 it('records native worker stage decisions and projects derived grouping with restricted worker privileges',async()=>fixture(async({c,pool,actor,create,stage})=>{
  const a=await create(0),b=await create(.0003,'LOW_CLIFF');await stage(a.placeId,'DEVELOPMENT_STARTED');
  await c.query('SET LOCAL ROLE rockdev_mergin_worker');
  const mutation=randomUUID();
  await c.query("UPDATE rockdev.boulders SET standalone_lifecycle='DEVELOPMENT_ADVANCED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[b.placeId]);
  await recordPhysicalStage(c,pool,actor,b.placeId,mutation);await reconcilePlaceGroups(c,actor,mutation);
  const group=(await c.query('SELECT parent_place_id FROM rockdev.boulders WHERE id=$1',[b.placeId])).rows[0].parent_place_id;
  expect(group).toBeTruthy();
  const projected=(await c.query("SELECT place_snapshot FROM rockdev.field_projection_intents WHERE boulder_id=$1 ORDER BY place_aggregate_revision DESC LIMIT 1",[b.placeId])).rows[0].place_snapshot;
  expect(projected).toMatchObject({schemaVersion:4,featureKind:'LOW_CLIFF',lifecycle:'DEVELOPMENT_ADVANCED',parentFeatureId:group});
  await c.query("UPDATE rockdev.boulders SET standalone_lifecycle='BUSTED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[b.placeId]);
  await recordPhysicalStage(c,pool,actor,b.placeId,randomUUID());
  expect((await c.query("SELECT presence,method FROM rockdev.discovery_effective_observations WHERE object_id IN (SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1)",[b.placeId])).rows[0]).toMatchObject({presence:'ABSENT',method:'PLACE_STAGE'});
 }));
 it('recomputes automatic membership after relocation and keeps the largest surviving component identity',async()=>fixture(async({create,stage,detail,service,actor})=>{
  const a=await create(0),b=await create(.0002),d=await create(.0004);
  for(const p of [a,b,d])await stage(p.placeId,'DEVELOPMENT_STARTED');
  const oldGroup=(await detail(a.placeId)).parentPlaceId;
  const current=await detail(d.placeId);
  await service.positionBoulder(actor,d.placeId,{mutationId:randomUUID(),expectedAggregateRevision:current.aggregateRevision,
    expectedGeometryRevision:current.geometryRevision,location:{type:'Point',coordinates:[-8.49,40]},positionSource:'MANUAL',reason:'Corrected survey point'});
  expect((await detail(d.placeId)).parentPlaceId).toBeNull();
  expect((await detail(a.placeId)).parentPlaceId).toBe(oldGroup);
  expect(await detail(oldGroup)).toMatchObject({groupCounts:{eligible:2,advanced:0}});
 }));
 it('keeps an explicit split separate despite proximity and retains the source group history after merging',async()=>fixture(async({c,create,stage,detail,service,actor})=>{
  const objects=[await create(0),await create(.0002),await create(.0004)];
  for(const p of objects)await stage(p.placeId,'DEVELOPMENT_STARTED');
  const original=(await detail(objects[0]!.placeId)).parentPlaceId;
  const selected=await detail(objects[2]!.placeId);
  await service.reconfigureGroups(actor,{mutationId:randomUUID(),members:[{placeId:selected.placeId,expectedAggregateRevision:selected.aggregateRevision}],parentPlaceId:null,expectedParentAggregateRevision:null,newSectorName:'Separated sector'});
  const separate=(await detail(selected.placeId)).parentPlaceId;
  expect(separate).not.toBe(original);
  const neighbour=await create(.0003);await stage(neighbour.placeId,'DEVELOPMENT_ADVANCED');
  expect((await detail(selected.placeId)).parentPlaceId).toBe(separate);
  const members=(await c.query('SELECT id,aggregate_revision FROM rockdev.boulders WHERE parent_place_id=$1',[separate])).rows;
  await service.reconfigureGroups(actor,{mutationId:randomUUID(),members:members.map(p=>({placeId:p.id,expectedAggregateRevision:Number(p.aggregate_revision)})),parentPlaceId:original,expectedParentAggregateRevision:(await detail(original)).aggregateRevision});
  expect((await detail(selected.placeId)).parentPlaceId).toBe(original);
  expect((await c.query('SELECT tombstone_reason FROM rockdev.development_place_containers WHERE id=$1',[separate])).rows[0]).toEqual({tombstone_reason:'group_merged'});
 }));

 it('admits field-v4 offline batches and projects native short-cliff membership back to the same feature',async()=>fixture(async({c,pool,actor,create,stage})=>{
  await c.query('SET LOCAL ROLE rockdev_operator');
  const project='rockdev-field-v4',provider='lifecycle-fixture',upstream=randomUUID(),path='topomare/'+project,secret='secret://fixture/'+actor;
  const ledger=await prepareActiveMerginLedgerFixture(pool,{providerNamespace:provider,workspaceName:'topomare',actorUserId:actor,
    accounts:[{userId:actor,upstreamUserId:101,credentialSecretRef:secret}],
    projects:[{projectId:project,upstreamProjectId:upstream,projectPath:path,fieldSchemaVersion:project,creatorUpstreamUserId:101,
      memberships:[{userId:actor,upstreamUserId:101,role:'writer'}]}]});
  await c.query("SELECT rockdev.apply_mergin_account_projection($1,$2,101,$3,$1,$4)",[actor,provider,secret,ledger.accountCreateOperations.get(actor)]);
  await c.query("SELECT rockdev.register_mergin_project($1,$2,$3,$4,$1,$5,$6,false)",[project,provider,upstream,path,actor,ledger.projectCreateOperations.get(project)]);
  await c.query("SELECT rockdev.apply_mergin_project_membership($1,$2,101,'writer',$2,$3)",[project,actor,ledger.membershipGrantOperations.get(project+':'+actor)]);
  await c.query("SELECT rockdev.activate_mergin_project($1,$2)",[project,actor]);await finalizeMerginLedgerFixture(pool,ledger.runId,actor);
  await c.query("SELECT rockdev.record_field_project_route($1,$2,$2,true,$3,'Isolated field-v4 fixture')",[randomUUID(),project,actor]);
  await c.query('RESET ROLE');
  const native={schemaVersion:1,provenanceKind:'MERGIN_NATIVE_EMPTY_V0',providerNamespace:provider,upstreamProjectId:upstream,
    projectPath:path,projectVersion:0,versionManifestSha256:'b'.repeat(64),merginAuthor:'tm-'+actor.replaceAll('-',''),changes:[]};
  await c.query(`INSERT INTO rockdev.intake_batches(project_id,project_version,field_schema_version,changeset_sha256,version_manifest_sha256,
    mergin_author,actor_user_id,payload,outcome,provenance_kind,change_count,applied_count,quarantined_count)
    VALUES($1,0,$1,$2,$3,$4,$5,$6,'APPLIED','MERGIN_NATIVE_EMPTY_V0',0,0,0)`,[project,mapDigest(native),native.versionManifestSha256,native.merginAuthor,actor,native]);
  await c.query('UPDATE rockdev.intake_batches SET finalized_at=clock_timestamp() WHERE project_id=$1 AND project_version=0',[project]);
  await c.query('SET LOCAL ROLE rockdev_api');
  const batch={schemaVersion:5,contract:'topomare.rockdev.offline-sync.v5',fieldSchemaVersion:project,batchId:randomUUID(),deviceId:randomUUID(),sequence:1,
    projectId:project,baseProjectVersion:0,createdAt:new Date().toISOString(),submissionState:'NEVER_ATTEMPTED',objects:[],
    operations:[{kind:'PLACE_CREATE',operationId:randomUUID(),featureId:randomUUID(),placeKind:'BOULDER',featureKind:'LOW_CLIFF',parent:null,
      name:'Offline short cliff',location:{type:'Point',coordinates:[-8.5,40]},observedAt:new Date().toISOString()}]};
  const offline=new RockdevOfflineFieldService(pool,access(actor));
  expect(await offline.submitBatchV4(actor,batch)).toMatchObject({stage:'QUEUED',replayed:false});
  expect(await offline.submitBatchV4(actor,batch)).toMatchObject({stage:'QUEUED',replayed:true});
  const neighbour=await create(.0003);await stage(neighbour.placeId,'DEVELOPMENT_STARTED');
  await c.query('SET LOCAL ROLE rockdev_mergin_worker');
  const physical=randomUUID(),feature=randomUUID();
  await c.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,source_project_id,source_feature_id,current_source_version,created_by,
    place_epoch,parent_place_id,location,position_source,creation_origin,standalone_lifecycle,feature_kind)
    VALUES($1,NULL,'Native short cliff','MERGIN',$2,$3,0,$4,2,NULL,ST_SetSRID(ST_Point(-8.5,40),4326),'MERGIN','MERGIN','DEVELOPMENT_ADVANCED','LOW_CLIFF')`,[physical,project,feature,actor]);
  await recordPhysicalStage(c,pool,actor,physical,randomUUID());await reconcilePlaceGroups(c,actor,randomUUID());
  const projection=(await c.query('SELECT source_feature_id,place_snapshot FROM rockdev.field_projection_intents WHERE boulder_id=$1 ORDER BY place_aggregate_revision DESC LIMIT 1',[physical])).rows[0];
  expect(projection.source_feature_id).toBe(feature);expect(projection.place_snapshot).toMatchObject({featureKind:'LOW_CLIFF',lifecycle:'DEVELOPMENT_ADVANCED',parentFeatureId:expect.any(String)});
 }));

 it('derives Region and Area stages from leaf votes instead of votes by child group',async()=>fixture(async({c,actor,create,stage,detail,service})=>{
  const group=async(kind:string,parent:string|null,depth:number)=>{
    const id=randomUUID();await c.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by)
      VALUES($1,$2::rockdev.place_kind,$3,$4,$2::text,'DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),'CURATED','DIRECT',$5)`,[id,kind,parent,depth,actor]);return id;
  };
  const region=await group('REGION',null,0),area=await group('AREA',region,1),large=await group('SECTOR',area,2),small=await group('SECTOR',area,2);
  const members=[];
  for(let index=0;index<5;index++)members.push(await create(index*.0001));
  for(const [parent,objects] of [[large,members.slice(0,4)],[small,members.slice(4)]] as const){
    await service.reconfigureGroups(actor,{mutationId:randomUUID(),members:objects.map(p=>({placeId:p.placeId,expectedAggregateRevision:p.aggregateRevision})),parentPlaceId:parent,expectedParentAggregateRevision:(await detail(parent)).aggregateRevision});
  }
  for(const [index,p] of members.entries())await stage(p.placeId,index<3?'DEVELOPMENT_ADVANCED':'DEVELOPMENT_STARTED');
  for(const id of [region,area])expect(await detail(id)).toMatchObject({lifecycle:'DEVELOPMENT_ADVANCED',groupCounts:{eligible:5,advanced:3}});
  await stage(members[0]!.placeId,'BUSTED');
  for(const id of [region,area])expect(await detail(id)).toMatchObject({lifecycle:'DEVELOPMENT_STARTED',groupCounts:{eligible:4,advanced:2}});
 }));
 it('respects separate Region boundaries and keeps curated sector boundaries fixed',async()=>fixture(async({c,actor,create,stage,detail,service})=>{
  for(const [west,east] of [[-8.501,-8.50001],[-8.49999,-8.499]])await c.query(`INSERT INTO rockdev.development_place_containers(id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by)
    VALUES($1,'REGION',0,'Boundary fixture','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(($2::double precision+$3::double precision)/2,40),4326),ST_MakeEnvelope($2,39.999,$3,40.001,4326),'CURATED','DIRECT',$4)`,[randomUUID(),west,east,actor]);
  const left=await create(-.0001),right=await create(.0001);
  await stage(left.placeId,'DEVELOPMENT_STARTED');await stage(right.placeId,'DEVELOPMENT_STARTED');
  expect((await detail(left.placeId)).parentPlaceId).toBeNull();expect((await detail(right.placeId)).parentPlaceId).toBeNull();
  const partner=await create(-.0002);await stage(partner.placeId,'DEVELOPMENT_STARTED');
  const sector=await detail((await detail(left.placeId)).parentPlaceId);
  const footprint={type:'Polygon',coordinates:[[[-8.50025,39.9999],[-8.50005,39.9999],[-8.50005,40.0001],[-8.50025,40.0001],[-8.50025,39.9999]]]};
  await service.updateGeometry(actor,sector.placeId,{mutationId:randomUUID(),expectedAggregateRevision:sector.aggregateRevision,expectedGeometryRevision:sector.geometryRevision,
    labelPoint:{type:'Point',coordinates:[-8.50015,40]},footprint,reason:'Manually confirmed boundary'});
  const outside=await create(-.0004);await stage(outside.placeId,'DEVELOPMENT_ADVANCED');
  expect((await detail(outside.placeId)).parentPlaceId).toBeNull();
  expect(await detail(sector.placeId)).toMatchObject({footprintMode:'CURATED',footprint,groupingMode:'MANUAL',groupCounts:{eligible:2,advanced:0}});
 }));
});
