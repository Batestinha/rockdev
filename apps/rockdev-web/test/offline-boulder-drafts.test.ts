import {describe,expect,it} from "vitest";
import {buildMapNodesV1,RockdevOfflineSyncBatchV9Schema} from "@topomare/rockdev-contracts";
import {offlineBoulderDraftPlaces} from "../src/offline-boulder-drafts.js";
import type {RockdevOfflineQueueEntry} from "../src/offline-storage.js";

const actor="118fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const localPlaceId="218fd3dd-7f55-7c33-b2c7-66c6f7f14d2c";
const operationId="318fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";
const time="2026-09-27T12:00:00.000Z";
const batch=RockdevOfflineSyncBatchV9Schema.parse({schemaVersion:9,
  contract:"topomare.rockdev.offline-sync.v9",batchId:"418fd3dd-7f55-7c33-b2c7-66c6f7f14d2e",
  deviceId:"518fd3dd-7f55-7c33-b2c7-66c6f7f14d2f",createdAt:time,
  operations:[{kind:"BOULDER_CREATE",operationId,localPlaceId,observedAt:time,
    name:"Saved beyond map coverage",featureKind:"BOULDER",positionSource:"GPS",
    location:{type:"Point",coordinates:[-25.5,37.8]}}]});
const entry:RockdevOfflineQueueEntry={batch:{...batch,accountId:actor,
  submissionState:"NEVER_ATTEMPTED",objects:[],sequence:1},
  submissionState:"NEVER_ATTEMPTED",attempts:0,earlierAttemptsUnknown:false};

describe("geotagged device drafts on the shared map",()=>{
  it("shows an outside-area draft through the same tappable map nodes and clears it after commit",()=>{
    const places=offlineBoulderDraftPlaces([entry],actor);
    expect(places).toMatchObject([{placeId:localPlaceId,name:"Saved beyond map coverage",
      location:{coordinates:[-25.5,37.8]}}]);
    const nodes=buildMapNodesV1(places,14,{west:-25.6,south:37.7,east:-25.4,north:37.9});
    expect(nodes).toMatchObject([{kind:"PLACE",key:`place:${localPlaceId}`,placeId:localPlaceId}]);
    expect(offlineBoulderDraftPlaces([entry],"618fd3dd-7f55-7c33-b2c7-66c6f7f14d30")).toEqual([]);
    const receipt={schemaVersion:9 as const,contract:"topomare.rockdev.offline-sync.v9" as const,
      batchId:batch.batchId,stage:"COMMITTED" as const,replayed:false,acceptedAt:time,
      results:[{operationId,status:"APPLIED" as const,recordId:"718fd3dd-7f55-7c33-b2c7-66c6f7f14d31",
        localPlaceId}]};
    expect(offlineBoulderDraftPlaces([{...entry,receipt}],actor)).toEqual([]);
  });
});
