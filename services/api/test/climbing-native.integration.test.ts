import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import Fastify from 'fastify';
import {describe,it,expect,vi} from 'vitest';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {MediaSnapshotProofSchema} from '@topomare/rockexplorer/climbing/media';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {RockdevPhotoReplacementService} from '../src/rockdev/photo-replacement-service.js';
import {ClimbingNative} from '../src/rockdev/climbing-native.js';
import {ClimbingRenderSync,RENDER_RECHECK_MS} from '../src/rockdev/climbing-render-sync.js';
import {withClimbingActor} from '../src/rockdev/climbing-actor.js';
import {registerClimbingMediaProvider} from '../src/rockdev/climbing-media-provider.js';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorPlacesIndex} from '@topomare/rockexplorer/climbing/editor-places';
import {FieldEditSchema,fieldPatch} from '@topomare/rockexplorer/climbing/fields';
import {CollaborationService} from '../src/rockdev/collaboration-service.js';
import {ClimbingOffline} from '../src/rockdev/climbing-offline.js';
import {RockdevOfflineFieldService} from '../src/rockdev/offline-field-service.js';
import {RockdevMapCatalogV3Schema,RockdevOfflineWorkspaceManifestV16Schema,canonicalJson} from '@topomare/rockdev-contracts';
import {RockdevTrailService} from '../src/rockdev/trail-service.js';
import {nationalMapCatalog} from '../../../scripts/tests/national-map-catalog-fixture.js';
import {ClimbingCommandBatchSchema,newHumanRecord,orderPhotos,problemLifecycle,type RecordState} from '@topomare/rockexplorer/climbing/record-state';
import {BoulderPhotoOrderService} from '../src/rockdev/photo-order-service.js';
import {RockdevTopoWorkflowService} from '../src/rockdev/topo-workflow-service.js';
import {PlacePublicationService} from '../src/rockdev/publication-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const base=(id:string,parentId:string|null,kind:ClimbingRecord['kind']):ClimbingRecord=>ClimbingRecordSchema.parse({id,parentId,kind,
  revision:1,name:'Owner '+kind,description:'Owner description',visibility:'PUBLIC',stage:'DEVELOPMENT_STARTED',generated:false,
  spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},sources:[],characteristics:[],
  media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
