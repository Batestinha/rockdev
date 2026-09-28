import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {RockdevOfflineSyncBatchV9Schema,RockdevOfflineOperationReceiptV9Schema,RockdevOfflineSyncReceiptV9Schema} from "../src/rockdev-offline-sync-v9.js";

describe("offline sync v9 write boundary",()=>{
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
