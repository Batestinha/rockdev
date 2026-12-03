import {createHash,randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import pg,{type PoolClient} from "pg";
import type {DatabasePool} from "../src/database.js";
import {describe,expect,it,vi} from "vitest";
import {DrawingRevisionResultSchema} from "@topomare/rockdev-contracts";
import {discoveryDatabaseFixture,discoveryTestDatabaseUrl} from "./discovery-database-fixture.js";
import {RockdevPhotoService,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevTopoWorkflowService} from "../src/rockdev/topo-workflow-service.js";
import {DrawpileCommandAgentRejectedError} from "../src/rockdev/drawpile-command-agent.js";
import {DrawpileOutboxWorker} from "../src/rockdev/drawpile-outbox-worker.js";
import {DrawingRevisionWorker} from "../src/rockdev/drawing-revision-worker.js";
import {SOURCE_IMPORT_ACTOR,SourceTopoFeed,SourceTopoImporter,sourceImportAccess} from "../src/rockdev/source-topo-importer.js";
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingNative} from '../src/rockdev/climbing-native.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function rejectedSource(owner:PoolClient,pool:DatabasePool,scenario:string,routeCount=2){
  const person=randomUUID(),boulder=randomUUID(),image=Buffer.from(`fixture topo photo ${boulder}`),sha=createHash("sha256").update(image).digest("hex"),pixel="b".repeat(64);
  const access=sourceImportAccess({check:async()=>({allowed:false})}) as never;
  await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'source-reset-fixture',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,person]);
  await owner.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
  const sourceId=randomUUID(),subjects=Array.from({length:routeCount},(_,index)=>`source-route-${index+1}`);
  const place=ropedCreationRecord(boulder,'CLIFF',randomUUID(),'Fixture cliff');
  const climbs=subjects.map(subjectId=>({...ropedCreationRecord(randomUUID(),'ROUTE',boulder,'Fixture route'),sources:[{sourceId,subjectId}]}));
  for(const record of [place,...climbs])await owner.query(
    'INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,1,true,$2,$3)',
    [record.id,[record.id],JSON.stringify(record)]);
  const gateway:RockdevMediaGateway={
    authorizeUpload:async()=>({uploadUrl:"https://media.example/v1/uploads/x/content?cap=abc",uploadMethod:"PUT",requiredHeaders:{"x-test":"1"}}),
    finalizeUpload:async()=>({objectKey:`sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:image.length,mimeType:"image/jpeg",width:747,height:528,
      canonicalPixelSha256:pixel,pixelDecoderSha256:"c".repeat(64),verifiedAt:new Date().toISOString()}),
    authorizeRead:async()=>({url:"https://media.example/photo",expiresAt:new Date(Date.now()+120000).toISOString()}),
    uploadStatus:async({uploadId})=>({schemaVersion:1,contract:"topomare.rockdev.protected-upload.v1",uploadId,chunkByteSize:1048576,totalByteSize:image.length,staged:true,received:[]}),
    resumeUpload:async()=>{throw new Error("Unexpected fixture upload renewal");},
  };
  const sourceLines=subjects.map((sourceSubjectId,index)=>({sourceSubjectId,label:String(index+1),points:[{x:0.2+index/10,y:0.9},{x:0.3+index/10,y:0.1}]}));
  await owner.query(`INSERT INTO rockdev.source_topo_inbox(sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes)
    VALUES((SELECT coalesce(max(sequence),0)+1 FROM rockdev.source_topo_inbox),
      $1,$2,$3,747,528,7,'Fixture publisher p7',$4,$5)`,[sourceId,randomUUID(),sha,JSON.stringify(sourceLines),image]);
  const photos=new RockdevPhotoService(pool,access,gateway,undefined,new ClimbingNative(pool,{} as ClimbingClient,undefined,SOURCE_IMPORT_ACTOR));
  const topos=new RockdevTopoWorkflowService(pool,photos,gateway);
  const importer=new SourceTopoImporter(pool,photos,topos,{controlOrigin:"https://media.example",rockdevOrigin:"https://rockdev.example"});
  const tick=async()=>{
    await owner.query('SET LOCAL ROLE rockdev_api');
    try{await importer.tick();}finally{await owner.query('RESET ROLE');}
  };
  await new SourceTopoFeed(pool,"https://fixture.invalid","fixture").admit();
  const importId=(await owner.query("SELECT id FROM rockdev.source_topo_imports WHERE source_id=$1",[sourceId])).rows[0].id;
  const session="0"+randomUUID().replaceAll("-","").slice(0,25);
  let layer=0, revisionNumber=0;
  const native={reset:7,painted:false,occupied:false};
  const agent={
    provisionDocument:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
      payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,sessionAlias:r.bootstrapContract.sessionAlias,
      drawpileSessionUlid:session,photoLayerId:1,bootstrapContractSha256:r.bootstrapContractSha256,
      backgroundBlobSha256:r.bootstrapContract.backgroundBlobSha256,backgroundPixelSha256:r.bootstrapContract.backgroundPixelSha256,
      adminDescriptionSha256:r.bootstrapContract.adminDescriptionSha256,resetThreshold:0,verification:{serverRelease:"2.3.0",protocolVersion:"25.1",
        sessionHosted:true,photoLayerName:"PHOTO",photoLayerBottom:true,photoLayerLocked:true,photoLayerWritePolicy:"OPERATOR_ONLY",
        routeLayerPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",automaticHistoryReset:false}}),
    createRouteLayer:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
      payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,
      lineId:r.lineId,semanticLayerId:r.semanticLayerId,stableCode:r.stableCode,layerName:r.layerName,drawpileLayerId:257*(++layer),
      verification:{serverRelease:"2.3.0",protocolVersion:"25.1",layerIdUnique:true,photoLayerUnchanged:true,
        brushPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",structuralWritesOperatorOnly:true,automaticHistoryReset:false}}),
    replayTopoContribution:vi.fn(async(r:any)=>{
      if(scenario==="misleading failure status")throw new DrawpileCommandAgentRejectedError("contribution_identity_conflict");
      if(r.baseResetStartId!==native.reset)throw new DrawpileCommandAgentRejectedError("session_reset_conflict");
      if(scenario==="occupied after cut"&&r.replayPolicy==="SOURCE_IMPORT_EMPTY_ROUTE_LAYER_V1")
        throw new DrawpileCommandAgentRejectedError("contribution_identity_conflict");
      native.painted=true;
      return {schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
        payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,lineId:r.lineId,
        contributionId:r.contributionId,actorUserId:r.actorUserId,recordingSha256:r.recordingSha256,
        layerName:r.layerName,drawpileLayerId:r.targetRouteLayerId,replayedMessageCount:72,
        verification:{serverRelease:"2.3.0",protocolVersion:"25.1",recordingDigestVerified:true,
          baseSessionAndResetMatched:true,laterLiveHistoryAccepted:true,brushMessagesOnly:true,contributionLayerImmutable:true,
          durableSynchronized:true}};
    }),
  };
  const reads={authorizeRead:async(r:any)=>({...r,url:"https://media.example/read",expiresAt:new Date(Date.now()+120000).toISOString()})};
  const worker=new DrawpileOutboxWorker(pool as never,agent as never,reads,reads,{workerInstanceId:"source-topo-test",
    recoveryAfterSeconds:30,maxAttempts:3,retryBaseSeconds:1,retryMaxSeconds:10,minimumReadAuthorizationLifetimeMs:5000});
  const run=async()=>{
    await owner.query('SET LOCAL ROLE rockdev_drawpile_worker');
    try{return await worker.runOnce();}finally{await owner.query('RESET ROLE');}
  };
  const step=async()=>{const result=await run();if(result.status!=="SUCCEEDED")throw new Error(JSON.stringify(result));return result;};
  const producer={reconcile:vi.fn(async(request:any)=>{
    const {numbering,...identity}=request;
    const pngSha=createHash("sha256").update(`fixture revision ${boulder} ${++revisionNumber}`).digest("hex");
    const counts=Object.fromEntries(request.activeLines.map((line:{problemId:string})=>[line.problemId,
      native.painted||native.occupied||native.reset!==7&&scenario==="occupied cut"?5:0]));
    return DrawingRevisionResultSchema.parse({...identity,cutResetStartId:native.reset,cutHistoryPosition:20+revisionNumber,
      recordingPrefixSha256:"d".repeat(64),renderedObjectKey:`sha256/${pngSha.slice(0,2)}/${pngSha}`,
      renderedPngSha256:pngSha,renderedPngByteSize:2048,verificationResult:{exactPrefixVerified:true,
        activeLineMappingVerified:true,photoLayerBottomVerified:true,routeBrushPolicyVerified:true,activeLinePixelCounts:counts,
        background:{blobSha256:sha,canonicalPixelSha256:native.reset!==7&&scenario==="changed background"?"9".repeat(64):pixel,photoLayerId:1},
        presentation:{schemaVersion:6,policy:"ROCKSUITE_TOPO_V2",palette:["#ff00e3"],defaultColor:"#ff00e3",
          ...(numbering?{numbering}:{}),routes:request.activeLines.map((line:{problemId:string},index:number)=>({
            lineId:line.problemId,number:index+1,labelColor:"#ff00e3",labelDrawn:Boolean(counts[line.problemId]),
            startPosition:counts[line.problemId]?[index*10,90]:null
          }))},
        ...(request.attributedContributions?{attributedContributions:request.attributedContributions}:{})},verifiedAt:new Date().toISOString()});
  })};
  const revisions=new DrawingRevisionWorker(pool,producer,0);
  const captureCut=async()=>{
    const result=await revisions.processNext();
    if(result.status==="FAILED"){
      const row=(await owner.query("SELECT last_error FROM rockdev.outbox WHERE id=$1",[result.outboxId])).rows[0];
      throw new Error(`Fixture revision failed: ${row?.last_error ?? "no retained failure"}`);
    }
    return result;
  };

  const put=vi.spyOn(globalThis,"fetch").mockResolvedValue(new Response(null,{status:204}));
  try{await tick();}finally{put.mockRestore();}
  expect(JSON.stringify((await owner.query("SELECT state,failure_code FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0])).toBe(JSON.stringify({state:"PENDING",failure_code:null}));
  const lines=(await owner.query(`SELECT line.id,line.created_by FROM rockdev.source_topo_import_lines input
    JOIN rockdev.topo_lines line ON line.id=input.line_id WHERE input.import_id=$1 ORDER BY input.source_label`,[importId])).rows;
  expect(lines.map(line=>line.created_by)).toEqual(Array.from({length:routeCount},()=>SOURCE_IMPORT_ACTOR));
  expect(await step()).toMatchObject({commandTopic:"drawpile.document.provision"});
  for(const _ of lines)expect(await step()).toMatchObject({commandTopic:"drawpile.route_layer.create"});
  await tick();
  expect(agent.replayTopoContribution).not.toHaveBeenCalled();
  expect(await captureCut()).toMatchObject({status:"SUCCEEDED"});

  // A person cannot open the layer while the import is still writing to it.
  const editing=new RockdevTopoWorkflowService(pool,photos,gateway,"https://draw.example");
  await expect(editing.launchEditor({userId:SOURCE_IMPORT_ACTOR,displayName:"Editor"},lines[0].id,{mutationId:randomUUID()})).rejects.toMatchObject({code:"drawing_unavailable"});

  await tick();
  const originals=(await owner.query(`SELECT recording.* FROM rockdev.offline_markup_recordings_v9 recording
    JOIN rockdev.source_topo_import_lines input ON input.operation_id=recording.operation_id
    WHERE input.import_id=$1 ORDER BY recording.operation_id`,[importId])).rows;
  const document=(await owner.query("SELECT drawing_document_id FROM rockdev.topo_lines WHERE id=$1",[lines[0].id])).rows[0].drawing_document_id;
  const rejected=async(code:string)=>expect(await run()).toMatchObject({status:"FAILED",failureCode:code,retryable:false});
  native.reset=8;
  for(const _ of originals)await rejected(scenario==="misleading failure status"
    ?"agent_rejected_contribution_identity_conflict":"agent_rejected_session_reset_conflict");
  expect(native.painted).toBe(false);
  const view=importer as unknown as {lines(importId:string):Promise<unknown[]>};
  const beforeRecovery=await view.lines(importId);
  return {agent, beforeRecovery, captureCut, document, editing, importId, lines, native, originals,
    pixel, rejected, run, session, step, tick, view};
}

async function requestFixtureCut(owner:PoolClient,document:string,key:string){
  await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
    VALUES('drawing.revision.reconcile',$1,jsonb_build_object('drawingDocumentId',$1::uuid,
      'requestedBy',$2::uuid,'reason','OFFLINE_MARKUP_BASE','idempotencyKey',$3::text))`,[document,SOURCE_IMPORT_ACTOR,key]);
}

async function recoveryKey(owner:PoolClient,contributionId:string){
  const {rows:[failure]}=await owner.query("SELECT event_id FROM rockdev.source_topo_reset_failure($1)",[contributionId]);
  return "drawing-revision:source-reset-live:"+contributionId+":"+failure.event_id;
}

/** The application fixture uses savepoints for initial provisioning. Commit it
 * into a private clone so the later worker polls use real, separate xacts. */
async function committedResetFixture(file:string,run:(owner:PoolClient,api:pg.Client,seed:DatabasePool)=>Promise<void>,
  template:"rockdev"|"rockdev_reset_legacy_424"="rockdev"){
  const url=await discoveryTestDatabaseUrl(file),database="rockdev_reset_"+randomUUID().replaceAll("-","");
  const adminUrl=new URL(url);adminUrl.pathname="/postgres";
  const cloneUrl=new URL(url);cloneUrl.pathname="/"+database;
  const admin=new pg.Client({connectionString:adminUrl.toString()});
  await admin.connect();
  try{
    await admin.query(`CREATE DATABASE ${database} TEMPLATE ${template}`);
    const pool=new pg.Pool({connectionString:cloneUrl.toString(),max:1});
    const api=new pg.Client({connectionString:cloneUrl.toString()});
    try{
      await api.connect();
      await api.query("SET ROLE rockdev_api");
      const owner=await pool.connect();
      try{
        let sequence=0;
        const savepoints:string[]=[];
        const scoped={query:async(sql:string,params?:unknown[])=>{
          if(sql==="BEGIN"){
            const name=`reset_seed_${++sequence}`;savepoints.push(name);
            return owner.query(`SAVEPOINT ${name}`);
          }
          if(sql==="COMMIT")return owner.query(`RELEASE SAVEPOINT ${savepoints.pop()!}`);
          if(sql==="ROLLBACK")return owner.query(`ROLLBACK TO SAVEPOINT ${savepoints.pop()!}`);
          return owner.query(sql,params);
        },release:()=>undefined};
        const seed={query:(sql:string,params?:unknown[])=>sql==="SELECT rockdev.advance_source_topo_reset_replays()"
          ?owner.query("SELECT NULL"):owner.query(sql,params),connect:async()=>scoped} as unknown as DatabasePool;
        await run(owner,api,seed);
      }finally{owner.release();}
    }finally{
      await api.end();
      await pool.end();
      await admin.query(`DROP DATABASE ${database}`);
    }
  }finally{await admin.end();}
}

async function committedTransaction<T>(owner:PoolClient,work:()=>Promise<T>){
  await owner.query("BEGIN");
  try{const result=await work();await owner.query("COMMIT");return result;}
  catch(error){await owner.query("ROLLBACK");throw error;}
}

describe.skipIf(!file)("source topo session-reset recovery",()=>{
  it("does not lock five waiting rows or block a sixth ready source across ordinary transactions",async()=>{
    await committedResetFixture(file!,async(owner,api,seed)=>{
      await owner.query("BEGIN");
      const waiting=await rejectedSource(owner,seed,"waiting",5);
      const ready=await rejectedSource(owner,seed,"ready",1);
      await requestFixtureCut(owner,ready.document,await recoveryKey(owner,ready.originals[0].contribution_id));
      expect(await ready.captureCut()).toMatchObject({status:"SUCCEEDED"});
      const waitingKey="drawing-revision:source-reset:"+waiting.originals[0].contribution_id;
      await requestFixtureCut(owner,waiting.document,waitingKey);
      await owner.query("COMMIT");
      const priority=(await owner.query(`SELECT execution.aggregate_id FROM rockdev.adapter_command_executions execution
        JOIN rockdev.drawpile_command_controls control USING(idempotency_key)
        WHERE execution.last_error='agent_rejected_session_reset_conflict' ORDER BY control.terminal_at,execution.aggregate_id`)).rows
        .map(row=>row.aggregate_id);
      expect(priority.slice(0,5).sort()).toEqual(waiting.originals.map(row=>row.contribution_id).sort());
      expect(priority[5]).toBe(ready.originals[0].contribution_id);

      const plan=async()=> (await api.query("EXPLAIN (ANALYZE,WAL,FORMAT JSON) SELECT rockdev.advance_source_topo_reset_replays()"))
        .rows[0]["QUERY PLAN"][0].Plan;
      const revisions=async()=> (await owner.query(`SELECT aggregate_id,payload,attempts,settled_at,delivered_at
        FROM rockdev.outbox WHERE topic='drawing.revision.reconcile' ORDER BY id`)).rows;
      const sourceReplays=async()=> (await owner.query(`SELECT source_reset_replay_of,base_reset_start_id,base_history_position
        FROM rockdev.topo_line_contributions WHERE source_reset_replay_of IS NOT NULL ORDER BY source_reset_replay_of`)).rows;
      const locks=async()=> (await owner.query(`SELECT line.id,line.xmax::text line_lock,document.xmax::text document_lock,
        input.xmax::text input_lock,job.xmax::text job_lock
        FROM rockdev.source_topo_import_lines input JOIN rockdev.source_topo_imports job ON job.id=input.import_id
        JOIN rockdev.topo_lines line ON line.id=input.line_id
        JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
        WHERE job.id=$1 ORDER BY line.id`,[waiting.importId])).rows;
      async function expectIdle(){
        const before=await locks();
        const idle=await plan();
        // A read may set PostgreSQL hint bits and log a full-page image.
        // The row lock metadata and WAL counters must show no locking poll.
        expect(idle["WAL Records"]-idle["WAL FPI"]).toBe(0);
        expect(await locks()).toEqual(before);
      }
      const pending=await revisions();

      await owner.query("UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()-interval '2 minutes'");
      expect.soft((await plan())["WAL Records"]).toBe(0);
      expect(await sourceReplays()).toEqual([]);
      expect(await revisions()).toEqual(pending);
      await owner.query("UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()");

      expect((await plan())["WAL Records"]).toBeGreaterThan(0);
      expect(await sourceReplays()).toMatchObject([{source_reset_replay_of:ready.originals[0].contribution_id,base_reset_start_id:"8"}]);
      expect(await revisions()).toEqual(pending);
      for(let repeat=0;repeat<2;repeat++)await expectIdle();
      expect(await revisions()).toEqual(pending);

      await owner.query("BEGIN");
      expect(await waiting.captureCut()).toMatchObject({status:"SUCCEEDED"});
      await owner.query("COMMIT");
      // The completed request was from 423. It unblocks the new work but its
      // checkpoint cannot become a recovery receipt for anyone.
      expect((await plan())["WAL Records"]).toBeGreaterThan(0);
      expect(await sourceReplays()).toHaveLength(1);
      for(const _ of waiting.originals){
        await expectIdle();
        await owner.query("BEGIN");
        expect(await waiting.captureCut()).toMatchObject({status:"SUCCEEDED"});
        await owner.query("COMMIT");
        expect((await plan())["WAL Records"]).toBeGreaterThan(0);
      }
      expect((await sourceReplays()).map(row=>row.source_reset_replay_of)).toEqual(
        [...waiting.originals,...ready.originals].map(row=>row.contribution_id).sort());
      await expectIdle();
    });
  },30000);

  it.each(["new reset","stored reset","occupied cut","editor lease","changed background","occupied after cut"])(
    "handles a rejected native reset on a source-owned route (%s)",async(scenario)=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const {agent,beforeRecovery,captureCut,document,editing,importId,lines,native,originals,pixel,
        rejected,run,session,step,tick,view}=await rejectedSource(owner,pool,scenario,1);
      const prior=(await owner.query("SELECT * FROM rockdev.adapter_command_executions WHERE command_topic='drawpile.topo_contribution.replay' ORDER BY idempotency_key")).rows;
      const state=async()=> (await owner.query("SELECT state,failure_code FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0];
      if(scenario==="editor lease"){
        // A user admitted after the original failure may have edited and
        // erased a line. Its retained lease rules out an automatic recovery.
        for(const line of lines){
          const launch=await editing.launchEditor({userId:SOURCE_IMPORT_ACTOR,displayName:"Editor"},line.id,{mutationId:randomUUID()});
          await owner.query("UPDATE rockdev.topo_editor_leases SET released_at=clock_timestamp(),release_reason='DONE' WHERE launch_id=$1",
            [launch.launchId]);
        }
      }
      if(scenario==="new reset"){
        await requestFixtureCut(owner,document,"drawing-revision:source-reset:"+originals[0].contribution_id);
        expect(await captureCut()).toMatchObject({status:"SUCCEEDED"});
      }
      await tick();await tick();
      expect(await state()).toEqual({state:"FAILED",failure_code:"agent_rejected_session_reset_conflict"});
      expect(await run()).toEqual({status:"IDLE"});
      if(scenario!=="editor lease")expect(await captureCut()).toMatchObject({status:"SUCCEEDED"});
      await tick();await tick();
      if(["occupied cut","editor lease","changed background"].includes(scenario)){
        expect(await run()).toEqual({status:"IDLE"});
        expect(await state()).toEqual({state:"FAILED",failure_code:"agent_rejected_session_reset_conflict"});
        expect((await owner.query("SELECT count(*)::int n FROM rockdev.topo_line_contributions")).rows[0].n).toBe(originals.length);
        expect((await owner.query("SELECT count(*)::int n FROM rockdev.audit_events WHERE action='source_topo_import.reset_replay_held'")).rows[0].n)
          .toBe(originals.length);
      }else{
        expect(await state()).toEqual({state:"PENDING",failure_code:null});
        if(scenario==="new reset"){
          // A second tick can have read the rejected row before the recovery
          // transaction swapped the source line's contribution pointer.
          const stale=vi.spyOn(view,"lines").mockResolvedValueOnce(beforeRecovery);
          try{await tick();}finally{stale.mockRestore();}
          expect(await state()).toEqual({state:"PENDING",failure_code:null});
        }
        const reads=(await owner.query("SELECT contribution_id,bytes FROM rockdev.recording_provider_objects")).rows;
        expect(reads).toHaveLength(originals.length);
        for(const recording of reads)
          expect(originals.some(original=>original.contribution_id!==recording.contribution_id&&original.bytes.equals(recording.bytes))).toBe(true);
        await owner.query("SET LOCAL ROLE rockdev_drawpile_worker");
        const oldClaim=await owner.query("SELECT * FROM rockdev.claim_next_drawpile_contribution_command('legacy-worker',30,3,1,10)");
        await owner.query("RESET ROLE");
        expect(oldClaim.rows).toEqual([]);
        await expect(editing.launchEditor({userId:SOURCE_IMPORT_ACTOR,displayName:"Editor"},lines[0].id,{mutationId:randomUUID()}))
          .rejects.toMatchObject({code:"drawing_unavailable"});
        for(const _ of originals){
          if(scenario==="occupied after cut")await rejected("agent_rejected_contribution_identity_conflict");
          else expect(await step()).toMatchObject({commandTopic:"drawpile.topo_contribution.replay"});
        }
        expect(await run()).toEqual({status:"IDLE"});
        const replays=agent.replayTopoContribution.mock.calls.slice(originals.length).map(([call])=>call);
        for(const replay of replays){
          const original=agent.replayTopoContribution.mock.calls.slice(0,originals.length).map(([call])=>call)
            .find(call=>call.lineId===replay.lineId);
          expect(replay).toMatchObject({replayPolicy:"SOURCE_IMPORT_EMPTY_ROUTE_LAYER_V1",baseResetStartId:8,
            drawpileSessionUlid:session,backgroundPixelSha256:pixel,recordingSha256:original.recordingSha256,
            targetRouteLayerId:original.targetRouteLayerId});
          expect(replay.baseHistoryPosition).toBeGreaterThan(original.baseHistoryPosition);
          expect(replay.idempotencyKey).not.toBe(original.idempotencyKey);
        }
        await tick();
        await captureCut();
        await tick();
        expect((await owner.query("SELECT count(*)::int n FROM rockdev.topo_line_contributions")).rows[0].n).toBe(originals.length*2);
        expect((await state()).state).toBe(scenario==="occupied after cut"?"FAILED":"APPLIED");
      }
      expect((await owner.query("SELECT * FROM rockdev.offline_markup_recordings_v9 ORDER BY operation_id")).rows).toEqual(originals);
      expect((await owner.query("SELECT * FROM rockdev.adapter_command_executions WHERE idempotency_key=ANY($1::text[]) ORDER BY idempotency_key",
        [prior.map(command=>command.idempotency_key)])).rows).toEqual(prior);
    });
  });

  it.each(["second replay applies", "third reset exhausts", "occupied live cut", "reused generation"])(
    "processes a persisted rejected replay with a newer checkpoint (%s)",async(scenario)=>{
    await committedResetFixture(file!,async(owner,api,seed)=>{
      await owner.query("BEGIN");
      const {agent,captureCut,document,importId,native,originals,rejected,run,step,tick}
        =await rejectedSource(owner,seed,scenario,1);
      const transaction=<T>(work:()=>Promise<T>)=>committedTransaction(owner,work);
      const original=originals[0].contribution_id;
      await requestFixtureCut(owner,document,await recoveryKey(owner,original));
      expect(await captureCut()).toMatchObject({status:"SUCCEEDED"});
      await owner.query("COMMIT");
      const advance=()=>api.query("SELECT rockdev.advance_source_topo_reset_replays()");
      await advance();
      const chain=async()=> (await owner.query(`SELECT id,source_reset_replay_of,source_reset_predecessor_id,
        base_reset_start_id,state FROM rockdev.topo_line_contributions ORDER BY base_history_position,id`)).rows;
      const [root,first]=await chain();
      expect(root).toMatchObject({id:original,state:"REJECTED"});
      expect(first).toMatchObject({source_reset_replay_of:original,source_reset_predecessor_id:null,
        base_reset_start_id:"8",state:"LAYER_PENDING"});

      // The first verified cut remains in PostgreSQL at generation 8 while the
      // command fails before ink at generation 9.
      native.reset=9;
      await transaction(()=>rejected("agent_rejected_session_reset_conflict"));
      const commandBefore=(await owner.query("SELECT * FROM rockdev.adapter_command_executions WHERE aggregate_id=$1",[first.id])).rows[0];
      await requestFixtureCut(owner,document,"fixture-unrelated-cut-after-child-rejected");
      expect(await transaction(captureCut)).toMatchObject({status:"SUCCEEDED"});
      await advance();
      const recoveryRequest=async()=> (await owner.query(`SELECT id,created_at,delivered_at FROM rockdev.outbox
        WHERE payload->>'idempotencyKey'=$1`,[await recoveryKey(owner,first.id)])).rows;
      expect(await recoveryRequest()).toHaveLength(1);
      expect(await chain()).toHaveLength(2);
      expect(await transaction(run)).toEqual({status:"IDLE"});
      await advance();
      expect(await recoveryRequest()).toHaveLength(1);

      if(scenario==="occupied live cut")native.occupied=true;
      if(scenario==="reused generation")native.reset=7;
      expect(await transaction(captureCut)).toMatchObject({status:"SUCCEEDED"});
      await advance();
      const holds=async()=> (await owner.query(`SELECT target_id,detail->>'reason' reason FROM rockdev.audit_events
        WHERE action='source_topo_import.reset_replay_held' ORDER BY id`)).rows;
      if(scenario==="occupied live cut"||scenario==="reused generation"){
        const reason=scenario==="occupied live cut"?"live_cut_target_layer_nonempty":"live_cut_generation_already_used";
        expect(await holds()).toEqual([{target_id:first.id,reason}]);
        expect(await chain()).toHaveLength(2);
        expect(await transaction(run)).toEqual({status:"IDLE"});
      }else{
        const second=(await chain())[2];
        expect(second).toMatchObject({source_reset_replay_of:original,source_reset_predecessor_id:first.id,
          base_reset_start_id:"9",state:"LAYER_PENDING"});
        const read=(await owner.query("SELECT bytes FROM rockdev.recording_provider_objects WHERE contribution_id=$1",[second.id])).rows;
        expect(read.map(row=>row.bytes)).toEqual([originals[0].bytes]);
        if(scenario==="third reset exhausts"){
          native.reset=10;
          await transaction(()=>rejected("agent_rejected_session_reset_conflict"));
          await advance();
          expect(await holds()).toEqual([{target_id:second.id,reason:"reset_replay_limit_reached"}]);
          expect((await owner.query("SELECT id FROM rockdev.outbox WHERE payload->>'idempotencyKey'=$1",
            [await recoveryKey(owner,second.id)])).rows)
            .toEqual([]);
        }else{
          expect(await transaction(step)).toMatchObject({commandTopic:"drawpile.topo_contribution.replay"});
          expect((await chain()).filter(row=>row.state==="APPLIED")).toEqual([{...second,state:"APPLIED"}]);
          await transaction(tick);
          expect(await transaction(captureCut)).toMatchObject({status:"SUCCEEDED"});
          await transaction(tick);
          expect((await owner.query("SELECT state FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows)
            .toEqual([{state:"APPLIED"}]);
        }
        expect(await chain()).toHaveLength(3);
        expect(agent.replayTopoContribution).toHaveBeenCalledTimes(3);
      }
      await advance();
      expect(await transaction(run)).toEqual({status:"IDLE"});
      expect((await owner.query("SELECT * FROM rockdev.offline_markup_recordings_v9")).rows).toEqual(originals);
      expect((await owner.query("SELECT * FROM rockdev.adapter_command_executions WHERE aggregate_id=$1",[first.id])).rows)
        .toEqual([commandBefore]);
    });
  },30000);

  it("does not recover a reset label contradicted by the authenticated terminal event",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const {importId,originals,run,tick}=await rejectedSource(owner,pool,"misleading failure status",1);
      await owner.query(`UPDATE rockdev.source_topo_imports SET state='FAILED',completed_at=clock_timestamp(),
        failure_code='agent_rejected_session_reset_conflict' WHERE id=$1`,[importId]);
      await tick();
      expect(await run()).toEqual({status:"IDLE"});
      expect((await owner.query("SELECT * FROM rockdev.source_topo_reset_failure($1)",[originals[0].contribution_id])).rows)
        .toEqual([]);
      expect((await owner.query(`SELECT id FROM rockdev.outbox
        WHERE payload->>'idempotencyKey' LIKE 'drawing-revision:source-reset-live:%'`)).rows).toEqual([]);
    });
  });

  it.skipIf(process.env.ROCKDEV_SOURCE_RESET_423_UPGRADE!=="1")(
    "upgrades a terminal 423 child in place after the native generation changes",async()=>{
    await committedResetFixture(file!,async(owner,api,seed)=>{
      const advance=()=>api.query("SELECT rockdev.advance_source_topo_reset_replays()");
      const {native,agent,document,originals,captureCut,rejected,run,step}=await committedTransaction(owner,async()=>{
        const fixture=await rejectedSource(owner,seed,"deployed 423",1);
        await requestFixtureCut(owner,fixture.document,"retained-before-native-restart");
        expect(await fixture.captureCut()).toMatchObject({status:"SUCCEEDED"});
        return fixture;
      });
      await advance();
      const original=originals[0].contribution_id;
      const before=(await owner.query(`SELECT id,source_reset_revision_id,base_reset_start_id
        FROM rockdev.topo_line_contributions WHERE source_reset_replay_of=$1`,[original])).rows[0];
      expect(before).toMatchObject({base_reset_start_id:"8"});
      native.reset=9;
      await committedTransaction(owner,()=>rejected("agent_rejected_session_reset_conflict"));
      await advance();
      const legacy=await owner.query("SELECT * FROM rockdev.topo_line_contributions ORDER BY id");
      expect(legacy.rows.map(row=>row.state)).toEqual(["REJECTED","REJECTED"]);
      expect(await committedTransaction(owner,run)).toEqual({status:"IDLE"});

      const migration=new URL("../../../db/migrations/424_source_topo_live_reset_recovery.sql",import.meta.url);
      await committedTransaction(owner,async()=>owner.query(await readFile(migration,"utf8")));
      const race=()=>Promise.all([advance(),committedTransaction(owner,async()=>{
        await owner.query("SET LOCAL ROLE rockdev_api");
        return owner.query("SELECT rockdev.advance_source_topo_reset_replays()");
      })]);
      await race();
      expect(await committedTransaction(owner,run)).toEqual({status:"IDLE"});
      const key=await recoveryKey(owner,before.id);
      const request=(await owner.query(`SELECT outbox.id,outbox.created_at>rejection.rejected_at fresh
        FROM rockdev.outbox outbox CROSS JOIN rockdev.source_topo_reset_failure($1) rejection
        WHERE outbox.payload->>'idempotencyKey'=$2`,[before.id,key])).rows[0];
      expect(request.fresh).toBe(true);
      expect(await committedTransaction(owner,captureCut)).toMatchObject({outboxId:String(request.id),status:"SUCCEEDED"});
      await race();
      expect(await committedTransaction(owner,step)).toMatchObject({commandTopic:"drawpile.topo_contribution.replay"});
      await advance();
      expect(await committedTransaction(owner,run)).toEqual({status:"IDLE"});
      const current=(await owner.query("SELECT * FROM rockdev.topo_line_contributions ORDER BY id")).rows;
      expect(current.filter(row=>row.state==="REJECTED")).toEqual(
        legacy.rows.map(row=>({...row,source_reset_predecessor_id:null})));
      const applied=current.filter(row=>row.state==="APPLIED");
      expect(applied).toMatchObject([{source_reset_replay_of:original,source_reset_predecessor_id:before.id,
        base_reset_start_id:"9",recording_sha256:legacy.rows[0].recording_sha256}]);
      expect(applied[0].source_reset_revision_id).not.toBe(before.source_reset_revision_id);
      expect(agent.replayTopoContribution).toHaveBeenCalledTimes(3);
    },"rockdev_reset_legacy_424");
  },30000);
});
