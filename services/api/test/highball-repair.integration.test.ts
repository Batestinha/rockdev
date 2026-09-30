import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {CollaborationService} from '../src/rockdev/collaboration-service.js';
import type {AccessService} from '../src/access-service.js';
import {repairHighball} from '../../../scripts/repair-problem-highball.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('reviewed Highball removal against isolated PostGIS',()=>{
  it('checks actor, photo anchor, active leases and checksum before preserving other tags/media',async()=>{
    await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const actor=randomUUID(),sha='a'.repeat(64),pixels='b'.repeat(64);
      await client.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'highball-repair-test',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,actor]);
      const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as unknown as AccessService;
      const place=(await new RockdevPlaceService(pool,access).createBoulder(actor,{mutationId:randomUUID(),
        name:'Highball fixture',parentPlaceId:null,expectedParentAggregateRevision:null,featureKind:'BOULDER',
        location:{type:'Point',coordinates:[-8.5,40]},positionSource:'MANUAL'})).place;
      const gateway:RockdevMediaGateway={authorizeUpload:async()=>({uploadUrl:'https://media.example/upload',uploadMethod:'PUT',requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/aa/${sha}`,sha256:sha,byteSize:2048,mimeType:'image/jpeg',width:100,height:100,
          canonicalPixelSha256:pixels,pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:'https://media.example/photo',expiresAt:new Date(Date.now()+60_000).toISOString()})};
      const photos=new RockdevPhotoService(pool,access,gateway);
      const upload=await photos.createUploadIntent(actor,place.placeId,{mutationId:randomUUID(),fileName:'fixture.jpg',
        byteSize:2048,mimeType:'image/jpeg',sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()});
      const photo=await photos.completeUpload(actor,upload.uploadId,{});
      const drawing=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:pixels});
      const problems=[];
      for(const name of ['Capitão',null,null])problems.push(await photos.createLine(actor,drawing.drawingDocumentId,
        {mutationId:randomUUID(),problemName:name,description:'Preserve this',observedAt:new Date().toISOString(),
          characteristics:[{key:'HIGHBALL',valueSchemaVersion:1,value:{}},{key:'LANDING',valueSchemaVersion:1,value:{stars:3}}]}));
      const ids=problems.slice(1).map(p=>p.lineId),service=new CollaborationService(pool);
      const target=(id:string)=>({recordKind:'PROBLEM' as const,recordId:id,fieldKey:'CHARACTERISTIC_HIGHBALL'});
      for(const id of ids){const lease=await service.acquire(actor,target(id),{});await service.release(actor,target(id),lease.leaseId);}
      const input={action:'plan',photoId:photo.photoId,anchorId:problems[0]!.lineId,anchorName:'Capitão',actorId:actor,problemIds:ids};
      await expect(repairHighball(client,{...input,actorId:randomUUID()})).rejects.toThrow('requesting actor');
      await expect(repairHighball(client,{...input,anchorName:'Another photo'})).rejects.toThrow('exact photo anchor');
      await expect(repairHighball(client,{...input,problemIds:[input.anchorId]})).rejects.toThrow('exclude the anchor');
      const plan=await repairHighball(client,input);
      await expect(repairHighball(client,{...input,action:'apply',planSha256:'f'.repeat(64)})).rejects.toThrow('baseline changed');
      const lease=await service.acquire(actor,target(ids[0]!),{});
      await expect(repairHighball(client,input)).rejects.toThrow('editor still holds');
      await service.release(actor,target(ids[0]!),lease.leaseId);
      // A new focus is also part of the reviewed baseline and invalidates it.
      await expect(repairHighball(client,{...input,action:'apply',planSha256:plan.planSha256})).rejects.toThrow('baseline changed');
      const reviewed=await repairHighball(client,input);
      const applied=await repairHighball(client,{...input,action:'apply',planSha256:reviewed.planSha256});
      expect(applied.receipt?.mutations).toHaveLength(2);
      const tags=(await client.query<{subject_id:string;key:string}>(`SELECT subject_id,key FROM rockdev.subject_characteristics
        WHERE subject_id=ANY($1::uuid[]) ORDER BY subject_id,key`,[problems.map(p=>p.lineId)])).rows;
      expect(tags.filter(t=>t.key==='HIGHBALL')).toEqual([{subject_id:input.anchorId,key:'HIGHBALL'}]);
      expect(tags.filter(t=>t.key==='LANDING')).toHaveLength(3);
      expect((await client.query('SELECT canonical_pixel_sha256 FROM rockdev.protected_photos WHERE id=$1',[photo.photoId])).rows).toEqual([{canonical_pixel_sha256:pixels}]);
      expect((await client.query(`SELECT count(*)::int AS count FROM rockdev.collaboration_events
        WHERE record_id=ANY($1::uuid[]) AND event_kind='COMMIT'`,[ids])).rows[0]!.count).toBe(2);
      expect((await client.query(`SELECT count(*)::int AS count FROM rockdev.service_projection_ledger_v6
        WHERE mutation_id=ANY($1::uuid[])`,[applied.receipt!.mutations.map(m=>m.mutationId)])).rows[0]!.count).toBe(2);
      expect((await client.query(`SELECT detail->>'execution' AS execution FROM rockdev.audit_events
        WHERE target_id=$1 AND action='problem.highball_removal_repair'`,[photo.photoId])).rows).toEqual([{execution:'REVIEWED_IMAGE_OPERATOR'}]);
    });
  },30_000);
});
