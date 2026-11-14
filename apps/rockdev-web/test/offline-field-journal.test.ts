import {describe,expect,it} from "vitest";
import {RockdevPlaceV5Schema,type RockdevOfflineOperationV9} from "@topomare/rockdev-contracts";
import {offlinePlaceDrafts,validateOfflineCapture,recoverOfflineStructuralDraft} from "../src/offline-field-journal.js";
import type {RockdevOfflineQueueEntry,RockdevOfflineWorkspace} from "../src/offline-storage.js";

const actor="00000000-0000-4000-8000-000000000001",placeId="00000000-0000-4000-8000-000000000002";
const time="2026-09-28T00:00:00.000Z";
const place=RockdevPlaceV5Schema.parse({placeId,kind:"BOULDER",featureKind:"BOULDER",name:"Saved Boulder",
  parentPlaceId:null,depth:0,source:"DIRECT",lifecycle:"DEVELOPMENT_STARTED",aggregateRevision:3,geometryRevision:2,
  location:{type:"Point",coordinates:[-9,38]},positionSource:"GPS",originatingCandidateId:null,characteristics:[],
  createdAt:time,updatedAt:time,management:{renameMode:"DIRECT",deletion:{status:"ALLOWED",blockers:[]}}});
const operations:RockdevOfflineOperationV9[]=[
  {kind:"FIELD_PATCH",operationId:"00000000-0000-4000-8000-000000000003",observedAt:time,
    recordKind:"PLACE",recordId:placeId,fieldKey:"NAME",expectedFieldRevision:1,value:"Field name"},
  {kind:"BOULDER_POSITION",operationId:"00000000-0000-4000-8000-000000000004",observedAt:time,placeId,
    expectedAggregateRevision:3,expectedGeometryRevision:2,location:{type:"Point",coordinates:[-9.1,38.1]},positionSource:"MANUAL"},
  {kind:"PLACE_TRANSITION",operationId:"00000000-0000-4000-8000-000000000005",observedAt:time,placeId,
    expectedAggregateRevision:3,lifecycle:"BUSTED"},
];
const entry:RockdevOfflineQueueEntry={batch:{schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",
  batchId:"00000000-0000-4000-8000-000000000006",deviceId:actor,createdAt:time,
  accountId:actor,submissionState:"NEVER_ATTEMPTED",sequence:1,operations,objects:[]},
  submissionState:"NEVER_ATTEMPTED",attempts:0,earlierAttemptsUnknown:false};

