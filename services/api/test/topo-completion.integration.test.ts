import {numberedPresentation} from './numbered-presentation-fixture.js';
import {createHash,randomUUID} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {DrawingRevisionResultSchema,CatalogManagedPublicationResponseSchema} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {RockdevTopoWorkflowService} from '../src/rockdev/topo-workflow-service.js';
import {DrawingRevisionWorker} from '../src/rockdev/drawing-revision-worker.js';
import {RockdevManagedCatalogService} from '../src/rockdev/managed-catalog-service.js';
import type {ManagedCatalogBoundary} from '../src/rockdev/managed-catalog-boundary.js';
import {derivePlacePromotionMedia,loadPlacePromotionMedia} from '../src/rockdev/promotion-media.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('verified problem completion against PostgreSQL',()=>{
  it('keeps text drafts unfinished, gates pending edits and managed updates, and reverses completion after erasure',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),boulder=randomUUID(),sha='a'.repeat(64),pixels='b'.repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-completion-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind)
        VALUES($1,'Completion fixture','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40),4326),
          'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER')`,[boulder,actor]);
      const gateway:RockdevMediaGateway={authorizeUpload:async()=>({uploadUrl:'https://fixture.invalid/upload',uploadMethod:'PUT',requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/aa/${sha}`,sha256:sha,byteSize:2048,mimeType:'image/jpeg',width:100,height:100,
          canonicalPixelSha256:pixels,pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:'https://fixture.invalid/photo',expiresAt:new Date(Date.now()+60000).toISOString()})};
      const photos=new RockdevPhotoService(pool,{check:async()=>({allowed:true})} as never,gateway),
        workflow=new RockdevTopoWorkflowService(pool,photos,gateway,'https://rockdevdraw.topomare.de');
      await owner.query('SET LOCAL ROLE rockdev_api');
      const intent=await photos.createUploadIntent(actor,boulder,{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,
        mimeType:'image/jpeg',sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()});
      const photo=await photos.completeUpload(actor,intent.uploadId,{}),drawing=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:pixels});
      const line=await workflow.createProblem(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),description:'  ',problemName:null,
        observedAt:new Date().toISOString(),characteristics:[]},true);
      await owner.query('RESET ROLE');
      await owner.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),
        drawpile_session_ulid='01j5a7b8c9d0e1f2g3h4jkmnpq',drawpile_photo_layer_id=1 WHERE id=$1`,[drawing.drawingDocumentId]);
      await owner.query('UPDATE rockdev.topo_lines SET drawpile_layer_id=257 WHERE id=$1',[line.problemId]);
      const read=async()=> (await workflow.listPlaceMedia(actor,boulder,{includeArchived:false,boulderCharacteristicFilters:[],problemCharacteristicFilters:[]},5)).boulders[0]!.photos[0]!.drawing!.problems[0]!;
      expect(await read()).toMatchObject({complete:false});
      await photos.updateLine(actor,line.problemId,{mutationId:randomUUID(),expectedRevision:1,problemName:null,gradeValue:null,description:'Start sitting.\nTop out.'});
      expect(await read()).toMatchObject({complete:false});
      // Only the native producer boundary is synthetic. The real worker creates
      // immutable revision evidence, checks snapshots, and delivers SQL outboxes.
      let count:number|undefined=0,revision=0;
      const worker=new DrawingRevisionWorker(pool,{reconcile:async request=>{
        const {numbering,...identity}=request;
        const png=createHash('sha256').update(`synthetic completion revision ${++revision}`).digest('hex');
        return DrawingRevisionResultSchema.parse({...identity,cutResetStartId:0,cutHistoryPosition:revision,
          recordingPrefixSha256:'d'.repeat(64),renderedObjectKey:`sha256/${png.slice(0,2)}/${png}`,renderedPngSha256:png,
          renderedPngByteSize:2048,verificationResult:{...numberedPresentation(request,{[line.problemId]:count??0}),...(count===undefined?{}:{activeLinePixelCounts:{[line.problemId]:count}})},verifiedAt:new Date().toISOString()});
      }},0);
      const verify=async()=>{
        await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload) VALUES('drawing.revision.reconcile',$1,
          jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,'reason','LAST_HUMAN_EDITOR_LEFT','idempotencyKey',$3::text))`,
          [drawing.drawingDocumentId,actor,`synthetic-native-cut:${randomUUID()}`]);
        for(let n=0;n<8;n++){const result=await worker.processNext();if(result.status==='IDLE')return;expect(result.status).toBe('SUCCEEDED');}
        throw Error('Revision queue failed to drain');
      };
      await verify();expect(await read()).toMatchObject({complete:false,drawingStatus:{state:'VERIFIED_EMPTY'}});
      const blockedPublication=async()=>{
        const aggregate=await loadPlacePromotionMedia(owner,[boulder],true);
        expect(()=>derivePlacePromotionMedia(aggregate,'MEMBERS')).toThrow(/own layer|description|verification/);
      };
      await blockedPublication();
      const link=randomUUID(),catalogLink=randomUUID(),catalogTopo=randomUUID();
      await owner.query(`INSERT INTO rockdev.managed_catalog_links(id,drawing_document_id,catalog_link_id,accepted_proposal_id,state,
        boulder_catalog_entity_id,catalog_topo_entity_id,catalog_topo_version,visibility,accepted_by_curator_id,accepted_at)
        VALUES($1,$2,$3,$4,'ACTIVE',$5,$6,1,'MEMBERS',$7,clock_timestamp())`,
        [link,drawing.drawingDocumentId,catalogLink,randomUUID(),randomUUID(),catalogTopo,actor]);
      const publish=vi.fn<ManagedCatalogBoundary['publishRevision']>(async()=>CatalogManagedPublicationResponseSchema.parse({schemaVersion:1,linkId:catalogLink,state:'ACTIVE',replayed:false,topo:{entityId:catalogTopo,version:2,state:'PUBLISHED'},mappings:[{rockdevProblemId:line.problemId,entityId:randomUUID(),version:1,state:'PUBLISHED'}]}));
      const managed=new RockdevManagedCatalogService(pool,{createLink:async()=>{throw Error('Unused admission');},publishRevision:publish});
      const attempt=async()=>{
        // Respect the real worker backoff and immutable outbox timestamps.
        await owner.query('SELECT pg_sleep(1.05)');
        const result=await managed.processNext();
        if(result.outboxId)await owner.query('UPDATE rockdev.outbox SET delivered_at=clock_timestamp() WHERE id=$1',[result.outboxId]);
        return result;
      };
      await verify();expect(await attempt()).toMatchObject({status:'RETRY'});expect(publish).not.toHaveBeenCalled();
      expect((await owner.query('SELECT count(*)::int n FROM rockdev.managed_catalog_requests')).rows[0]!.n).toBe(0);
      count=42;await verify();expect(await read()).toMatchObject({complete:true,problemName:null,description:'Start sitting.\nTop out.',drawingStatus:{state:'VERIFIED_VISIBLE'}});
      const launch=await workflow.launchEditor({userId:actor,displayName:'Completion fixture'},line.problemId,{mutationId:randomUUID()});
      expect(await read()).toMatchObject({complete:false,drawingStatus:{state:'PENDING'}});
      await attempt();expect(publish).not.toHaveBeenCalled();
      expect(await workflow.done(actor,line.problemId,{launchId:launch.launchId})).toMatchObject({released:true,revisionRequested:true});
      // Closure releases a lease; verification, rather than closure, restores completion.
      expect(await read()).toMatchObject({complete:false,drawingStatus:{state:'PENDING'}});
      for(let n=0;n<8;n++){const result=await worker.processNext();if(result.status==='IDLE')break;expect(result.status).toBe('SUCCEEDED');}
      expect(await read()).toMatchObject({complete:true});
      await attempt();expect(publish).toHaveBeenCalledOnce();
      expect(publish.mock.calls[0]![0].operations).toEqual(expect.arrayContaining([expect.objectContaining({operation:'PROBLEM_CREATE',problemName:null,grade:null,description:'Start sitting.\nTop out.'})]));
      // New revisions must use current per-layer evidence even with unchanged metadata.
      // Inspect the next native revision independently of earlier delivery receipts.
      await owner.query("UPDATE rockdev.outbox SET delivered_at=clock_timestamp() WHERE topic='catalog.managed_revision' AND delivered_at IS NULL");
      publish.mockClear();count=0;await verify();expect(await read()).toMatchObject({complete:false,drawingStatus:{state:'VERIFIED_EMPTY'}});
      await blockedPublication();await attempt();expect(publish).not.toHaveBeenCalled();
      count=undefined;await verify();expect(await read()).toMatchObject({complete:false,drawingStatus:{state:'UNKNOWN'}});
      await attempt();expect(publish).not.toHaveBeenCalled();
    });
  },30000);
});