describe.skipIf(!file)('native workflows with the climbing owner enabled',()=>{
  it('uploads to a new owner place, binds a new owner problem, and preserves that identity through replacement',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),region=randomUUID(),area=randomUUID(),sector=randomUUID(),place=randomUUID();
      await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'native-owner-fixture',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      await c.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
      const records=new Map<string,ClimbingRecord>(),receipts=new Map<string,ClimbingRecord>(),versions=new Map<string,ClimbingRecord>();
      const ownerStates=new Map<string,RecordState>();
      const save=async(record:ClimbingRecord)=>{
        records.set(record.id,record);versions.set(record.id+':'+record.revision,structuredClone(record));
        await c.query(`INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,$2,true,$3,$4)
          ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,record=excluded.record`,[record.id,record.revision,[record.id],JSON.stringify(record)]);
      };
      for(const record of [base(region,null,'REGION'),base(area,region,'AREA'),base(sector,area,'SECTOR'),base(place,sector,'BOULDER')])await save(record);
      await c.query('SET LOCAL ROLE rockdev_api');
      await c.query('UPDATE rockdev.climbing_cache SET owner_provenance=$2 WHERE id=$1',[place,JSON.stringify({actor,
        sequence:'1',decisionId:'synthetic-owner-decision',mutationId:randomUUID(),occurredAt:new Date().toISOString()})]);
      const workspace=new ClimbingEditorPlacesIndex(new ClimbingExplorerIndex([...records.values()].map(record=>({record,
        updatedAt:new Date().toISOString()})),new Map(),'fixture')).workspace();
      const workFeed=new PlacePublicationService(pool),permissions={photo:true,topo:false,curate:false,admin:false};
      expect((await workFeed.workFeed(actor,permissions,workspace)).items).toEqual(expect.arrayContaining([
        expect.objectContaining({kind:'RECENT_EDIT',title:'Owner BOULDER',resume:expect.objectContaining({place})}),
        expect.objectContaining({kind:'NEEDS_PHOTOS',resume:expect.objectContaining({place})}),
      ]));
      expect((await workFeed.workFeed(actor,permissions,{revision:'hidden',places:[],problems:[],access:[]})).items).toEqual([]);
      const credential={kind:'BEARER',token:'isolated-original-human-credential'},encoded=Buffer.from(JSON.stringify(credential)).toString('base64url');
      const owner={record:vi.fn(async(value:string,id:string)=>{expect(value).toBe(encoded);return records.get(id)!;}),
        batch:vi.fn(async(value:string,raw:unknown)=>{expect(value).toBe(encoded);const batch=ClimbingCommandBatchSchema.parse(raw);
          const replay=receipts.get(batch.mutationId);if(replay)return {records:[replay],replayed:true,sequence:'1'};
          expect(batch.commands).toHaveLength(1);const command=batch.commands[0]!;
          if(command.operation!=='PHOTO_ORDER'&&command.operation!=='PROBLEM_LIFECYCLE')throw Error('Unexpected fixture command');
          const record=records.get(command.id)!,prior=ownerStates.get(command.id),state={...(prior??newHumanRecord(record)),record};
          const next=command.operation==='PHOTO_ORDER'?orderPhotos(state,command):problemLifecycle(state,command);
          ownerStates.set(command.id,next);await save(next.record);receipts.set(batch.mutationId,next.record);
          return {records:[next.record],replayed:false,sequence:'1'};}),
        editorRecord:vi.fn(async(value:string,id:string)=>{expect(value).toBe(encoded);return records.get(id)!;}),
        editorWorkspace:vi.fn(async(value:string)=>{expect(value).toBe(encoded);
          return new ClimbingEditorPlacesIndex(new ClimbingExplorerIndex([...records.values()].map(record=>({record,
            updatedAt:new Date().toISOString()})),new Map(),'fixture')).workspace();}),
        field:vi.fn(async(value:string,id:string,raw:unknown)=>{expect(value).toBe(encoded);const edit=FieldEditSchema.parse(raw);
          const prior=receipts.get(edit.mutationId);if(prior)return {record:prior,replayed:true,sequence:'1'};
          const record=records.get(id)!,basis=versions.get(id+':'+edit.expectedRevision)!;
          const next={...record,...fieldPatch(record,basis,edit),revision:record.revision+1};
          await save(next);receipts.set(edit.mutationId,next);return {record:next,replayed:false,sequence:'1'};}),
        create:vi.fn(async(value:string,mutation:string,record:ClimbingRecord)=>{expect(value).toBe(encoded);
          const prior=receipts.get(mutation);if(prior)return {record:prior,replayed:true,sequence:'1'};
          await save(record);receipts.set(mutation,record);return {record,replayed:false,sequence:'1'};})} as unknown as ClimbingClient;
      const expected=new Map<string,string>(),gateway:RockdevMediaGateway={
        authorizeUpload:async request=>{expected.set(request.uploadId,request.expectedSha256);return {uploadUrl:'https://fixture.invalid/upload',uploadMethod:'PUT',requiredHeaders:{}};},
        finalizeUpload:async request=>{const sha=expected.get(request.uploadId)!;return {objectKey:'sha256/'+sha.slice(0,2)+'/'+sha,sha256:sha,
          byteSize:2048,mimeType:'image/jpeg',width:100,height:100,canonicalPixelSha256:sha,pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()};},
        authorizeRead:async()=>({url:'https://fixture.invalid/photo',expiresAt:new Date(Date.now()+60000).toISOString()}),
      };
      const photos=new RockdevPhotoService(pool,{check:async()=>({allowed:true})} as never,gateway,undefined,new ClimbingNative(pool,owner));
      const replacements=new RockdevPhotoReplacementService(pool,{check:async()=>({allowed:true})} as never,photos);
      const upload=(sha:string)=>({mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,mimeType:'image/jpeg' as const,
        sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()});
      await withClimbingActor(actor,credential,async()=>{
        const intent=await photos.createUploadIntent(actor,place,upload('1'.repeat(64))),photo=await photos.completeUpload(actor,intent.uploadId,{});
        expect((await pool.query('SELECT 1 FROM rockdev.boulders WHERE id=$1',[place])).rowCount).toBe(0);
        expect((await photos.listPlaceMedia(actor,place)).boulders[0]).toMatchObject({id:place,name:'Owner BOULDER',photos:[{id:photo.photoId}]});
        const drawing=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:'1'.repeat(64)});
        const request={mutationId:randomUUID(),problemName:'Original climbing problem',description:'Original problem description',observedAt:new Date().toISOString(),
          characteristics:[{key:'LANDING' as const,valueSchemaVersion:1 as const,value:{stars:2 as const}}]};
        const line=await photos.createLine(actor,drawing.drawingDocumentId,request);
        expect((await photos.createLine(actor,drawing.drawingDocumentId,request)).lineId).toBe(line.lineId);
        const source=(await pool.query('SELECT canonical_problem_id FROM rockdev.topo_lines WHERE id=$1',[line.lineId])).rows[0];
        expect(records.get(source.canonical_problem_id)).toMatchObject({kind:'PROBLEM',parentId:place,name:request.problemName});
        expect((await pool.query('SELECT 1 FROM rockdev.undrawn_problems WHERE id=$1',[line.lineId])).rowCount).toBe(0);
        const link=randomUUID();
        await c.query(`INSERT INTO rockdev.managed_catalog_links(id,drawing_document_id,catalog_link_id,accepted_proposal_id,state,
          boulder_catalog_entity_id,catalog_topo_entity_id,catalog_topo_version,visibility,accepted_by_curator_id,accepted_at)
          VALUES($1,$2,$3,$4,'ACTIVE',$5,$6,1,'MEMBERS',$7,clock_timestamp())`,[link,drawing.drawingDocumentId,randomUUID(),randomUUID(),place,randomUUID(),actor]);
        await c.query(`INSERT INTO rockdev.managed_catalog_problem_mappings(managed_link_id,topo_line_id,stable_code,catalog_problem_entity_id,catalog_version,last_metadata_revision)
          VALUES($1,$2,$3,$4,1,1)`,[link,line.lineId,line.stableCode,source.canonical_problem_id]);
        const draft=await replacements.begin(actor,photo.photoId,{mutationId:randomUUID()}),candidateIntent=await replacements.uploadIntent(actor,draft.replacementId,upload('2'.repeat(64)));
        await photos.completeUpload(actor,candidateIntent.uploadId,{});
        const candidate=await replacements.prepare(actor,draft.replacementId),candidateLine=(await pool.query(`SELECT l.id,l.semantic_layer_id,l.canonical_problem_id FROM rockdev.topo_lines l
          JOIN rockdev.photo_replacement_line_versions v ON v.candidate_line_id=l.id WHERE v.replacement_id=$1`,[draft.replacementId])).rows[0];
        expect(candidateLine.canonical_problem_id).toBe(source.canonical_problem_id);
        expect([...records.values()].filter(record=>record.kind==='PROBLEM')).toHaveLength(1);
        expect(candidate.requiresCatalogPublication).toBe(false);
        // Simulate the independent native renderer's verified receipt. The
        // application still has to validate every carried identity and pixel.
        await c.query('RESET ROLE');
        await c.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),
          drawpile_session_ulid='01j5a7b8c9d0e1f2g3h4jkmnpq',drawpile_photo_layer_id=1 WHERE id=$1`,[candidate.candidateDrawingId]);
        await c.query('UPDATE rockdev.topo_lines SET drawpile_layer_id=257 WHERE id=$1',[candidateLine.id]);
        const revision=randomUUID(),mapping=[{problemId:candidateLine.id,stableCode:line.stableCode,semanticLayerId:candidateLine.semantic_layer_id,
          drawpileLayerId:'257',metadataRevision:1}];
        await c.query(`INSERT INTO rockdev.drawing_revisions(id,drawing_document_id,revision_number,cut_session_ulid,cut_reset_start_id,cut_history_position,
          recording_prefix_sha256,snapshot_sha256,active_line_mapping,metadata_revision,rendered_object_key,rendered_png_sha256,rendered_png_byte_size,
          verification_result,verified,requested_at,verified_at) VALUES($1,$2,1,'01j5a7b8c9d0e1f2g3h4jkmnpq',0,1,$3,$4,$5,1,$6,$7,2048,$8,true,clock_timestamp(),clock_timestamp())`,
          [revision,candidate.candidateDrawingId,'8'.repeat(64),'9'.repeat(64),JSON.stringify(mapping),'sha256/aa/'+'a'.repeat(64),'a'.repeat(64),
            JSON.stringify({activeLinePixelCounts:{[candidateLine.id]:42}})]);
        await c.query('UPDATE rockdev.drawing_documents SET latest_verified_revision_id=$2 WHERE id=$1',[candidate.candidateDrawingId,revision]);
        await c.query('SET LOCAL ROLE rockdev_api');
        expect((await replacements.confirm(actor,draft.replacementId,{} as never)).state).toBe('COMPLETED');
        expect((await replacements.confirm(actor,draft.replacementId,{} as never)).state).toBe('COMPLETED');
        expect((await photos.listPlaceMedia(actor,place)).boulders[0]!.photos.map(photo=>photo.id)).toEqual([candidate.candidatePhotoId]);
        await new ClimbingRenderSync(pool).poll();
        const generation=(await pool.query('SELECT manifest FROM rockdev.climbing_render_states WHERE place_id=$1',[place])).rows[0].manifest;
        expect(generation.photos).toMatchObject([{photoId:candidate.candidatePhotoId,ownerProblemIds:[source.canonical_problem_id]}]);
        await c.query('SAVEPOINT lock_free_recheck');
        {
          // A recheck that finds nothing changed only reads: no row lock and no promotion (11-10: ~1,400 lock-only
          // WAL records per pass over ~700 places).
          const statements:string[]=[];
          const spied={query:(sql:string,values?:unknown[])=>{statements.push(sql);return pool.query(sql,values);},
            connect:async()=>{const client=await pool.connect();return new Proxy(client,{get:(target,key)=>key==='query'?
              (sql:string,values?:unknown[])=>{statements.push(String(sql));return target.query(sql,values);}:
              typeof (target as never)[key]==='function'?((target as never)[key] as (...args:unknown[])=>unknown).bind(target):(target as never)[key]});}} as unknown as typeof pool;
          const sync=new ClimbingRenderSync(spied),start=Date.now();
          await sync.poll(start);statements.length=0;
          await sync.poll(start+RENDER_RECHECK_MS);
          expect(statements.some(sql=>sql.includes('rockdev.climbing_render_promotion_due'))).toBe(true);
          expect(statements.filter(sql=>/FOR (?:SHARE|UPDATE)|promote_climbing_render|INSERT |UPDATE rockdev/u.test(sql))).toEqual([]);
          // Something the fingerprint does not see (here, a stale committed manifest) is still found and re-rendered
          // through the locked path.
          await c.query('RESET ROLE');
          const rendered=(await c.query('SELECT revision::text,manifest FROM rockdev.climbing_render_states WHERE place_id=$1',[place])).rows[0];
          await c.query(`UPDATE rockdev.climbing_render_states SET manifest=jsonb_set(manifest,'{undrawn}','["synthetic-stale"]') WHERE place_id=$1`,[place]);
          await c.query('SET LOCAL ROLE rockdev_api');
          await sync.poll(start+2*RENDER_RECHECK_MS);
          const repaired=(await pool.query('SELECT revision::text,manifest FROM rockdev.climbing_render_states WHERE place_id=$1',[place])).rows[0];
          expect(repaired.manifest).toEqual(rendered.manifest);expect(BigInt(repaired.revision)).toBe(BigInt(rendered.revision)+1n);
          // Promotion requires complete proof for this image and this render revision.
          await c.query('RESET ROLE');
          const state=(await c.query('SELECT revision::text,manifest FROM rockdev.climbing_render_states WHERE place_id=$1',[place])).rows[0];
          const drawn=state.manifest.photos.find((photo:{problemIds:string[]})=>photo.problemIds.length);
          expect(drawn).toBeDefined();
          const image=(await c.query('SELECT b.sha256 FROM rockdev.protected_photos p JOIN rockdev.media_blobs b ON b.id=p.blob_id WHERE p.id=$1',[drawn.photoId])).rows[0].sha256;
          const proof={activeLineIds:drawn.problemIds,background:{blobSha256:image},
            activeLinePixelCounts:Object.fromEntries(drawn.problemIds.map((id:string)=>[id,42])),
            presentation:{schemaVersion:6,policy:'ROCKSUITE_TOPO_V2',numbering:{boulderId:place,revision:Number(state.revision),offset:0},
            routes:drawn.problemIds.map((lineId:string,index:number)=>({lineId,number:index+1,startPosition:[index,1],labelDrawn:true}))}};
          const verified=randomUUID();
          await c.query(`INSERT INTO rockdev.drawing_revisions(id,drawing_document_id,revision_number,cut_session_ulid,cut_reset_start_id,cut_history_position,
            recording_prefix_sha256,snapshot_sha256,active_line_mapping,metadata_revision,rendered_object_key,rendered_png_sha256,rendered_png_byte_size,
            verification_result,verified,requested_at,verified_at) SELECT $1,drawing_document_id,revision_number+1,cut_session_ulid,cut_reset_start_id,
            cut_history_position+1,recording_prefix_sha256,snapshot_sha256,active_line_mapping,metadata_revision,rendered_object_key,rendered_png_sha256,
            rendered_png_byte_size,$3,true,clock_timestamp(),clock_timestamp() FROM rockdev.drawing_revisions WHERE id=$2`,[verified,revision,JSON.stringify(proof)]);
          await c.query('UPDATE rockdev.drawing_documents SET latest_verified_revision_id=$2 WHERE id=$1',[drawn.drawingId,verified]);
          const due=async()=>(await c.query<{due:boolean}>('SELECT rockdev.climbing_render_promotion_due($1) due',[place])).rows[0]!.due;
          const presented=async()=>(await c.query(`SELECT p.place_id,p.revision::text,p.photo_ids,p.drawing_revisions,p.numbers,p.labels
            FROM rockdev.climbing_render_states s JOIN rockdev.climbing_render_presentations p ON p.id=s.presentation_id WHERE s.place_id=$1`,[place])).rows;
          expect(await due()).toBe(true);
          await c.query('SELECT rockdev.promote_climbing_render($1)',[place]);
          expect(await presented()).toMatchObject([{revision:state.revision,drawing_revisions:{[drawn.drawingId]:verified},
            numbers:Object.fromEntries(drawn.problemIds.map((lineId:string,index:number)=>[lineId,index+1])),labels:{}}]);
          expect(await due()).toBe(false);
          // A proof that no longer matches the plan holds promotion back in both.
          await c.query(`UPDATE rockdev.climbing_render_states SET revision=revision+1 WHERE place_id=$1`,[place]);
          expect(await due()).toBe(false);
          // The previous cut finished after the plan moved. With the manifest already
          // current, the next poll must enqueue exactly one cut for the new generation.
          const reconcile="topic='drawing.revision.reconcile' AND delivered_at IS NULL AND settled_at IS NULL";
          await c.query(`UPDATE rockdev.outbox SET delivered_at=clock_timestamp() WHERE aggregate_id=$1 AND ${reconcile}`,[drawn.drawingId]);
          await sync.poll(start+4*RENDER_RECHECK_MS);
          const pending=async()=>(await c.query(`SELECT payload->>'idempotencyKey' key FROM rockdev.outbox
            WHERE aggregate_id=$1 AND ${reconcile}`,[drawn.drawingId])).rows;
          expect(await pending()).toEqual([{key:`climbing-numbering:${place}:${BigInt(state.revision)+1n}:${drawn.drawingId}`}]);
          await sync.poll(start+5*RENDER_RECHECK_MS);
          expect(await pending()).toHaveLength(1);
        }
        await c.query('ROLLBACK TO SAVEPOINT lock_free_recheck');await c.query('RELEASE SAVEPOINT lock_free_recheck');
        const server=Fastify();registerClimbingMediaProvider({server,pool},async()=>{});
        try{
          const response=await server.inject({method:'POST',url:'/v1/providers/rockdb-explorer/climbing-media-snapshot',payload:{requestId:randomUUID(),placeId:place}});
          expect(response.statusCode,response.body).toBe(200);
          expect(MediaSnapshotProofSchema.parse(response.json()).content.media).toMatchObject([{assetId:candidate.candidatePhotoId,kind:'PHOTO'}]);
        }finally{await server.close();}
        await save({...records.get(source.canonical_problem_id)!,revision:2,name:'Edited once in Rockexplorer'});
        expect((await pool.query('SELECT problem_name,metadata_revision FROM rockdev.topo_lines WHERE id=$1',[line.lineId])).rows[0])
          .toMatchObject({problem_name:'Edited once in Rockexplorer',metadata_revision:'2'});
        await c.query('SAVEPOINT reject_native_metadata');
        await expect(c.query('UPDATE rockdev.topo_lines SET problem_name=$2 WHERE id=$1',[candidateLine.id,'Independent competing name'])).rejects.toMatchObject({code:'55000'});
        await c.query('ROLLBACK TO SAVEPOINT reject_native_metadata');await c.query('RELEASE SAVEPOINT reject_native_metadata');
        const collaboration=new CollaborationService(pool,owner),target={recordKind:'PLACE',recordId:place,fieldKey:'NAME'};
        const before=await collaboration.read(target,encoded),rename={mutationId:randomUUID(),...target,
          expectedFieldRevision:before.fieldRevision,value:'One shared boulder name'};
        await collaboration.mutateOffline(actor,rename,encoded);
        expect((await collaboration.mutateOffline(actor,rename,encoded)).replayed).toBe(true);
        expect(records.get(place)!.name).toBe('One shared boulder name');
        expect((await pool.query('SELECT 1 FROM rockdev.boulders WHERE id=$1',[place])).rowCount).toBe(0);
        const catalog=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(
          new URL('../../../scripts/tests/current-geospatial-fixture.json',import.meta.url),'utf8')).catalog));
        const offline=new RockdevOfflineFieldService(pool,{check:async()=>({allowed:true})} as never,catalog,new ClimbingOffline(pool,owner));
        const workspace=await offline.nationalWorkspaceManifestV12(actor);
        expect(workspace.placeHierarchy.places.find(item=>item.placeId===place)).toMatchObject({name:'One shared boulder name',source:'ROCKEXPLORER'});
        expect(workspace.fieldProblems.find(problem=>problem.problemId===candidateLine.id)).toMatchObject({name:'Edited once in Rockexplorer',metadataRevision:2});
        const accessContext={approaches:[],parkings:[],ownerContext:[],sectorPreferences:[],networkReleases:[],currentNetwork:null,snapRadiusMetres:10};
        const approaches={offlineContext:async()=>accessContext},trails=new RockdevTrailService(pool);
        const latest=await offline.nationalWorkspaceManifestV16(actor,approaches as never,trails,[]);
        expect(RockdevOfflineWorkspaceManifestV16Schema.safeParse(latest).success).toBe(true);
        expect(latest.fieldProblems.find(problem=>problem.problemId===candidateLine.id)).toMatchObject({name:'Edited once in Rockexplorer',metadataRevision:2});
        const {snapshot,...state}=latest;
        expect(snapshot.stateSha256).toBe(createHash('sha256').update(canonicalJson(state)).digest('hex'));
        // 11-20: the state is hashed once, by the version returned; no inner version leaves a snapshot in it.
        expect(JSON.stringify(state)).not.toContain('"stateSha256"');
        for(const version of [await offline.nationalWorkspaceManifestV15(actor,approaches as never,trails,[]),await offline.nationalWorkspaceManifestV14(actor,approaches as never),
          await offline.nationalWorkspaceManifestV12(actor)]){const {snapshot:inner,...innerState}=version;
          expect(inner.stateSha256).toBe(createHash('sha256').update(canonicalJson(innerState)).digest('hex'));
          expect(JSON.stringify(innerState)).not.toContain('"stateSha256"');}
        // Concurrent requests for one account and selection share one build.
        const [first,second]=await Promise.all([offline.nationalWorkspaceManifestV16(actor,approaches as never,trails,[]),
          offline.nationalWorkspaceManifestV16(actor,approaches as never,trails,[])]);
        expect(second).toBe(first);
        expect((await offline.nationalWorkspaceManifestV16(actor,approaches as never,trails,[])).snapshot.snapshotId).not.toBe(first.snapshot.snapshotId);
        await expect(offline.nationalWorkspaceManifestV16(actor,{offlineContext:async()=>({...accessContext,
          currentNetwork:{releaseId:'missing-network',manifestSha256:'a'.repeat(64)}})} as never,trails,[]))
          .rejects.toThrow(/retained immutable manifest/u);
        const savedField=workspace.fieldRevisions.find(field=>field.recordId===candidateLine.id&&field.fieldKey==='PROBLEM_NAME')!;
        await collaboration.mutateOffline(actor,{mutationId:randomUUID(),recordKind:'PROBLEM',recordId:candidateLine.id,
          fieldKey:'PROBLEM_NAME',expectedFieldRevision:savedField.revision,value:'Edited from the saved owner workspace'},encoded);
        expect(records.get(source.canonical_problem_id)!.name).toBe('Edited from the saved owner workspace');
        expect((await pool.query('SELECT problem_name FROM rockdev.topo_lines WHERE id=$1',[candidateLine.id])).rows[0].problem_name)
          .toBe('Edited from the saved owner workspace');
        const extraIntent=await photos.createUploadIntent(actor,place,upload('4'.repeat(64))),extra=await photos.completeUpload(actor,extraIntent.uploadId,{});
        const provider=Fastify();registerClimbingMediaProvider({server:provider,pool},async()=>{});
        try{
          const response=await provider.inject({method:'POST',url:'/v1/providers/rockdb-explorer/climbing-media-snapshot',payload:{requestId:randomUUID(),placeId:place}});
          expect(response.statusCode,response.body).toBe(200);const content=MediaSnapshotProofSchema.parse(response.json()).content;
          await save({...records.get(place)!,revision:records.get(place)!.revision+1,media:content.media});
        }finally{await provider.close();}
        const order=new BoulderPhotoOrderService(pool,{check:async()=>({allowed:true})} as never,new ClimbingNative(pool,owner));
        const initial=await order.read(actor,place),reorder={mutationId:randomUUID(),expectedRevision:initial.revision,
          photoIds:[extra.photoId,candidate.candidatePhotoId]};
        const ordered=await order.reorder(actor,place,reorder);expect(ordered.photoIds).toEqual(reorder.photoIds);expect(ordered.numberingPending).toBe(true);
        expect((await order.reorder(actor,place,reorder)).photoIds).toEqual(reorder.photoIds);
        await expect(order.reorder(actor,place,{...reorder,mutationId:randomUUID()})).rejects.toThrow(/changed/u);
        await new ClimbingRenderSync(pool).poll();
        const reordered=(await pool.query('SELECT manifest FROM rockdev.climbing_render_states WHERE place_id=$1',[place])).rows[0].manifest;
        expect(reordered.photos.map((photo:{photoId:string})=>photo.photoId)).toEqual(reorder.photoIds);
        const workflow=new RockdevTopoWorkflowService(pool,photos,gateway),archive={mutationId:randomUUID(),reason:'Synthetic owner lifecycle',
          expectedLifecycleRevision:records.get(source.canonical_problem_id)!.revision};
        const archived=await workflow.archiveProblem(actor,candidateLine.id,archive);
        expect(archived.archiveState).toBe('ARCHIVED');expect(records.get(source.canonical_problem_id)!.stage).toBe('ARCHIVED');
        expect((await workflow.archiveProblem(actor,candidateLine.id,archive)).replayed).toBe(true);
        expect((await pool.query('SELECT bool_and(climbing_archived_at IS NOT NULL) archived FROM rockdev.topo_lines WHERE canonical_problem_id=$1',
          [source.canonical_problem_id])).rows[0].archived).toBe(true);
        // An archived or withdrawn climb's line stays in the drawing but leaves the published render; the pass must not
        // throw for the whole place (live 2026-11-19: 853 drawings held lines of withdrawn incomplete climbs).
        await new ClimbingRenderSync(pool).poll();
        const withoutArchived=(await pool.query('SELECT manifest FROM rockdev.climbing_render_states WHERE place_id=$1',[place])).rows[0].manifest;
        const archivedLines=(await pool.query<{id:string}>('SELECT id FROM rockdev.topo_lines WHERE canonical_problem_id=$1',[source.canonical_problem_id])).rows.map(row=>row.id);
        expect(archivedLines.length).toBeGreaterThan(0);
        const rendered=withoutArchived.photos.flatMap((photo:{problemIds:string[]})=>photo.problemIds);
        for(const line of archivedLines)expect(rendered).not.toContain(line);
        await workflow.restoreProblem(actor,candidateLine.id,{mutationId:randomUUID(),reason:'Synthetic owner restore',expectedLifecycleRevision:archived.lifecycleRevision});
        expect(records.get(source.canonical_problem_id)!.stage).toBe('DEVELOPMENT_STARTED');
        expect((await pool.query('SELECT bool_and(climbing_archived_at IS NULL) restored FROM rockdev.topo_lines WHERE canonical_problem_id=$1',
          [source.canonical_problem_id])).rows[0].restored).toBe(true);
        // The same native owner boundary accepts a route line on its cliff and
        // a pitch line on its route, preserving canonical IDs and French grades.
        const cliff=ropedCreationRecord(randomUUID(),'CLIFF',sector,'High cliff'),route=ropedCreationRecord(randomUUID(),'ROUTE',cliff.id,'Trad route'),pitch=ropedCreationRecord(randomUUID(),'PITCH',route.id,'First pitch');
        route.grade={system:'French',value:'6b/6b+'};pitch.grade={system:'French',value:'6a'};
        route.route={...route.route!,pitchIds:[pitch.id],pitchSequenceComplete:true,statedPitchCount:1};
        for(const record of [cliff,route,pitch])await save(record);
        for(const [container,climb,digest] of [[cliff,route,'4'],[route,pitch,'5']] as const){
          const intent=await photos.createUploadIntent(actor,container.id,upload(digest.repeat(64))),photo=await photos.completeUpload(actor,intent.uploadId,{});
          const drawing=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:digest.repeat(64)});
          const line=await photos.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:climb.name,description:'Recorded climb',observedAt:new Date().toISOString(),characteristics:[]},
            {draft:true,sourceProblemId:climb.id,expectedSourceRevision:climb.revision});
          expect((await c.query('SELECT canonical_problem_id,grade_system,grade_value FROM rockdev.topo_lines WHERE id=$1',[line.lineId])).rows[0]).toEqual({canonical_problem_id:climb.id,grade_system:'French',grade_value:climb.grade!.value});
          expect((await photos.listPlaceMedia(actor,container.id)).boulders[0]!.photos[0]!.drawing!.lines[0]!.gradeValue).toBe(climb.grade!.value);
        }
      });
      await expect(photos.createUploadIntent(actor,place,upload('3'.repeat(64)))).rejects.toMatchObject({status:401});
    });
  },30000);
});
