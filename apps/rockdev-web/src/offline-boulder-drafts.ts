import {RockdevPlaceV5Schema,type RockdevPlaceV5} from "@topomare/rockdev-contracts";
import type {RockdevOfflineQueueEntry} from "./offline-storage.js";

/** Local boulders join the same map grouping input as saved server places. */
export function offlineBoulderDraftPlaces(entries:readonly RockdevOfflineQueueEntry[],accountId:string):RockdevPlaceV5[]{
  const places:RockdevPlaceV5[]=[];
  for(const entry of entries){
    if((entry.batch.schemaVersion!==9&&entry.batch.schemaVersion!==10)||entry.batch.accountId!==accountId)continue;
    for(const operation of entry.batch.operations){
      if(operation.kind!=="BOULDER_CREATE")continue;
      const result=entry.receipt&&"schemaVersion" in entry.receipt&&(entry.receipt.schemaVersion===9||entry.receipt.schemaVersion===10)?
        entry.receipt.results.find(item=>item.operationId===operation.operationId):undefined;
      if(result?.status==="APPLIED")continue;
      places.push(RockdevPlaceV5Schema.parse({placeId:operation.localPlaceId,
        name:operation.name,kind:"BOULDER",featureKind:operation.featureKind,
        parentPlaceId:null,depth:0,lifecycle:"POTENTIAL_UNVISITED",source:"DIRECT",
        aggregateRevision:1,geometryRevision:1,location:operation.location,
        positionSource:operation.positionSource,originatingCandidateId:null,
        ...(operation.notes?{notes:operation.notes}:{}),characteristics:[],
        management:{renameMode:"NONE",deletion:{status:"BLOCKED",blockers:["UNAUTHORIZED"]}},
        createdAt:operation.observedAt,updatedAt:operation.observedAt}));
    }
  }
  return places;
}