describe("account field journal previews",()=>{
  it("shows retired stages as early and recovers them without rewriting the saved retry",()=>{
    const original={...operations[2],lifecycle:"POTENTIAL_UNVISITED"} as unknown as RockdevOfflineOperationV9;
    const saved={...entry,batch:{...entry.batch,operations:[original]}} as RockdevOfflineQueueEntry;
    const bytes=JSON.stringify(saved);
    expect(offlinePlaceDrafts([saved],actor).apply({...place,lifecycle:"DEVELOPMENT_ADVANCED"}))
      .toMatchObject({lifecycle:"DEVELOPMENT_STARTED"});
    const workspace={schemaVersion:12,placeHierarchy:{places:[{...place,aggregateRevision:4}]},
      fieldProblems:[],drawingBases:[]} as unknown as RockdevOfflineWorkspace;
    expect(recoverOfflineStructuralDraft(original,{operationId:original.operationId,status:"STALE",aggregateRevision:4},workspace))
      .toMatchObject({operation:{lifecycle:"DEVELOPMENT_STARTED",expectedAggregateRevision:4}});
    expect(JSON.stringify(saved)).toBe(bytes);
  });
  it.each([12,13,14,15,16])("recovers position or stage from workspace v%s and refuses a later concurrent change",(schemaVersion)=>{
    const latest={...place,aggregateRevision:4,geometryRevision:3};
    const workspace={schemaVersion,placeHierarchy:{places:[latest]},fieldProblems:[],drawingBases:[]} as unknown as RockdevOfflineWorkspace;
    for(const original of operations.slice(1)){
      const receipt={operationId:original.operationId,status:"STALE" as const,aggregateRevision:4,geometryRevision:3};
      const recovered=recoverOfflineStructuralDraft(original,receipt,workspace);
      expect(recovered.operation).toMatchObject({expectedAggregateRevision:4});
      if(original.kind==="BOULDER_POSITION")expect(recovered.operation).toMatchObject({expectedGeometryRevision:3,location:original.location});
      expect(()=>recoverOfflineStructuralDraft(original,{...receipt,aggregateRevision:5},workspace)).toThrow("changed again");
      expect(original).toMatchObject({expectedAggregateRevision:3});
    }
  });
  it("retains the archive intention and refuses a lifecycle changed after the comparison",()=>{
    const original:RockdevOfflineOperationV9={kind:"ARCHIVE_STATE",operationId:actor,observedAt:time,
      targetKind:"PROBLEM",targetId:placeId,expectedLifecycleRevision:2,archiveState:"ARCHIVED",reason:"Field evidence"};
    const workspace={schemaVersion:12,placeHierarchy:{places:[]},fieldProblems:[{problemId:placeId,lifecycleRevision:4}],drawingBases:[]} as unknown as RockdevOfflineWorkspace;
    const receipt={operationId:actor,status:"STALE" as const,lifecycleRevision:4};
    expect(recoverOfflineStructuralDraft(original,receipt,workspace)).toEqual({
      operation:{...original,expectedLifecycleRevision:4},revisionKey:"archive:PROBLEM:4"});
    expect(()=>recoverOfflineStructuralDraft(original,{...receipt,lifecycleRevision:5},workspace)).toThrow("changed again");
    expect(()=>recoverOfflineStructuralDraft(original,{...receipt,status:"REJECTED"},workspace)).toThrow("stale result");
  });
  it("shows pending v9 work in map and Browse while retaining the saved server baseline",()=>{
    const drafts=offlinePlaceDrafts([entry],actor);
    expect(drafts.apply(place)).toMatchObject({name:"Field name",lifecycle:"BUSTED",
      location:{coordinates:[-9.1,38.1]},positionSource:"MANUAL",aggregateRevision:3,geometryRevision:2});
    expect(drafts.ids.has(placeId)).toBe(true);
    expect(place.name).toBe("Saved Boulder");
    expect(offlinePlaceDrafts([entry],placeId).apply(place)).toEqual(place);
    const receipt={schemaVersion:9 as const,contract:"topomare.rockdev.offline-sync.v9" as const,
      batchId:entry.batch.batchId,stage:"NEEDS_REVIEW" as const,replayed:false,acceptedAt:time,
      results:operations.map(operation=>({operationId:operation.operationId,status:"APPLIED" as const}))};
    expect(offlinePlaceDrafts([{...entry,receipt}],actor).apply(place)).toEqual(place);
  });
  it("rejects unsaved targets and stale geometry without discarding existing drafts",()=>{
    const workspace={schemaVersion:12,placeHierarchy:{places:[place]},fieldRevisions:[{
      recordKind:"PLACE",recordId:placeId,fieldKey:"NAME",revision:1}],fieldProblems:[],drawingBases:[]} as unknown as RockdevOfflineWorkspace;
    for(const operation of operations)expect(()=>validateOfflineCapture(operation,workspace)).not.toThrow();
    expect(()=>validateOfflineCapture({...operations[1]!,expectedGeometryRevision:1} as RockdevOfflineOperationV9,workspace))
      .toThrow("matching saved revision");
    expect(()=>validateOfflineCapture({...operations[0]!,recordId:actor} as RockdevOfflineOperationV9,workspace))
      .toThrow("matching saved revision");
    expect(entry.batch.operations).toEqual(operations);
  });
});
