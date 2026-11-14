import {ZodError} from "zod";
import {randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import type {DatabasePool} from "../src/database.js";
import type {AccessService} from "../src/access-service.js";
import {RockdevPlaceError,type RockdevPlaceService} from "../src/rockdev/place-service.js";
import {RockdevPhotoPolicyError} from "../src/rockdev/photo-service.js";
import {CollaborationError,CollaborationService} from "../src/rockdev/collaboration-service.js";
import {RockdevOfflineSyncV9Service} from "../src/rockdev/offline-sync-v9-service.js";
import {canonicalJson,type RockdevOfflineOperationV9} from "@topomare/rockdev-contracts";
import {createHash} from "node:crypto";
import {ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import type {ClimbingPlaces} from '../src/rockdev/climbing-places.js';

function fixture(owner?:Pick<ClimbingPlaces,'create'|'position'|'stage'|'detail'>){
  const batches=new Map<string,{actor_user_id:string;request_sha256:string;accepted_at:Date}>();
  const operations=new Map<string,unknown>();
  const commits=new Map<string,unknown>();
  const appliedFields=new Map<string,{request_sha256:string;response_snapshot:unknown}>();
  const appliedPlaces=new Map<string,{request_sha256:string;response_snapshot:unknown}>();
  const appliedArchives=new Map<string,{request_sha256:string;response_snapshot:unknown}>();
  const identities=new Map<string,{batch_id:string;request:unknown}>();
  const archiveBaselines=new Map<string,{lifecycle_revision:string;archived:boolean}>();
  let audits=0;
  let failReceiptInsert=false;
  const query=async(sql:string,parameters:unknown[]=[]):Promise<{rows:Record<string,unknown>[];rowCount:number}>=>{
    const key=String(parameters[0]);
    if(sql.includes("INSERT INTO rockdev.offline_sync_batches_v9")){
      if(batches.has(key))return {rows:[],rowCount:0};
      const row={actor_user_id:String(parameters[1]),request_sha256:String(parameters[3]),accepted_at:new Date()};
      batches.set(key,row);return {rows:[{accepted_at:row.accepted_at}],rowCount:1};
    }
    if(sql.includes("SELECT actor_user_id,request_sha256,accepted_at"))
      return {rows:batches.has(key)?[batches.get(key)!]:[],rowCount:batches.has(key)?1:0};
    if(sql.includes("INSERT INTO rockdev.offline_sync_operation_identities_v9")){
      const id=`${parameters[0]}:${parameters[1]}`;
      if(identities.has(id))return {rows:[],rowCount:0};
      identities.set(id,{batch_id:String(parameters[2]),request:JSON.parse(String(parameters[3]))});
      return {rows:[],rowCount:1};
    }
    if(sql.includes("SELECT batch_id,request FROM rockdev.offline_sync_operation_identities_v9")){
      const row=identities.get(`${parameters[0]}:${parameters[1]}`);return {rows:row?[row]:[],rowCount:row?1:0};
    }
    if(sql.includes("JOIN rockdev.offline_sync_batches_v9")){
      const receipt=commits.get(key),batch=batches.get(key);
      return {rows:receipt&&batch?[{actor_user_id:batch.actor_user_id,receipt}]:[],rowCount:receipt?1:0};
    }
    if(sql.includes("SELECT receipt FROM rockdev.offline_sync_operation_receipts_v9")){
      const receipt=operations.get(`${key}:${String(parameters[1])}`);
      return {rows:receipt?[{receipt}]:[],rowCount:receipt?1:0};
    }
    if(sql.includes("FROM rockdev.collaboration_mutations")){
      const row=appliedFields.get(String(parameters[1]));
      return {rows:row?[row]:[],rowCount:row?1:0};
    }
    if(sql.includes("SELECT lifecycle_revision::text")){
      const row=archiveBaselines.get(key);return {rows:row?[row]:[],rowCount:row?1:0};
    }
    if(sql.includes("FROM rockdev.boulder_place_actions")||sql.includes("FROM rockdev.topo_lifecycle_mutations")){
      const row=(sql.includes("topo_lifecycle_mutations")?appliedArchives:appliedPlaces).get(String(parameters[1]));
      return {rows:row?[row]:[],rowCount:row?1:0};
    }
    if(sql.includes("INSERT INTO rockdev.offline_sync_operation_receipts_v9")){
      if(failReceiptInsert){failReceiptInsert=false;throw new Error("receipt connection lost");}
      operations.set(`${key}:${String(parameters[1])}`,JSON.parse(String(parameters[4])) as unknown);
      return {rows:[],rowCount:1};
    }
    if(sql.includes("INSERT INTO rockdev.offline_sync_commits_v9")){
      if(commits.has(key))return {rows:[],rowCount:0};
      commits.set(key,JSON.parse(String(parameters[2])) as unknown);return {rows:[],rowCount:1};
    }
    if(sql.includes("SELECT receipt FROM rockdev.offline_sync_commits_v9")){
      const receipt=commits.get(key);return {rows:receipt?[{receipt}]:[],rowCount:receipt?1:0};
    }
    if(sql.includes("INSERT INTO rockdev.audit_events")){audits++;return {rows:[],rowCount:1};}
    if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK"||sql.includes("pg_advisory_xact_lock"))
      return {rows:[],rowCount:0};
    throw new Error(`Unexpected SQL: ${sql}`);
  };
  const pool={query,connect:async()=>({query,release:()=>undefined})} as unknown as DatabasePool;
  const check=vi.fn().mockResolvedValue({allowed:true});
  const offlineMutationDigest=vi.fn((request:{recordKind:string;recordId:string;fieldKey:string;
    expectedFieldRevision:number;value:unknown})=>createHash("sha256").update(canonicalJson({
      target:{recordKind:request.recordKind,recordId:request.recordId,fieldKey:request.fieldKey},
      expectedFieldRevision:request.expectedFieldRevision,value:typeof request.value==="string"?
        request.value.trim():request.value})).digest("hex"));
  const mutateOffline=vi.fn(async(_actor:string,request:{mutationId:string;value:unknown})=>{
    appliedFields.set(request.mutationId,{request_sha256:offlineMutationDigest(request as never),
      response_snapshot:{fieldRevision:2}});
    return {fieldRevision:2};
  });
  const positionBoulder=vi.fn(async(_actor:string,boulderId:string,request:{mutationId:string;location:unknown;positionSource:string})=>{
    const place={placeId:boulderId,kind:"BOULDER",name:"Positioned",parentPlaceId:null,depth:0,
      source:"DIRECT",lifecycle:"DEVELOPMENT_STARTED",featureKind:"BOULDER",aggregateRevision:2,geometryRevision:2,
      location:request.location,positionSource:request.positionSource,originatingCandidateId:null,characteristics:[],
      createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
      management:{renameMode:"DIRECT",deletion:{status:"ALLOWED",blockers:[]}}};
    appliedPlaces.set(request.mutationId,{request_sha256:createHash("sha256").update(
      canonicalJson({boulderId,request})).digest("hex"),response_snapshot:place});
    return {place};
  });
  const archiveProblem=vi.fn(async(_actor:string,targetId:string,request:{mutationId:string;reason:string;expectedLifecycleRevision:number})=>{
    const result={targetId,targetKind:"PROBLEM",archiveState:"ARCHIVED",lifecycleRevision:request.expectedLifecycleRevision+1,replayed:false};
    appliedArchives.set(request.mutationId,{request_sha256:createHash("sha256").update(canonicalJson({
      targetKind:"PROBLEM",targetId,operation:"ARCHIVE",...request})).digest("hex"),response_snapshot:result});
    return result;
  });
  const createBoulder=vi.fn().mockResolvedValue({place:{placeId:randomUUID()}});
  const detail=vi.fn();
  const service=new RockdevOfflineSyncV9Service(pool,{check} as unknown as AccessService,
    {createBoulder,positionBoulder,detail} as unknown as RockdevPlaceService,
    {mutateOffline,offlineMutationDigest} as unknown as CollaborationService,
    {archiveProblem} as never,undefined,undefined,undefined,owner);
  const actor=randomUUID(),recordId=randomUUID();
  const field=(value:string)=>({kind:"FIELD_PATCH" as const,operationId:randomUUID(),
    observedAt:new Date().toISOString(),recordKind:"PLACE" as const,recordId,fieldKey:"NAME",
    expectedFieldRevision:1,value});
  const batch=(operations:RockdevOfflineOperationV9[])=>({schemaVersion:9 as const,
    contract:"topomare.rockdev.offline-sync.v9" as const,batchId:randomUUID(),deviceId:randomUUID(),
    createdAt:new Date().toISOString(),operations});
  return {service,actor,field,batch,mutateOffline,createBoulder,positionBoulder,archiveProblem,detail,check,
    archiveBaseline:(id:string,revision:number,archived:boolean)=>archiveBaselines.set(id,{lifecycle_revision:String(revision),archived}),
    loseNextReceipt:()=>{failReceiptInsert=true;},
    count:()=>({operations:operations.size,commits:commits.size,audits})};
}

describe("offline sync v9 receipt boundary",()=>{
  it('preserves the human credential when replaying saved field edits',async()=>{
    const f=fixture(),credential={kind:'BEARER' as const,authorization:'Bearer original-offline-user'};
    await f.service.submit(f.actor,f.batch([f.field('Shared value')]),credential);
    expect(f.mutateOffline).toHaveBeenCalledWith(f.actor,expect.objectContaining({value:'Shared value'}),
      Buffer.from(JSON.stringify(credential)).toString('base64url'));
  });
  it('replays an owner position after losing the local receipt without invoking the old writer',async()=>{
    const placeId=randomUUID(),receipts=new Map<string,unknown>();let writes=0;
    const position=vi.fn(async(_credential:string,id:string,request:{mutationId:string})=>{
      if(!receipts.has(request.mutationId)){writes++;receipts.set(request.mutationId,{place:{placeId:id,aggregateRevision:9,geometryRevision:9}});}
      return receipts.get(request.mutationId);
    });
    const owner={position,create:vi.fn(),stage:vi.fn(),detail:vi.fn()} as unknown as Pick<ClimbingPlaces,'create'|'position'|'stage'|'detail'>;
    const f=fixture(owner),credential={kind:'BEARER' as const,authorization:'Bearer original-offline-user'},operation={
      operationId:randomUUID(),kind:'BOULDER_POSITION' as const,placeId,expectedAggregateRevision:8,expectedGeometryRevision:8,
      location:{type:'Point' as const,coordinates:[-8,40] as [number,number]},positionSource:'GPS' as const,
      accuracyMetres:240,observedAt:'2026-11-06T12:00:00Z'};
    const batch=f.batch([operation]);f.loseNextReceipt();
    await expect(f.service.submit(f.actor,batch,credential)).rejects.toThrow('receipt connection lost');
    expect(await f.service.submit(f.actor,batch,credential)).toMatchObject({stage:'COMMITTED',results:[{status:'APPLIED',recordId:placeId,aggregateRevision:9}]});
    expect(writes).toBe(1);expect(position).toHaveBeenCalledTimes(2);expect(position.mock.calls[1]).toEqual(position.mock.calls[0]);
    expect(position.mock.calls[0]![2]).toMatchObject({mutationId:operation.operationId,expectedAggregateRevision:8,accuracyMetres:240});
    expect(f.positionBoulder).not.toHaveBeenCalled();
  });
  it('retains a saved owner operation through outages and reports revision conflicts with the saved draft',async()=>{
    const placeId=randomUUID(),position=vi.fn().mockRejectedValueOnce(new ClimbingTransportError(503,'climbing_unavailable'))
      .mockRejectedValueOnce(new ClimbingTransportError(409,'REVISION_CONFLICT'));
    const owner={position,create:vi.fn(),stage:vi.fn(),detail:vi.fn().mockResolvedValue({place:{placeId,aggregateRevision:12,geometryRevision:12}})};
    const f=fixture(owner as never),credential={kind:'BEARER' as const,authorization:'Bearer original-offline-user'},operation={
      operationId:randomUUID(),kind:'BOULDER_POSITION' as const,placeId,expectedAggregateRevision:8,expectedGeometryRevision:8,
      location:{type:'Point' as const,coordinates:[-8,40] as [number,number]},positionSource:'MANUAL' as const,observedAt:'2026-11-06T12:00:00Z'};
    const batch=f.batch([operation]);
    expect(await f.service.submit(f.actor,batch,credential)).toMatchObject({stage:'RETRY_PENDING',results:[{status:'DEFERRED'}]});
    expect(await f.service.submit(f.actor,batch,credential)).toMatchObject({stage:'NEEDS_REVIEW',results:[{status:'STALE',aggregateRevision:12,draftValue:operation}]});
    expect(position.mock.calls[1]).toEqual(position.mock.calls[0]);expect(f.positionBoulder).not.toHaveBeenCalled();
  });
  it("pins an account operation across batches and domain kinds before any domain acknowledgement",async()=>{
    const f=fixture(),first=f.field("Original field"),request=f.batch([first]);
    f.mutateOffline.mockRejectedValueOnce(new Error("Domain connection lost"));
    await expect(f.service.submit(f.actor,request)).rejects.toThrow("Domain connection lost");
    await expect(f.service.submit(f.actor,f.batch([{kind:"BOULDER_CREATE",operationId:first.operationId,
      localPlaceId:randomUUID(),observedAt:first.observedAt,name:"Reused ID",featureKind:"BOULDER",
      location:{type:"Point",coordinates:[-9,38]},positionSource:"GPS"}]))).rejects.toMatchObject({code:"idempotency_conflict"});
    await expect(f.service.submit(f.actor,f.batch([first]))).rejects.toMatchObject({code:"idempotency_conflict"});
    expect(f.createBoulder).not.toHaveBeenCalled();
    expect(await f.service.submit(f.actor,request)).toMatchObject({stage:"COMMITTED"});
    expect(f.mutateOffline).toHaveBeenCalledTimes(2);
  });
  it("retains the current archive baseline and acknowledges only a separate recovery operation",async()=>{
    const f=fixture(),operation:RockdevOfflineOperationV9={kind:"ARCHIVE_STATE",operationId:randomUUID(),
      targetKind:"PROBLEM",targetId:randomUUID(),observedAt:new Date().toISOString(),expectedLifecycleRevision:2,
      archiveState:"ARCHIVED",reason:"Field evidence"};
    f.archiveBaseline(operation.targetId,4,false);
    f.archiveProblem.mockRejectedValueOnce(new RockdevPhotoPolicyError("metadata_revision_conflict","Archive state changed"));
    const request=f.batch([operation]),receipt=await f.service.submit(f.actor,request);
    expect(receipt).toMatchObject({stage:"NEEDS_REVIEW",results:[{status:"STALE",lifecycleRevision:4,
      currentValue:{archiveState:"ACTIVE",lifecycleRevision:4},draftValue:operation}]});
    expect(await f.service.submit(f.actor,request)).toMatchObject({results:[{status:"STALE"}]});
    expect(f.archiveProblem).toHaveBeenCalledTimes(1);
    const recovery={...operation,operationId:randomUUID(),expectedLifecycleRevision:4};
    expect(await f.service.submit(f.actor,f.batch([recovery]))).toMatchObject({stage:"COMMITTED",results:[{status:"APPLIED",lifecycleRevision:5}]});
    expect(receipt.results[0]?.draftValue).toEqual(operation);
  });
  it("receipts the position the user must compare before a new geometry recovery",async()=>{
    const f=fixture(),operation:RockdevOfflineOperationV9={kind:"BOULDER_POSITION",operationId:randomUUID(),
      observedAt:new Date().toISOString(),placeId:randomUUID(),expectedAggregateRevision:1,expectedGeometryRevision:1,
      location:{type:"Point",coordinates:[-9,38]},positionSource:"GPS"};
    f.positionBoulder.mockRejectedValueOnce(new RockdevPlaceError("revision_conflict","Position changed"));
    f.detail.mockResolvedValue({place:{aggregateRevision:4,geometryRevision:3,kind:"BOULDER",lifecycle:"DEVELOPMENT_STARTED",
      location:{type:"Point",coordinates:[-9.1,38.1]},positionSource:"MANUAL"}});
    expect(await f.service.submit(f.actor,f.batch([operation]))).toMatchObject({stage:"NEEDS_REVIEW",results:[{
      status:"STALE",aggregateRevision:4,geometryRevision:3,draftValue:operation,
      currentValue:{location:{coordinates:[-9.1,38.1]},positionSource:"MANUAL"}}]});
  });
  it("uses the collaboration service's normalized digest when recovering a field write",()=>{
    const collaboration=new CollaborationService({} as DatabasePool),operation=fixture().field("  Trim me  ");
    const input={mutationId:operation.operationId,recordKind:operation.recordKind,
      recordId:operation.recordId,fieldKey:operation.fieldKey,
      expectedFieldRevision:operation.expectedFieldRevision,observedAt:operation.observedAt};
    expect(collaboration.offlineMutationDigest({...input,value:operation.value}))
      .toBe(collaboration.offlineMutationDigest({...input,value:"Trim me"}));
  });
  it("resumes a partly applied batch after a lost connection without replaying an applied field",async()=>{
    const f=fixture(),request=f.batch([f.field("first"),f.field("second")]);
    f.mutateOffline.mockResolvedValueOnce({fieldRevision:2})
      .mockRejectedValueOnce(new Error("connection lost after first receipt"));
    await expect(f.service.submit(f.actor,request)).rejects.toThrow("connection lost");
    expect(f.count()).toEqual({operations:1,commits:0,audits:0});
    const resumed=await f.service.submit(f.actor,request);
    expect(resumed).toMatchObject({stage:"COMMITTED",replayed:true,
      results:[{status:"APPLIED"},{status:"APPLIED"}]});
    expect(f.mutateOffline).toHaveBeenCalledTimes(3);
    expect(f.mutateOffline.mock.calls.map(call=>call[1].mutationId)).toEqual([
      request.operations[0]!.operationId,request.operations[1]!.operationId,request.operations[1]!.operationId]);
    expect(f.count()).toEqual({operations:2,commits:1,audits:1});
    const acknowledged=await f.service.submit(f.actor,request);
    expect(acknowledged).toMatchObject({stage:"COMMITTED",replayed:true});
    expect(f.mutateOffline).toHaveBeenCalledTimes(3);
    expect(f.count().audits).toBe(1);
  });

  it("keeps a field lease deferral retryable under its original operation ID",async()=>{
    const f=fixture(),request=f.batch([f.field("queued value")]);
    f.mutateOffline.mockRejectedValueOnce(new CollaborationError("field_locked","lease held"));
    const deferred=await f.service.submit(f.actor,request);
    expect(deferred).toMatchObject({stage:"RETRY_PENDING",results:[{status:"DEFERRED"}]});
    expect(f.count()).toEqual({operations:0,commits:0,audits:0});
    const resumed=await f.service.submit(f.actor,request);
    expect(resumed).toMatchObject({stage:"COMMITTED",replayed:true,
      results:[{operationId:request.operations[0]!.operationId,status:"APPLIED"}]});
    expect(f.mutateOffline).toHaveBeenCalledTimes(2);
  });

  it("rejects an altered payload and never applies it under a registered batch ID",async()=>{
    const f=fixture(),request=f.batch([f.field("original")]);
    await f.service.submit(f.actor,request);
    await expect(f.service.submit(f.actor,{...request,operations:[{...request.operations[0],value:"altered"}]}))
      .rejects.toMatchObject({code:"idempotency_conflict"});
    expect(f.mutateOffline).toHaveBeenCalledTimes(1);
  });

  it("retains stale values and stops a later operation when its live grant is revoked",async()=>{
    const f=fixture(),request=f.batch([f.field("mine"),f.field("after revocation")]);
    f.mutateOffline.mockRejectedValueOnce(new CollaborationError("field_stale","field changed",
      {fieldRevision:3,value:"theirs"}));
    f.check.mockResolvedValueOnce({allowed:true}).mockResolvedValueOnce({allowed:false});
    const receipt=await f.service.submit(f.actor,request);
    expect(receipt).toMatchObject({stage:"NEEDS_REVIEW",results:[
      {status:"STALE",fieldRevision:3,currentValue:"theirs",draftValue:"mine"},
      {status:"REVOKED",draftValue:"after revocation",reason:"grant_revoked"}]});
    expect(f.mutateOffline).toHaveBeenCalledTimes(1);
    expect(f.count()).toEqual({operations:2,commits:1,audits:1});
  });

  it("acknowledges a committed normalized edit after receipt loss even if its grant was revoked",async()=>{
    const f=fixture(),request=f.batch([f.field("  trimmed value  ")]);
    f.loseNextReceipt();
    await expect(f.service.submit(f.actor,request)).rejects.toThrow("receipt connection lost");
    f.check.mockResolvedValue({allowed:false});
    const recovered=await f.service.submit(f.actor,request);
    expect(recovered).toMatchObject({stage:"COMMITTED",results:[{status:"APPLIED",fieldRevision:2}]});
    expect(f.mutateOffline).toHaveBeenCalledTimes(1);
    expect(f.check).toHaveBeenCalledTimes(1);
  });

  it("returns the local draft identity with the committed geotagged place",async()=>{
    const f=fixture(),localPlaceId=randomUUID(),operationId=randomUUID();
    const request={schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",
      batchId:randomUUID(),deviceId:randomUUID(),createdAt:new Date().toISOString(),
      operations:[{kind:"BOULDER_CREATE",operationId,localPlaceId,observedAt:new Date().toISOString(),
        name:"Independent draft",featureKind:"BOULDER",location:{type:"Point",coordinates:[-25.5,37.8]},
        positionSource:"GPS"}]};
    const receipt=await f.service.submit(f.actor,request);
    expect(receipt).toMatchObject({stage:"COMMITTED",results:[{status:"APPLIED",localPlaceId,
      recordId:expect.any(String)}]});
    expect(f.createBoulder).toHaveBeenCalledWith(f.actor,expect.objectContaining({
      mutationId:operationId,parentPlaceId:null,location:{type:"Point",coordinates:[-25.5,37.8]}}));
  });
  it("does not apply dependent work after a rejected earlier operation",async()=>{
    const f=fixture(),first=f.field("first"),second={...f.field("second"),dependsOn:[first.operationId]};
    f.mutateOffline.mockRejectedValueOnce(new CollaborationError("field_stale","Changed",{fieldRevision:3,value:"other"}));
    const result=await f.service.submit(f.actor,f.batch([first,second]));
    expect(result).toMatchObject({stage:"NEEDS_REVIEW",results:[{status:"STALE"},
      {operationId:second.operationId,status:"REJECTED",reason:"dependency_failed"}]});
    expect(f.mutateOffline).toHaveBeenCalledTimes(1);
  });
  it("keeps dependent operations retryable while a prerequisite is deferred",async()=>{
    const f=fixture(),first=f.field("first"),second={...f.field("second"),dependsOn:[first.operationId]};
    const batch=f.batch([first,second]);
    f.mutateOffline.mockRejectedValueOnce(new CollaborationError("field_locked","Busy"));
    expect(await f.service.submit(f.actor,batch)).toMatchObject({stage:"RETRY_PENDING",
      results:[{status:"DEFERRED"},{status:"DEFERRED",reason:"dependency_pending"}]});
    expect(f.count().operations).toBe(0);
    expect(await f.service.submit(f.actor,batch)).toMatchObject({stage:"COMMITTED"});
    expect(f.mutateOffline).toHaveBeenCalledTimes(3);
  });

  it("recovers a committed position after receipt loss and grant revocation",async()=>{
    const f=fixture(),operation:RockdevOfflineOperationV9={kind:"BOULDER_POSITION",operationId:randomUUID(),
      observedAt:new Date().toISOString(),placeId:randomUUID(),expectedAggregateRevision:1,expectedGeometryRevision:1,
      location:{type:"Point",coordinates:[-9,38]},positionSource:"GPS",accuracyMetres:5};
    const batch=f.batch([operation]);f.loseNextReceipt();
    await expect(f.service.submit(f.actor,batch)).rejects.toThrow("receipt connection lost");
    f.check.mockResolvedValue({allowed:false});
    expect(await f.service.submit(f.actor,batch)).toMatchObject({stage:"COMMITTED",
      results:[{status:"APPLIED",recordId:operation.placeId,aggregateRevision:2,geometryRevision:2}]});
    expect(f.positionBoulder).toHaveBeenCalledTimes(1);
  });
  it("recovers an attributed archive receipt before checking a later revoked grant",async()=>{
    const f=fixture(),operation:RockdevOfflineOperationV9={kind:"ARCHIVE_STATE",operationId:randomUUID(),
      observedAt:new Date().toISOString(),targetKind:"PROBLEM",targetId:randomUUID(),expectedLifecycleRevision:1,
      archiveState:"ARCHIVED",reason:"Field inspection"};
    const batch=f.batch([operation]);f.loseNextReceipt();
    await expect(f.service.submit(f.actor,batch)).rejects.toThrow("receipt connection lost");
    f.check.mockResolvedValue({allowed:false});
    expect(await f.service.submit(f.actor,batch)).toMatchObject({stage:"COMMITTED",
      results:[{status:"APPLIED",recordId:operation.targetId,lifecycleRevision:2}]});
    expect(f.archiveProblem).toHaveBeenCalledTimes(1);
  });

  it("receipts an invalid field and continues independent work",async()=>{
    const f=fixture(),request=f.batch([f.field("invalid"),f.field("valid")]);
    f.mutateOffline.mockRejectedValueOnce(new ZodError([{code:"custom",path:["value"],message:"Invalid field"}]));
    const result=await f.service.submit(f.actor,request);
    expect(result).toMatchObject({stage:"NEEDS_REVIEW",results:[{status:"REJECTED",reason:"invalid_field_value"},{status:"APPLIED"}]});
    expect(f.mutateOffline).toHaveBeenCalledTimes(2);
  });

});
