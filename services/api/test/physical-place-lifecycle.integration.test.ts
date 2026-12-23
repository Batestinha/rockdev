import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {RockdevTopoWorkflowService} from '../src/rockdev/topo-workflow-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const sha='a'.repeat(64),pixel='b'.repeat(64);
const gateway:RockdevMediaGateway={
  authorizeUpload:async()=>({uploadUrl:'https://media.example/upload',uploadMethod:'PUT',requiredHeaders:{}}),
  finalizeUpload:async()=>({objectKey:`sha256/aa/${sha}`,sha256:sha,byteSize:2048,mimeType:'image/jpeg',width:100,
    height:100,canonicalPixelSha256:pixel,pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
  authorizeRead:async()=>({url:'https://media.example/photo',expiresAt:new Date(Date.now()+60000).toISOString()}),
};

describe.skipIf(!file)('current physical place lifecycle against PostgreSQL',()=>{
  it('derives development from photos, keeps it without problems, and recalculates on archive and restore',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),access={check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:actor})} as never;
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-physical-stage-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",
        [sha,actor]);
      const places=new RockdevPlaceService(pool,access),photos=new RockdevPhotoService(pool,access,gateway);
      const created=await places.createBoulder(actor,{mutationId:randomUUID(),name:'Field boulder',parentPlaceId:null,
        expectedParentAggregateRevision:null,location:{type:'Point',coordinates:[-8.5,40]},positionSource:'MANUAL'});
      const storedStage=async()=> (await owner.query('SELECT standalone_lifecycle FROM rockdev.boulders WHERE id=$1',[created.place.placeId])).rows[0].standalone_lifecycle;
      expect(await storedStage()).toBe('POTENTIAL_UNVISITED');
      expect(created.place).toMatchObject({lifecycle:'DEVELOPMENT_STARTED',depth:3});
      const parentId=created.place.parentPlaceId!;
      expect((await places.detail(actor,parentId))?.place).toMatchObject({kind:'SECTOR',lifecycle:'DEVELOPMENT_STARTED'});
      await expect(places.transition(actor,created.place.placeId,{mutationId:randomUUID(),
        expectedAggregateRevision:created.place.aggregateRevision,lifecycle:'DEVELOPMENT_STARTED'}))
        .rejects.toMatchObject({code:'invalid_place_kind'});
      const upload=await photos.createUploadIntent(actor,created.place.placeId,{mutationId:randomUUID(),fileName:'fixture.jpg',
        byteSize:2048,mimeType:'image/jpeg',sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()});
      const photo=await photos.completeUpload(actor,upload.uploadId,{});
      expect((await places.detail(actor,created.place.placeId))?.place.lifecycle).toBe('DEVELOPMENT_STARTED');
      expect((await owner.query('SELECT active_photo_count FROM rockdev.automatic_publication_decisions WHERE boulder_id=$1',[created.place.placeId])).rows[0].active_photo_count).toBe(1);
      const drawing=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:pixel});
      const line=await photos.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:'Line one',
        description:'Start low',observedAt:new Date().toISOString(),characteristics:[]});
      expect((await places.detail(actor,created.place.placeId))?.place.lifecycle).toBe('DEVELOPMENT_STARTED');
      expect((await places.detail(actor,parentId))?.place.lifecycle).toBe('DEVELOPMENT_STARTED');
      const topo=new RockdevTopoWorkflowService(pool,photos);
      await topo.archiveProblem(actor,line.lineId,{mutationId:randomUUID(),reason:'Fixture archive'});
      expect((await places.detail(actor,created.place.placeId))?.place.lifecycle).toBe('DEVELOPMENT_STARTED');
      await owner.query("UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,archive_reason='Fixture archive' WHERE boulder_id=$1",[created.place.placeId,actor]);
      expect(await storedStage()).toBe('POTENTIAL_UNVISITED');
      expect((await places.detail(actor,created.place.placeId))?.place.lifecycle).toBe('DEVELOPMENT_STARTED');
      expect((await places.detail(actor,parentId))?.place.lifecycle).toBe('DEVELOPMENT_STARTED');
      await owner.query('UPDATE rockdev.photo_submissions SET archived_at=NULL,archived_by=NULL,archive_reason=NULL WHERE boulder_id=$1',[created.place.placeId]);
      await topo.restoreProblem(actor,line.lineId,{mutationId:randomUUID(),reason:'Fixture restore'});
      expect((await places.detail(actor,created.place.placeId))?.place.lifecycle).toBe('DEVELOPMENT_STARTED');
      expect((await owner.query('SELECT count(*)::int n FROM rockdev.automatic_stage_events WHERE boulder_id=$1',
        [created.place.placeId])).rows[0].n).toBe(3);
    });
  },30_000);
});
