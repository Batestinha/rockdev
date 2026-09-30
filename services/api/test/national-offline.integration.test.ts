import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,it,expect} from 'vitest';
import {RockdevMapCatalogV3Schema} from '@topomare/rockdev-contracts';
import {nationalMapCatalog} from '../../../scripts/tests/national-map-catalog-fixture.js';
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {RockdevPhotoService,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevTopoWorkflowService} from "../src/rockdev/topo-workflow-service.js";
import {CollaborationService} from "../src/rockdev/collaboration-service.js";
import {RockdevOfflineFieldService} from '../src/rockdev/offline-field-service.js';
import {NationalMapPackService} from '../src/rockdev/national-map-pack-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import type {AccessService} from '../src/access-service.js';

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
const catalog=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(
  new URL('../../../scripts/tests/current-geospatial-fixture.json',import.meta.url),'utf8')).catalog));
describe.skipIf(!file)('national offline PostgreSQL boundaries',()=>{
  it('serves workspace v11 from Rockdev grants and rejects retired map downloads',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID();
      const access={check:async()=>({allowed:true})} as unknown as AccessService;
      const offline=new RockdevOfflineFieldService(pool,access,catalog);
      const packs=new NationalMapPackService(pool,catalog);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-national-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      const workspace=await offline.nationalWorkspaceManifestV11(actor);
      expect(workspace).toMatchObject({schemaVersion:11,contract:'topomare.rockdev.offline.v11',fieldSchemaVersion:'rockdev-field-v7',
        projectId:null,projectVersion:null,projectedPlaces:[],problems:[],fieldRevisions:[]});
      const v12=await offline.nationalWorkspaceManifestV12(actor);
      expect(v12).toMatchObject({schemaVersion:12,contract:"topomare.rockdev.offline.v12",
        snapshot:{accountId:actor},fieldProblems:[],drawingBases:[],fieldRevisions:[]});
      expect(v12.snapshot.stateSha256).toMatch(/^[a-f0-9]{64}$/u);
      const denied=new RockdevOfflineFieldService(pool,{check:async()=>({allowed:false})} as unknown as AccessService,catalog);
      await expect(denied.nationalWorkspaceManifestV11(actor)).rejects.toMatchObject({code:'permission_denied'});
      const retired={schemaVersion:5 as const,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
        bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:14,
        sourceIds:['portugal-vector'],includeRouting:false,layerIds:[]};
      await expect(packs.create(actor,retired)).rejects.toMatchObject({code:'source_unavailable'});
      expect((await owner.query('SELECT id FROM rockdev.national_map_pack_requests WHERE request_id=$1',[retired.requestId])).rows).toEqual([]);
      await owner.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,'https://example.test/portugal.pbf',$2,'2026-09-13T20:21:20Z','ODbL-1.0','Isolated national offline fixture',$3,300,true)`,
        [`isolated-national-${randomUUID()}`,'c'.repeat(64),JSON.stringify({state:'READY',territories:['MAINLAND','MADEIRA','AZORES'],counts:{MAINLAND:100,MADEIRA:100,AZORES:100}})]);
      await expect(packs.create(actor,retired)).rejects.toMatchObject({code:'source_unavailable'});
      expect((await owner.query('SELECT id FROM rockdev.national_map_pack_requests WHERE request_id=$1',[retired.requestId])).rows).toEqual([]);
    });
  });
  it("captures unprojected problems, current field revisions and archive state in v12",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),access={check:async()=>({allowed:true})} as unknown as AccessService;
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-national-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      const places=new RockdevPlaceService(pool,access);
      const boulder=(await places.createBoulder(actor,{mutationId:randomUUID(),name:"Offline snapshot Boulder",
        parentPlaceId:null,expectedParentAggregateRevision:null,featureKind:"BOULDER",
        location:{type:"Point",coordinates:[-9,38]},positionSource:"MANUAL"})).place;
      const sha="a".repeat(64),gateway:RockdevMediaGateway={
        authorizeUpload:async()=>({uploadUrl:"https://media.example/upload",uploadMethod:"PUT",requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/aa/${sha}`,sha256:sha,byteSize:2048,mimeType:"image/jpeg",
          width:100,height:100,canonicalPixelSha256:"b".repeat(64),pixelDecoderSha256:"c".repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:"https://media.example/photo",expiresAt:new Date(Date.now()+60000).toISOString()}),
      };
      const photos=new RockdevPhotoService(pool,access,gateway),topos=new RockdevTopoWorkflowService(pool,photos,gateway);
      const intent=await photos.createUploadIntent(actor,boulder.placeId,{mutationId:randomUUID(),fileName:"fixture.jpg",
        byteSize:2048,mimeType:"image/jpeg",sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()});
      const photo=await photos.completeUpload(actor,intent.uploadId,{});
      const drawing=await topos.startTopo(actor,photo.photoId);
      const problem=await topos.createProblem(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),
        problemName:"Saved problem",description:"Field inspection",observedAt:new Date().toISOString(),characteristics:[]});
      const draft=await topos.createProblem(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),
        description:'',observedAt:new Date().toISOString(),characteristics:[]},true);
      const described=await topos.createProblem(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),
        description:' Start low\nFinish at the lip\n',observedAt:new Date().toISOString(),characteristics:[]},true);
      const media=await topos.listPlaceMedia(actor,boulder.placeId,{},5);
      const currentDrawing=media.boulders[0]!.photos[0]!.drawing!;
      expect(currentDrawing).toMatchObject({completedProblemCount:0,draftProblemCount:3});
      expect(currentDrawing.problems.find(p=>p.id===draft.problemId)).toMatchObject({description:'',complete:false,problemName:null});
      expect(currentDrawing.problems.find(p=>p.id===described.problemId)?.description).toBe(' Start low\nFinish at the lip\n');
      expect((await topos.listPlaceMedia(actor,boulder.placeId,{})).boulders[0]!.photos[0]!.drawing!.problems.some(p=>p.id===draft.problemId)).toBe(false);
      await new CollaborationService(pool).mutateOffline(actor,{mutationId:randomUUID(),recordKind:"PROBLEM",
        recordId:problem.problemId,fieldKey:"PROBLEM_NAME",expectedFieldRevision:1,value:"Current problem name"});
      const offline=new RockdevOfflineFieldService(pool,access,catalog);
      const snapshot=await offline.nationalWorkspaceManifestV12(actor);
      expect(snapshot.problems).toEqual([]);
      expect(snapshot.fieldProblems).toContainEqual(expect.objectContaining({problemId:problem.problemId,
        name:"Current problem name",photoId:photo.photoId,drawingDocumentId:drawing.drawingDocumentId,archiveState:"ACTIVE"}));
      expect(snapshot.fieldRevisions).toContainEqual({recordKind:"PROBLEM",recordId:problem.problemId,fieldKey:"PROBLEM_NAME",revision:2});
      expect(snapshot.drawingBases).toContainEqual(expect.objectContaining({drawingDocumentId:drawing.drawingDocumentId,
        revisionId:null,renderedPngSha256:null}));
      const archived=await topos.archiveProblem(actor,problem.problemId,{mutationId:randomUUID(),reason:"Field review",expectedLifecycleRevision:1});
      expect(archived.lifecycleRevision).toBe(2);
      await expect(topos.restoreProblem(actor,problem.problemId,{mutationId:randomUUID(),reason:"Old offline draft",expectedLifecycleRevision:1}))
        .rejects.toMatchObject({code:"metadata_revision_conflict"});
      expect((await offline.nationalWorkspaceManifestV12(actor)).fieldProblems).toContainEqual(expect.objectContaining({
        problemId:problem.problemId,archiveState:"ARCHIVED",lifecycleRevision:2}));
      await topos.restoreProblem(actor,problem.problemId,{mutationId:randomUUID(),reason:"Fresh inspection",expectedLifecycleRevision:2});
      expect((await offline.nationalWorkspaceManifestV12(actor)).fieldProblems).toContainEqual(expect.objectContaining({
        problemId:problem.problemId,archiveState:"ACTIVE",lifecycleRevision:3}));
      expect((await owner.query("SELECT count(*) count FROM rockdev.topo_lifecycle_mutations WHERE actor_user_id=$1",[actor])).rows[0].count).toBe("2");
    });
  },30_000);

});
