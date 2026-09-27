import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {RockdevOfflineSyncBatchV9Schema} from "../src/rockdev-offline-sync-v9.js";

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

});
