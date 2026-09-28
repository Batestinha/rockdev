import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {RockdevOfflineSyncBatchV9Schema,RockdevOfflineOperationReceiptV9Schema,RockdevOfflineSyncReceiptV9Schema} from "../src/rockdev-offline-sync-v9.js";

describe("offline sync v9 write boundary",()=>{
  it("binds replacement drawings and confirmation to their original carried problem",()=>{
    const now=new Date().toISOString(),batchId=randomUUID(),sourcePhotoId=randomUUID(),boulderId=randomUUID(),document=randomUUID(),problemId=randomUUID();
    const replacement={kind:"PHOTO_REPLACEMENT",operationId:randomUUID(),localPhotoId:randomUUID(),localReplacementId:randomUUID(),observedAt:now,
      boulder:{referenceKind:"PLACE",placeId:boulderId},sourcePhotoId,sourceBlobSha256:"a".repeat(64),
      sourceDrawing:{drawingDocumentId:document,lifecycleRevision:1,revisionId:null},sourceProblems:[{problemId,boulderId,photoId:sourcePhotoId,
        drawingDocumentId:document,stableCode:"R001",name:null,description:"",gradeValue:null,metadataRevision:1,lifecycleRevision:1,archiveState:"ACTIVE",characteristics:[]}],
      photo:{fileName:"replacement.png",byteSize:100,mimeType:"image/png",sha256:"b".repeat(64),width:100,height:100,capturedAt:now}};
    const drawing={kind:"TOPO_MARKUP",operationId:randomUUID(),localProblemId:randomUUID(),observedAt:now,provisionalNumber:1,
      dependsOn:[replacement.operationId],photo:{referenceKind:"JOURNAL_PHOTO",batchId,operationId:replacement.operationId,localPhotoId:replacement.localPhotoId},
      problemTarget:{referenceKind:"REPLACEMENT_PROBLEM",sourceProblemId:problemId},
      problem:{problemName:null,description:"",characteristics:[]},markup:{schemaVersion:1,contract:"topomare.rockdev.offline-markup.v1",
        image:{sha256:"b".repeat(64),width:100,height:100},strokes:[{colour:"RED",widthFraction:0.01,points:[{x:0.5,y:0.5}]}]}};
    const confirmation={kind:"PHOTO_REPLACEMENT_CONFIRM",operationId:randomUUID(),observedAt:now,dependsOn:[replacement.operationId],
      replacement:{batchId,operationId:replacement.operationId,localReplacementId:replacement.localReplacementId}};
    const batch={schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",batchId,deviceId:randomUUID(),createdAt:now,operations:[replacement,drawing,confirmation]};
    expect(RockdevOfflineSyncBatchV9Schema.parse(batch).operations).toHaveLength(3);
    for(const operations of [[{...replacement,sourceProblems:[{...replacement.sourceProblems[0],archiveState:"ARCHIVED"}]}],
      [replacement,{...drawing,problemTarget:undefined}],
      [replacement,{...drawing,problemTarget:{...drawing.problemTarget,sourceProblemId:randomUUID()}}],
      [replacement,{...confirmation,dependsOn:[]}],[replacement,{...confirmation,replacement:{...confirmation.replacement,localReplacementId:randomUUID()}}]])
      expect(()=>RockdevOfflineSyncBatchV9Schema.parse({...batch,operations})).toThrow();
    expect(()=>RockdevOfflineSyncBatchV9Schema.parse({...batch,operations:[{...drawing,dependsOn:undefined,problemTarget:undefined,
      photo:{referenceKind:"PHOTO",photoId:sourcePhotoId}}]})).toThrow();
  });
  it("binds canonical drawings to their earlier journal photo and verified numbered receipt",()=>{
    const timestamp=new Date().toISOString(),batchId=randomUUID();
    const photo={kind:"PHOTO_ADD",operationId:randomUUID(),localPhotoId:randomUUID(),observedAt:timestamp,
      boulder:{referenceKind:"PLACE",placeId:randomUUID()},
      photo:{fileName:"field.png",byteSize:100,mimeType:"image/png",sha256:"a".repeat(64),width:100,height:100,capturedAt:timestamp}};
    const drawing={kind:"TOPO_MARKUP",operationId:randomUUID(),localProblemId:randomUUID(),observedAt:timestamp,
      provisionalNumber:1,dependsOn:[photo.operationId],photo:{referenceKind:"JOURNAL_PHOTO",batchId,
        operationId:photo.operationId,localPhotoId:photo.localPhotoId},
      markup:{schemaVersion:1,contract:"topomare.rockdev.offline-markup.v1",
        image:{sha256:photo.photo.sha256,width:100,height:100},
        strokes:[{colour:"BLUE",widthFraction:0.01,points:[{x:0.5,y:0.5}]}]},
      problem:{description:"Start on the left, finish at the top",characteristics:[]}};
    const batch={schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",batchId,deviceId:randomUUID(),
      createdAt:timestamp,operations:[photo,drawing]};
    expect(RockdevOfflineSyncBatchV9Schema.parse(batch).operations).toHaveLength(2);
    for(const changed of [{...drawing,dependsOn:[]},{...drawing,photo:{...drawing.photo,localPhotoId:randomUUID()}},
      {...drawing,markup:{...drawing.markup,image:{...drawing.markup.image,width:101}}},
      {...drawing,problem:{...drawing.problem,gradeSystem:"Font"}}])
      expect(()=>RockdevOfflineSyncBatchV9Schema.parse({...batch,operations:[photo,changed]})).toThrow();
    const receipt={operationId:drawing.operationId,status:"APPLIED",recordId:randomUUID(),
      localProblemId:drawing.localProblemId,stableCode:"R000003",drawingRevisionId:randomUUID(),
      renderedPngSha256:"c".repeat(64),assignedNumber:2};
    expect(RockdevOfflineOperationReceiptV9Schema.parse(receipt)).toEqual(receipt);
    for(const changed of [{...receipt,status:"DEFERRED"},{...receipt,assignedNumber:0},
      {...receipt,localProblemId:undefined},{...receipt,renderedPngSha256:undefined}])
      expect(()=>RockdevOfflineOperationReceiptV9Schema.parse(changed)).toThrow();
  });
  it("requires explicit field values and distinct operation identities",()=>{
    const operation={kind:"FIELD_PATCH",operationId:randomUUID(),observedAt:new Date().toISOString(),
      recordKind:"PLACE",recordId:randomUUID(),fieldKey:"NAME",expectedFieldRevision:1};
    const batch={schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",batchId:randomUUID(),
      deviceId:randomUUID(),createdAt:new Date().toISOString(),operations:[operation]};
    expect(()=>RockdevOfflineSyncBatchV9Schema.parse(batch)).toThrow();
    expect(()=>RockdevOfflineSyncBatchV9Schema.parse({...batch,
      operations:[{...operation,value:null},{...operation,value:"duplicate ID"}]})).toThrow();
    expect(RockdevOfflineSyncBatchV9Schema.parse({...batch,
      operations:[{...operation,value:null}]}).operations[0]).toMatchObject({value:null});
  });
  it("rejects forward, missing, repeated and self dependencies",()=>{
    const first={kind:"FIELD_PATCH",operationId:randomUUID(),observedAt:new Date().toISOString(),
      recordKind:"PLACE",recordId:randomUUID(),fieldKey:"NAME",expectedFieldRevision:1,value:"first"};
    const second={...first,operationId:randomUUID(),value:"second",dependsOn:[first.operationId]};
    const batch={schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",batchId:randomUUID(),
      deviceId:randomUUID(),createdAt:first.observedAt,operations:[first,second]};
    expect(RockdevOfflineSyncBatchV9Schema.parse(batch).operations).toHaveLength(2);
    for(const operations of [[second,first],[{...second,dependsOn:[randomUUID()]}],
      [{...first,dependsOn:[first.operationId]}],[first,{...second,dependsOn:[first.operationId,first.operationId]}]])
      expect(()=>RockdevOfflineSyncBatchV9Schema.parse({...batch,operations})).toThrow();
  });

  it("binds photos to an earlier local creation and excludes capabilities from terminal receipts",()=>{
    const create={kind:"BOULDER_CREATE",operationId:randomUUID(),localPlaceId:randomUUID(),
      observedAt:new Date().toISOString(),name:"Field Boulder",featureKind:"BOULDER",
      location:{type:"Point",coordinates:[-9,38]},positionSource:"GPS"};
    const photo={kind:"PHOTO_ADD",operationId:randomUUID(),localPhotoId:randomUUID(),observedAt:create.observedAt,
      boulder:{referenceKind:"LOCAL_PLACE",localPlaceId:create.localPlaceId},dependsOn:[create.operationId],
      photo:{fileName:"field.png",byteSize:100,mimeType:"image/png",sha256:"a".repeat(64),width:2,height:2,capturedAt:create.observedAt}};
    const batch={schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",batchId:randomUUID(),deviceId:randomUUID(),
      createdAt:create.observedAt,operations:[create,photo]};
    expect(RockdevOfflineSyncBatchV9Schema.parse(batch).operations).toHaveLength(2);
    for(const operations of [[photo],[create,{...photo,dependsOn:[]}],[create,{...photo,
      boulder:{...photo.boulder,localPlaceId:randomUUID()}}],[create,photo,{...photo,operationId:randomUUID()}]])
      expect(()=>RockdevOfflineSyncBatchV9Schema.parse({...batch,operations})).toThrow();
    const uploadId=randomUUID(),uploadIntent={uploadId,stagedObjectKey:`staged/rockdev/${uploadId}`,
      uploadUrl:`https://media.example/v1/uploads/${uploadId}/content?cap=test`,uploadMethod:"PUT",
      requiredHeaders:{"content-type":"image/png","x-topomare-content-sha256":"a".repeat(64),"x-topomare-upload-id":uploadId},
      expiresAt:create.observedAt};
    expect(()=>RockdevOfflineOperationReceiptV9Schema.parse({operationId:photo.operationId,status:"APPLIED",uploadIntent})).toThrow();
    const pending={operationId:photo.operationId,status:"DEFERRED",uploadIntent};
    expect(RockdevOfflineOperationReceiptV9Schema.parse(pending).uploadIntent).toBeDefined();
    expect(()=>RockdevOfflineSyncReceiptV9Schema.parse({schemaVersion:9,contract:batch.contract,
      batchId:batch.batchId,stage:"COMMITTED",replayed:false,acceptedAt:batch.createdAt,results:[pending]})).toThrow();
  });
});
