import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../src/database.js';
import type {AccessService} from '../src/access-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {reconcilePlaceGroups} from '../src/rockdev/place-grouping.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {RockdevTopoWorkflowService} from '../src/rockdev/topo-workflow-service.js';
import {RockdevPromotionService} from '../src/rockdev/promotion-service.js';
import {RockdevOfflineFieldService} from '../src/rockdev/offline-field-service.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const actor=randomUUID();
const access={check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:actor})} as unknown as AccessService;
const gateway:RockdevMediaGateway={
  authorizeUpload:async()=>({uploadUrl:'https://media.example/upload',uploadMethod:'PUT',requiredHeaders:{}}),
  finalizeUpload:async()=>({objectKey:`sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:2048,mimeType:'image/jpeg',
    width:100,height:100,canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
  authorizeRead:async()=>({url:'https://media.example/photo',expiresAt:new Date(Date.now()+60000).toISOString()}),
};
async function fixture(run:(owner:PoolClient,pool:DatabasePool)=>Promise<void>){
  await discoveryDatabaseFixture(file!,async(owner,pool)=>{
    await owner.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-automatic-hierarchy',$2::uuid)
      WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actor]);
    await run(owner,pool);
  });
}
async function boulder(client:PoolClient,metres:number,base=-8.5){
  const id=randomUUID();await client.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,
    location,position_source,creation_origin,standalone_lifecycle,feature_kind)
    VALUES($1,NULL,$2,'DIRECT',$3,2,ST_Project(ST_SetSRID(ST_Point($4,40),4326)::geography,
      $5::double precision,pi()/2)::geometry,'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,
    [id,`Boulder ${id.slice(0,8)}`,actor,base,metres]);return id;
}
async function hierarchy(client:PoolClient,ids:string[]){return (await client.query<{id:string;sector:string;area:string;region:string;stage:string}>(`
 SELECT b.id,b.parent_place_id sector,s.parent_id area,a.parent_id region,b.standalone_lifecycle::text stage
 FROM rockdev.boulders b LEFT JOIN rockdev.development_place_containers s ON s.id=b.parent_place_id
 LEFT JOIN rockdev.development_place_containers a ON a.id=s.parent_id WHERE b.id=ANY($1::uuid[])
 ORDER BY b.id`,[ids])).rows;}

describe.skipIf(!file)('automatic hierarchy and problem stages',()=>{
  it('creates and retires a singleton hierarchy through direct Boulder mutations',async()=>fixture(async(owner,pool)=>{
    const service=new RockdevPlaceService(pool,access);
    await expect(service.createPointProposal(actor,{kind:'REGION',mutationId:randomUUID(),name:'Manual region',
      location:{type:'Point',coordinates:[-4.5,40]}})).rejects.toMatchObject({code:'invalid_place_kind'});
    const created=await service.createBoulder(actor,{mutationId:randomUUID(),name:'Direct singleton',
      parentPlaceId:null,expectedParentAggregateRevision:null,location:{type:'Point',coordinates:[-4.5,40]},
      positionSource:'MANUAL'});
    const row=(await hierarchy(owner,[created.place.placeId]))[0]!;
    expect(row.sector&&row.area&&row.region).toBeTruthy();
    await service.delete(actor,created.place.placeId,{mutationId:randomUUID(),
      expectedAggregateRevision:created.place.aggregateRevision});
    expect((await owner.query(`SELECT count(*)::int active FROM rockdev.development_place_containers
      WHERE id=ANY($1::uuid[]) AND tombstoned_at IS NULL`,[[row.sector,row.area,row.region]])).rows[0]!.active).toBe(0);
  }));
  it('joins Area and Region footprints at their distance limits',async()=>fixture(async(owner)=>{
    const ids=[await boulder(owner,0,-5.5),await boulder(owner,549.9,-5.5),
      await boulder(owner,5599.8,-5.5),await boulder(owner,17000,-5.5)];
    await reconcilePlaceGroups(owner,actor,randomUUID());
    const rows=await hierarchy(owner,ids);
    const byId=new Map(rows.map(row=>[row.id,row]));
    expect(byId.get(ids[0]!)!.sector).not.toBe(byId.get(ids[1]!)!.sector);
    expect(byId.get(ids[0]!)!.area).toBe(byId.get(ids[1]!)!.area);
    expect(byId.get(ids[0]!)!.region).toBe(byId.get(ids[2]!)!.region);
    expect(byId.get(ids[3]!)!.region).not.toBe(byId.get(ids[0]!)!.region);
  }));

  it('rejects new offline manual group creation before projection',async()=>fixture(async(owner,pool)=>{
    const service=new RockdevOfflineFieldService(pool,access);
    const invoke=(service as unknown as {requireCurrentReferences:(client:PoolClient,actor:string,batch:unknown)=>Promise<void>}).requireCurrentReferences.bind(service);
    await expect(invoke(owner,actor,{schemaVersion:7,projectId:randomUUID(),objects:[],operations:[{
      kind:'PLACE_CREATE',placeKind:'AREA',parent:null,operationId:randomUUID(),featureId:randomUUID(),name:'Manual Area'
    }]})).rejects.toMatchObject({code:'batch_not_uploadable'});
  }));

  it('creates singleton groups, joins transitive 50 m neighbours, and retains identities on split',async()=>fixture(async(owner)=>{
    const ids=[await boulder(owner,0,-6.5),await boulder(owner,50,-6.5),
      await boulder(owner,100,-6.5),await boulder(owner,1000,-6.5)];
    await reconcilePlaceGroups(owner,actor,randomUUID());
    const first=await hierarchy(owner,ids);
    expect(first.every(row=>row.sector&&row.area&&row.region)).toBe(true);
    expect(new Set(first.map(row=>row.sector)).size).toBe(2);
    expect(new Set(first.map(row=>row.region)).size).toBe(1);
    const connected=first.filter(row=>row.sector===first.find(candidate=>first.filter(other=>other.sector===candidate.sector).length===3)!.sector);
    expect(connected.length).toBe(3);
    const moved=connected[1]!.id;
    await owner.query(`UPDATE rockdev.boulders SET location=ST_Project(ST_SetSRID(ST_Point(-6.5,40),4326)::geography,
      300::double precision,pi()/2)::geometry,aggregate_revision=aggregate_revision+1,
      geometry_revision=geometry_revision+1 WHERE id=$1`,[moved]);
    await reconcilePlaceGroups(owner,actor,randomUUID());
    const after=await hierarchy(owner,ids);
    expect(after.find(row=>row.id===moved)!.sector).not.toBe(connected[0]!.sector);
    expect(after.some(row=>row.sector===connected[0]!.sector)).toBe(true);
    expect((await owner.query(`SELECT count(*)::int n FROM rockdev.place_grouping_events
      WHERE kind='AUTOMATIC' AND detail ? 'moves'`)).rows[0].n).toBeGreaterThan(0);
  }));

  it('raises a photographed boulder to Early, keeps Advanced while a photo is active, and filters the Catalog graph',async()=>fixture(async(owner,pool)=>{
    const developed=await boulder(owner,0,-7.5),potential=await boulder(owner,20,-7.5);
    await reconcilePlaceGroups(owner,actor,randomUUID());
    const group=(await hierarchy(owner,[developed]))[0]!.region;
    const promotion=new RockdevPromotionService(pool,access,{submitSealedPlaceSnapshot:async()=>{throw Error('unused')}});
    expect(await promotion.readiness(actor,group)).toMatchObject({ready:false,includedBoulders:0,excludedBoulders:2});
    const photo=new RockdevPhotoService(pool,access,gateway);
    await owner.query('SET LOCAL ROLE rockdev_api');
    const upload=await photo.createUploadIntent(actor,developed,{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,
      mimeType:'image/jpeg',sha256:'a'.repeat(64),width:100,height:100,capturedAt:new Date().toISOString()});
    const saved=await photo.completeUpload(actor,upload.uploadId,{});
    const drawing=await photo.startTopo(actor,saved.photoId,{expectedBackgroundPixelSha256:'b'.repeat(64)});
    const created=await photo.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:'Test problem',
      description:'Start low',observedAt:new Date().toISOString(),characteristics:[]});
    expect((await hierarchy(owner,[developed]))[0]!.stage).toBe('DEVELOPMENT_STARTED');
    expect(await promotion.readiness(actor,developed)).toMatchObject({ready:false,includedBoulders:0,excludedBoulders:1});
    await owner.query('RESET ROLE');
    await owner.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),
      drawpile_session_ulid='01j5a7b8c9d0e1f2g3h4jkmnpq',drawpile_photo_layer_id=1 WHERE id=$1`,[drawing.drawingDocumentId]);
    await owner.query('SET LOCAL ROLE rockdev_api');
    await owner.query(`UPDATE rockdev.boulders SET standalone_lifecycle='DEVELOPMENT_ADVANCED',
      aggregate_revision=aggregate_revision+1 WHERE id=$1`,[developed]);
    const second=await photo.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:'Second problem',
      description:'A second independent line',observedAt:new Date().toISOString(),characteristics:[]});
    const ready=await promotion.readiness(actor,group);
    expect(ready).toMatchObject({includedBoulders:1,excludedBoulders:1,ready:false});
    const graph=await (promotion as unknown as {loadPlacePromotionGraph:(client:PoolClient,id:string,lock:boolean)=>Promise<{
      subtree:Array<{place:{kind:string;placeId:string}}>}>}).loadPlacePromotionGraph(owner,group,false);
    expect(graph.subtree.filter(item=>item.place.kind==='BOULDER').map(item=>item.place.placeId)).toEqual([developed]);
    const topo=new RockdevTopoWorkflowService(pool,photo);
    await topo.archiveProblem(actor,created.lineId,{mutationId:randomUUID(),reason:'Archived in test'});
    expect((await hierarchy(owner,[developed]))[0]!.stage).toBe('DEVELOPMENT_ADVANCED');
    await topo.archiveProblem(actor,second.lineId,{mutationId:randomUUID(),reason:'Last problem archived in test'});
    // Since migration 345 the active photo, not the problem count, holds the development stage.
    expect((await hierarchy(owner,[developed]))[0]!.stage).toBe('DEVELOPMENT_ADVANCED');
    await owner.query('RESET ROLE');
    await owner.query(`UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,
      archive_reason='Photo archived in test' WHERE boulder_id=$1`,[developed,actor]);
    await owner.query('SET LOCAL ROLE rockdev_api');
    expect((await hierarchy(owner,[developed]))[0]!.stage).toBe('POTENTIAL_UNVISITED');
    expect((await owner.query(`SELECT previous_stage::text,next_stage::text FROM rockdev.automatic_stage_events
      WHERE boulder_id=$1 ORDER BY occurred_at`,[developed])).rows).toEqual([
      {previous_stage:'POTENTIAL_UNVISITED',next_stage:'DEVELOPMENT_STARTED'},
      {previous_stage:'DEVELOPMENT_ADVANCED',next_stage:'POTENTIAL_UNVISITED'}]);
    await owner.query(`UPDATE rockdev.boulders SET standalone_lifecycle='BUSTED',aggregate_revision=aggregate_revision+1
      WHERE id=$1`,[developed]);
    expect((await hierarchy(owner,[developed]))[0]!.stage).toBe('BUSTED');
    await reconcilePlaceGroups(owner,actor,randomUUID());
    expect((await hierarchy(owner,[developed]))[0]!.sector).toBeNull();
    await topo.restoreProblem(actor,created.lineId,{mutationId:randomUUID(),reason:'Restored in test'});
    expect((await hierarchy(owner,[developed]))[0]!.stage).toBe('BUSTED');
    await owner.query('RESET ROLE');
    await owner.query('UPDATE rockdev.photo_submissions SET archived_at=NULL,archived_by=NULL,archive_reason=NULL WHERE boulder_id=$1',[developed]);
    await owner.query('SET LOCAL ROLE rockdev_api');
    expect((await hierarchy(owner,[developed]))[0]!.stage).toBe('DEVELOPMENT_STARTED');
    await reconcilePlaceGroups(owner,actor,randomUUID());
    expect((await hierarchy(owner,[developed]))[0]!.sector).not.toBeNull();
  }));
});
