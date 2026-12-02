import {numberedPresentation} from './numbered-presentation-fixture.js';
import {createHash,randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {DrawingRevisionResultSchema} from "@topomare/rockdev-contracts";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {RockdevPhotoService,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevTopoWorkflowService} from "../src/rockdev/topo-workflow-service.js";
import {DrawpileCommandAgentUnavailableError} from "../src/rockdev/drawpile-command-agent.js";
import {DrawpileOutboxWorker} from "../src/rockdev/drawpile-outbox-worker.js";
import {DrawingRevisionWorker} from "../src/rockdev/drawing-revision-worker.js";
import {SOURCE_IMPORT_ACTOR,SourceTopoFeed,SourceTopoImporter,sourceImportAccess} from "../src/rockdev/source-topo-importer.js";
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingNative} from '../src/rockdev/climbing-native.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("source topo import",()=>{
  it.each(['boulder_unavailable','media_gateway_unavailable','upload_expired','transport_recovery','transport_exhausted'])('recovers %s with the same canonical source import and waits for a fresh replica',async(scenario)=>{
    const transport=scenario.startsWith('transport_'),failureCode=transport?'media_gateway_unavailable':scenario;
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const sourceId=randomUUID(),boulder=randomUUID(),problem=randomUUID(),person=randomUUID();
      const image=Buffer.from('owner source photo'),sha=createHash('sha256').update(image).digest('hex');
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'owner-source-topo-fixture',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),person]);
      const migrated=failureCode==='boulder_unavailable';
      if(migrated)await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,'Migrated source place','DIRECT',$2,2,
        ST_SetSRID(ST_Point(-8,41),4326),'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER')`,[boulder,person]);
      if(migrated)await owner.query(`INSERT INTO rockdev.undrawn_problems(id,boulder_id,name,description,grade,created_by)
        VALUES($1,$2,'Retained source problem','',NULL,$3)`,[problem,boulder,person]);
      await owner.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
      const record=(id:string,kind:ClimbingRecord['kind'],parentId:string|null)=>ClimbingRecordSchema.parse({id,kind,parentId,
        revision:1,name:'Owner '+kind,description:'',visibility:'PUBLIC',stage:'DEVELOPMENT_STARTED',generated:false,
        spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
        sources:kind==='PROBLEM'?[{sourceId,subjectId:'source-route'}]:[],characteristics:[],media:[],establishment:[],grade:null,
        sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
      for(const r of [record(boulder,'BOULDER',randomUUID()),record(problem,'PROBLEM',boulder)])
        await owner.query('INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,1,true,$2,$3)',[r.id,[r.id],JSON.stringify(r)]);
      await owner.query(`INSERT INTO rockdev.source_topo_inbox(sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes)
        VALUES(1,$1,$2,$3,747,528,7,'Owner guidebook p7',$4,$5)`,[sourceId,randomUUID(),sha,JSON.stringify([
          {sourceSubjectId:'source-route',label:'19',points:[{x:.2,y:.9},{x:.3,y:.1}]},
          {sourceSubjectId:'not-delivered',label:'20',points:[{x:.4,y:.9},{x:.5,y:.1}]}
        ]),image]);
      await owner.query('SET LOCAL ROLE rockdev_api');
      const feed=new SourceTopoFeed(pool,'https://fixture.invalid','fixture');
      await feed.admit();await feed.admit();
      expect((await pool.query('SELECT source_problem_id FROM rockdev.source_topo_import_lines')).rows).toEqual([{source_problem_id:problem}]);
      expect((await pool.query('SELECT 1 FROM rockdev.undrawn_problems WHERE id=$1',[problem])).rowCount).toBe(migrated?1:0);
      const gateway:RockdevMediaGateway={authorizeUpload:async()=>({uploadUrl:'https://media.example/upload',uploadMethod:'PUT',requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:'sha256/'+sha.slice(0,2)+'/'+sha,sha256:sha,byteSize:image.length,mimeType:'image/jpeg',
          width:747,height:528,canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:'https://media.example/read',expiresAt:new Date(Date.now()+60000).toISOString()})};
      const photos=new RockdevPhotoService(pool,sourceImportAccess({check:async()=>({allowed:false})}) as never,gateway,undefined,
        new ClimbingNative(pool,{} as ClimbingClient,undefined,SOURCE_IMPORT_ACTOR));
      if(failureCode==='upload_expired'){
        const item=(await pool.query('SELECT * FROM rockdev.source_topo_imports')).rows[0];
        const intent=await photos.createUploadIntent(SOURCE_IMPORT_ACTOR,boulder,{mutationId:item.upload_mutation_id,fileName:`source-topo-${item.id}.jpg`,byteSize:image.length,
          mimeType:'image/jpeg',sha256:sha,width:747,height:528,capturedAt:item.created_at.toISOString()});
        await owner.query('RESET ROLE');
        await owner.query("UPDATE rockdev.photo_upload_intents SET state='EXPIRED' WHERE id=$1",[intent.uploadId]);
        await owner.query('SET LOCAL ROLE rockdev_api');
      }
      const importer=new SourceTopoImporter(pool,photos,new RockdevTopoWorkflowService(pool,photos,gateway),
        {controlOrigin:'https://media.example',rockdevOrigin:'https://rockdev.example'});
      const upload=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(null,{status:204}));
      try{
        await owner.query('RESET ROLE');
        await owner.query("UPDATE rockdev.source_topo_imports SET state='FAILED',failure_code='upload_terminal',completed_at=clock_timestamp()-interval '2 minutes'");
        await owner.query('SET LOCAL ROLE rockdev_api');await importer.tick();
        expect(upload).not.toHaveBeenCalled();
        await owner.query('RESET ROLE');
        await owner.query('UPDATE rockdev.source_topo_imports SET failure_code=$1',[failureCode]);
        await owner.query('UPDATE rockdev.climbing_cache SET available=false WHERE id=$1',[boulder]);
        await owner.query('SET LOCAL ROLE rockdev_api');await importer.tick();
        expect(upload).not.toHaveBeenCalled();
        await owner.query('RESET ROLE');
        await owner.query('UPDATE rockdev.climbing_cache SET available=true WHERE id=$1',[boulder]);
        await owner.query("UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()-interval '2 minutes'");
        await owner.query('SET LOCAL ROLE rockdev_api');await importer.tick();
        expect(upload).not.toHaveBeenCalled();
        await owner.query('RESET ROLE');
        await owner.query('UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()');
        await owner.query('SET LOCAL ROLE rockdev_api');await importer.tick();await importer.tick();await importer.tick();
        if(failureCode==='upload_expired'){
          expect((await pool.query("SELECT 1 FROM rockdev.audit_events WHERE action='source_topo_import.upload_renew'")).rowCount).toBe(1);
          expect((await pool.query("SELECT 1 FROM rockdev.photo_upload_intents WHERE state='EXPIRED'")).rowCount).toBe(1);
        }
        expect(upload).toHaveBeenCalledTimes(1);
        expect((await pool.query("SELECT detail->>'previousFailureCode' failure FROM rockdev.audit_events WHERE action='source_topo_import.retry'")).rows)
          .toEqual([{failure:failureCode}]);
        expect((await pool.query('SELECT state,failure_code FROM rockdev.source_topo_imports')).rows).toEqual([{state:'PENDING',failure_code:null}]);
      }finally{upload.mockRestore();}
      expect((await pool.query(`SELECT line.canonical_problem_id,line.created_by,import.boulder_id
        FROM rockdev.source_topo_import_lines item JOIN rockdev.topo_lines line ON line.id=item.line_id
        JOIN rockdev.source_topo_imports import ON import.id=item.import_id`)).rows)
        .toEqual([{canonical_problem_id:problem,created_by:SOURCE_IMPORT_ACTOR,boulder_id:boulder}]);
      const sessions=["01j5a7b8c9d0e1f2g3h4jkmnpq","01j5a7b8c9d0e1f2g3h4jkmnpr"],layers=[257,513];let layer=0,provisions=0;
      const agent={
        provisionDocument:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
          payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,sessionAlias:r.bootstrapContract.sessionAlias,
          drawpileSessionUlid:sessions[provisions++],photoLayerId:1,bootstrapContractSha256:r.bootstrapContractSha256,
          backgroundBlobSha256:r.bootstrapContract.backgroundBlobSha256,backgroundPixelSha256:r.bootstrapContract.backgroundPixelSha256,
          adminDescriptionSha256:r.bootstrapContract.adminDescriptionSha256,resetThreshold:0,verification:{serverRelease:"2.3.0",protocolVersion:"25.1",
            sessionHosted:true,photoLayerName:"PHOTO",photoLayerBottom:true,photoLayerLocked:true,photoLayerWritePolicy:"OPERATOR_ONLY",
            routeLayerPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",automaticHistoryReset:false}}),
        createRouteLayer:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
          payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,
          lineId:r.lineId,semanticLayerId:r.semanticLayerId,stableCode:r.stableCode,layerName:r.layerName,drawpileLayerId:layers[layer++],
          verification:{serverRelease:"2.3.0",protocolVersion:"25.1",layerIdUnique:true,photoLayerUnchanged:true,
            brushPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",structuralWritesOperatorOnly:true,automaticHistoryReset:false}}),
        replayTopoContribution:vi.fn(async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,
          idempotencyKey:r.idempotencyKey,payloadSha256:r.payloadSha256,contributionId:r.contributionId,
          drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,lineId:r.lineId,
          actorUserId:r.actorUserId,recordingSha256:r.recordingSha256,layerName:r.layerName,drawpileLayerId:r.targetRouteLayerId,
          replayedMessageCount:72,verification:{serverRelease:"2.3.0",protocolVersion:"25.1",recordingDigestVerified:true,
            baseSessionAndResetMatched:true,laterLiveHistoryAccepted:true,brushMessagesOnly:true,contributionLayerImmutable:true,
            durableSynchronized:true}})),
      };
      // Native success can precede an unavailable owner during SQL completion.
      // Model the agent's durable idempotency ledger: retry returns the same
      // session/layer receipt and never executes the native command twice.
      const afterNative=failureCode==='upload_expired',nativeResults=new Map<string,unknown>();
      let hideAfterNative=false;
      const retainedAgent=Object.fromEntries((['provisionDocument','createRouteLayer','replayTopoContribution'] as const).map(method=>{
        const execute=agent[method];
        return [method,async(r:any)=>{
          if(!nativeResults.has(r.idempotencyKey))nativeResults.set(r.idempotencyKey,await execute(r));
          if(hideAfterNative){await owner.query('RESET ROLE');
            await owner.query('UPDATE rockdev.climbing_cache SET available=false WHERE id=$1',[boulder]);
            await owner.query('SET LOCAL ROLE rockdev_drawpile_worker');}
          return nativeResults.get(r.idempotencyKey) as any;
        }];
      }));
      const reads={authorizeRead:async(r:any)=>({...r,url:"https://media.example/read",expiresAt:new Date(Date.now()+120000).toISOString()})};
      const worker=new DrawpileOutboxWorker(pool as never,retainedAgent as never,reads,reads,{workerInstanceId:"source-topo-test",
        recoveryAfterSeconds:30,maxAttempts:3,retryBaseSeconds:1,retryMaxSeconds:10,minimumReadAuthorizationLifetimeMs:5000});
      const step=async()=>{const result=await worker.runOnce();if(result.status!=="SUCCEEDED")throw new Error(JSON.stringify(result));return result;};
      await owner.query('RESET ROLE');
      await owner.query("UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()-interval '2 minutes'");
      await owner.query('SAVEPOINT stale_owner_dependency');
      await expect(owner.query('SELECT rockdev.lock_current_media_boulder($1)',[boulder]))
        .rejects.toMatchObject({code:'55000',message:'Climbing replica is not ready for native work'});
      await owner.query('ROLLBACK TO SAVEPOINT stale_owner_dependency');
      await owner.query('UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()');
      if(migrated)await owner.query('UPDATE rockdev.climbing_cache SET available=false WHERE id=$1',[boulder]);
      await owner.query('SET LOCAL ROLE rockdev_drawpile_worker');
      const obsolete=new DrawpileOutboxWorker({query:(sql:string,args?:unknown[])=>pool.query(sql.replaceAll('JOIN rockdev.media_boulders AS boulder','JOIN rockdev.boulders AS boulder'),args)} as never,
        retainedAgent as never,reads,reads,{workerInstanceId:'source-topo-test',recoveryAfterSeconds:30,maxAttempts:3,retryBaseSeconds:1,retryMaxSeconds:10,minimumReadAuthorizationLifetimeMs:5000});
      hideAfterNative=afterNative;
      const unavailable=new DrawpileOutboxWorker(pool as never,{...retainedAgent,
        provisionDocument:async()=>{throw new DrawpileCommandAgentUnavailableError();}} as never,reads,reads,
        {workerInstanceId:'source-topo-outage',recoveryAfterSeconds:30,maxAttempts:1,retryBaseSeconds:1,retryMaxSeconds:10,minimumReadAuthorizationLifetimeMs:5000});
      const failed=await (transport?unavailable:afterNative?worker:obsolete).runOnce();
      expect(failed).toMatchObject({status:'FAILED',failureCode:transport?'agent_unavailable':'drawing_unavailable'});
      hideAfterNative=false;
      if(failed.status!=='FAILED')throw Error('Expected failed command');
      const operation=randomUUID();
      await owner.query('RESET ROLE');
      if(migrated||afterNative)await owner.query('UPDATE rockdev.climbing_cache SET available=true WHERE id=$1',[boulder]);
      await owner.query('SAVEPOINT cannot_reopen');
      await expect(owner.query("UPDATE rockdev.drawpile_command_controls SET terminal=false,terminal_at=NULL WHERE idempotency_key=$1",[failed.idempotencyKey])).rejects.toThrow(/immutable/);
      await owner.query('ROLLBACK TO SAVEPOINT cannot_reopen');
      if(transport){
        const grantArgs=[operation,failed.idempotencyKey,'f'.repeat(64),'Verified Drawpile transport restored after file descriptor exhaustion'];
        await owner.query('SET LOCAL ROLE rockdev_api');await owner.query('SAVEPOINT no_api_grant');
        await expect(pool.query('SELECT rockdev.grant_native_provision_retry($1,$2,$3,$4)',grantArgs)).rejects.toMatchObject({code:'42501'});
        await owner.query('ROLLBACK TO SAVEPOINT no_api_grant');await owner.query('RESET ROLE');
        await owner.query('SET LOCAL ROLE rockdev_operator');
        expect((await pool.query('SELECT rockdev.grant_native_provision_retry($1,$2,$3,$4) recovered',grantArgs)).rows[0].recovered).toBe(true);
        expect((await pool.query('SELECT rockdev.grant_native_provision_retry($1,$2,$3,$4) recovered',grantArgs)).rows[0].recovered).toBe(false);
        expect((await pool.query("SELECT maximum_attempt,previous_execution->>'attempts' attempts,previous_control->>'max_attempts' frozen FROM rockdev.native_provision_retry_grants")).rows)
          .toEqual([{maximum_attempt:2,attempts:'1',frozen:'1'}]);
        await owner.query('RESET ROLE');
        await owner.query('SAVEPOINT immutable_grant');
        await expect(owner.query('UPDATE rockdev.native_provision_retry_grants SET maximum_attempt=3')).rejects.toThrow(/immutable/);
        await owner.query('ROLLBACK TO SAVEPOINT immutable_grant');
        await owner.query('SAVEPOINT frozen_policy');
        await expect(owner.query('UPDATE rockdev.drawpile_command_controls SET max_attempts=2')).rejects.toThrow(/immutable/);
        await owner.query('ROLLBACK TO SAVEPOINT frozen_policy');
        if(scenario==='transport_exhausted'){
          await owner.query('SET LOCAL ROLE rockdev_drawpile_worker');await owner.query('SELECT pg_sleep(1.1)');
          expect(await unavailable.runOnce()).toMatchObject({status:'FAILED',failureCode:'agent_unavailable',attempt:2});
          await owner.query('RESET ROLE');
          expect((await owner.query('SELECT max_attempts,current_attempt,terminal FROM rockdev.drawpile_command_controls')).rows)
            .toEqual([{max_attempts:1,current_attempt:2,terminal:true}]);
          await owner.query('SET LOCAL ROLE rockdev_drawpile_worker');
          await owner.query('SAVEPOINT automatic_retry_forbidden');
          expect((await pool.query("SELECT * FROM rockdev.claim_next_drawpile_command('source-topo-outage',30,20,1,10)")).rows)
            .not.toEqual(expect.arrayContaining([expect.objectContaining({idempotency_key:failed.idempotencyKey})]));
          await owner.query('ROLLBACK TO SAVEPOINT automatic_retry_forbidden');
          await owner.query('RESET ROLE');
          await owner.query('SET LOCAL ROLE rockdev_operator');await owner.query('SAVEPOINT no_second_grant');
          await expect(pool.query('SELECT rockdev.grant_native_provision_retry($1,$2,$3,$4)',[randomUUID(),...grantArgs.slice(1)]))
            .rejects.toThrow(/not an exhausted transport failure/);
          await owner.query('ROLLBACK TO SAVEPOINT no_second_grant');
          const secondArgs=[randomUUID(),failed.idempotencyKey,'e'.repeat(64),'Verified saved-session capacity repair with preserved original failure history'];
          expect((await pool.query('SELECT rockdev.grant_native_provision_retry($1,$2,$3,$4) recovered',secondArgs)).rows[0].recovered).toBe(true);
          expect((await pool.query('SELECT maximum_attempt FROM rockdev.native_provision_retry_grants ORDER BY maximum_attempt')).rows)
            .toEqual([{maximum_attempt:2},{maximum_attempt:3}]);
          await owner.query('SAVEPOINT no_inflight_grant');
          await expect(pool.query('SELECT rockdev.grant_native_provision_retry($1,$2,$3,$4)',[randomUUID(),failed.idempotencyKey,'d'.repeat(64),secondArgs[3]]))
            .rejects.toThrow(/not an exhausted transport failure/);
          await owner.query('ROLLBACK TO SAVEPOINT no_inflight_grant');
        }
      }else{
        await owner.query('SET LOCAL ROLE rockdev_operator');
        expect((await pool.query('SELECT rockdev.recover_native_owner_command($1,$2) recovered',[operation,failed.idempotencyKey])).rows[0].recovered).toBe(true);
        expect((await pool.query('SELECT rockdev.recover_native_owner_command($1,$2) recovered',[operation,failed.idempotencyKey])).rows[0].recovered).toBe(false);
        expect((await pool.query("SELECT previous_control->>'terminal' terminal,previous_execution->>'last_error' failure FROM rockdev.native_owner_command_recoveries")).rows)
          .toEqual([{terminal:'true',failure:'drawing_unavailable'}]);
        if(afterNative)expect((await pool.query("SELECT previous_execution->'result_payload' result FROM rockdev.native_owner_command_recoveries")).rows[0].result)
          .toEqual(nativeResults.get(failed.idempotencyKey));
      }
      await owner.query('RESET ROLE');
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.drawpile_command_events WHERE kind=$1 AND terminal",[afterNative?'ORPHANED':'FAILED'])).rows[0].n).toBe(scenario==='transport_exhausted'?2:1);
      await owner.query('SET LOCAL ROLE rockdev_drawpile_worker');
      if(!transport)await owner.query('SELECT pg_sleep(1.1)');
      expect(await step()).toMatchObject({commandTopic:'drawpile.document.provision',...(transport?{attempt:scenario==='transport_exhausted'?3:2}:{})});
      if(transport){await owner.query('RESET ROLE');
        expect((await owner.query('SELECT max_attempts,current_attempt,terminal FROM rockdev.drawpile_command_controls')).rows)
          .toEqual([{max_attempts:1,current_attempt:scenario==='transport_exhausted'?3:2,terminal:true}]);
        await owner.query('SET LOCAL ROLE rockdev_drawpile_worker');}
      expect(await step()).toMatchObject({commandTopic:'drawpile.route_layer.create'});
      await owner.query('RESET ROLE');
      expect((await owner.query('SELECT state FROM rockdev.drawing_documents')).rows).toEqual([{state:'ACTIVE'}]);
      expect((await owner.query('SELECT 1 FROM rockdev.boulders WHERE id=$1',[boulder])).rowCount).toBe(migrated?1:0);
      if(migrated){
        expect((await owner.query('SELECT drawing_document_id FROM rockdev.undrawn_problems WHERE id=$1',[problem])).rows)
          .toEqual([{drawing_document_id:null}]);
        expect((await owner.query('SELECT problem_id FROM rockdev.current_problem_numbers WHERE problem_id=$1',[problem])).rows)
          .toEqual([{problem_id:problem}]);
      }
      let revisionNumber=0;
      const producer={reconcile:vi.fn(async(request:any)=>{
        const {numbering,...identity}=request;
        const pngSha=createHash("sha256").update(`fixture revision ${++revisionNumber}`).digest("hex");
        return DrawingRevisionResultSchema.parse({...identity,cutResetStartId:7,cutHistoryPosition:20+revisionNumber,
          recordingPrefixSha256:"d".repeat(64),renderedObjectKey:`sha256/${pngSha.slice(0,2)}/${pngSha}`,
          renderedPngSha256:pngSha,renderedPngByteSize:2048,verificationResult:{...numberedPresentation(request),exactPrefixVerified:true,
            ...(request.attributedContributions?{attributedContributions:request.attributedContributions}:{})},verifiedAt:new Date().toISOString()});
      })};
      const revisions=new DrawingRevisionWorker(pool,producer,0);

      await owner.query('SET LOCAL ROLE rockdev_api');
      await importer.tick();
      await owner.query('RESET ROLE');
      expect(await revisions.processNext()).toMatchObject({status:'SUCCEEDED'});
      await owner.query('SET LOCAL ROLE rockdev_api');await importer.tick();
      await owner.query('RESET ROLE');
      if(migrated)await owner.query('UPDATE rockdev.climbing_cache SET available=false WHERE id=$1',[boulder]);
      await owner.query('SET LOCAL ROLE rockdev_drawpile_worker');
      hideAfterNative=afterNative;
      const contributionFailure=await (afterNative?worker:obsolete).runOnce();
      hideAfterNative=false;
      expect(contributionFailure).toMatchObject({status:'FAILED',commandTopic:'drawpile.topo_contribution.replay',failureCode:'drawing_unavailable'});
      if(contributionFailure.status!=='FAILED')throw Error('Expected rejected contribution');
      await owner.query('RESET ROLE');
      if(migrated||afterNative)await owner.query('UPDATE rockdev.climbing_cache SET available=true WHERE id=$1',[boulder]);
      await owner.query('SET LOCAL ROLE rockdev_operator');
      expect((await pool.query('SELECT rockdev.recover_native_owner_command($1,$2) recovered',[randomUUID(),contributionFailure.idempotencyKey])).rows[0].recovered).toBe(true);
      await owner.query('RESET ROLE');
      expect((await owner.query('SELECT state,rejection_code FROM rockdev.topo_line_contributions')).rows).toEqual([{state:'LAYER_PENDING',rejection_code:null}]);
      await owner.query('SET LOCAL ROLE rockdev_drawpile_worker');await owner.query('SELECT pg_sleep(1.1)');
      expect(await step()).toMatchObject({commandTopic:'drawpile.topo_contribution.replay'});
      await owner.query('RESET ROLE');await owner.query('SET LOCAL ROLE rockdev_api');await importer.tick();
      await owner.query('RESET ROLE');while((await revisions.processNext()).status!=='IDLE');
      await owner.query('SET LOCAL ROLE rockdev_api');await importer.tick();
      expect((await pool.query('SELECT state FROM rockdev.source_topo_imports')).rows).toEqual([{state:'APPLIED'}]);
      const renders=await pool.query(`SELECT payload->>'idempotencyKey' AS key FROM rockdev.outbox
        WHERE topic='drawing.revision.reconcile' AND payload->>'reason'='OFFLINE_MARKUP_APPLIED'`);
      expect(renders.rows.map(row=>row.key)).toEqual([expect.stringMatching(/^drawing-revision:source-import-applied:/)]);

      await owner.query('RESET ROLE');
      await owner.query("UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()-interval '2 minutes'");
      await owner.query('SET LOCAL ROLE rockdev_api');
      await expect(feed.admit()).rejects.toMatchObject({code:'climbing_replica_pending'});
      expect((await pool.query("SELECT 1 FROM rockdev.source_topo_inbox_lines WHERE source_subject_id='not-delivered'")).rowCount).toBe(0);
    });
  });
  it("draws source lines on ordinary route layers and keeps people out until it finishes",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const person=randomUUID(),boulder=randomUUID(),image=Buffer.from("fixture topo photo"),sha=createHash("sha256").update(image).digest("hex"),pixel="b".repeat(64);
      const deny={check:vi.fn(async()=>({allowed:false}))};
      const access=sourceImportAccess(deny) as never;
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-source-topo-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,person]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,'Bloco fixture','DIRECT',$2,2,
        ST_SetSRID(ST_Point(-8,41),4326),'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER')`,[boulder,person]);
      const problems=[randomUUID(),randomUUID()];
      for(const [index,id] of problems.entries())await owner.query(`INSERT INTO rockdev.undrawn_problems(id,boulder_id,name,description,grade,created_by)
        VALUES($1,$2,$3,'',NULL,$4)`,[id,boulder,`Bloco ${"XY"[index]}`,person]);
      let uploaded={sha,bytes:image.length,width:747,height:528};
      const gateway:RockdevMediaGateway={
        authorizeUpload:async()=>({uploadUrl:"https://media.example/v1/uploads/x/content?cap=abc",uploadMethod:"PUT",requiredHeaders:{"x-test":"1"}}),
        finalizeUpload:async()=>({objectKey:`sha256/${uploaded.sha.slice(0,2)}/${uploaded.sha}`,sha256:uploaded.sha,byteSize:uploaded.bytes,mimeType:"image/jpeg",width:uploaded.width,height:uploaded.height,
          canonicalPixelSha256:pixel,pixelDecoderSha256:"c".repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:"https://media.example/photo",expiresAt:new Date(Date.now()+120000).toISOString()}),
        uploadStatus:async({uploadId})=>({schemaVersion:1,contract:"topomare.rockdev.protected-upload.v1",uploadId,chunkByteSize:1048576,totalByteSize:image.length,staged:true,received:[]}),
        resumeUpload:async()=>{throw new Error("Unexpected fixture upload renewal");},
      };
      const sourceId=randomUUID(),subjects=["subject-x","subject-y","subject-held"];
      const line=(index:number)=>({sourceSubjectId:subjects[index],label:String(19+index),points:[{x:0.2+index/4,y:0.9},{x:0.3+index/4,y:0.1}]});
      const put=vi.spyOn(globalThis,"fetch").mockImplementation(async(url)=>String(url).includes("source-topos")
        ?new Response(JSON.stringify({items:String(url).includes("after=0")?[{sequence:1,sourceId,sourceDocumentId:randomUUID(),imageSha256:sha,mimeType:"image/jpeg",
          width:747,height:528,page:7,citation:"Guia Penoita, p. 7",lines:[line(0),line(1),line(2)],imageBase64:image.toString("base64")}]:[]}))
        :new Response(null,{status:204}));
      for(const [index,id] of problems.entries())await owner.query(`INSERT INTO rockdev.catalog_source_bindings(source_id,source_subject_id,record_id,record_kind,visibility,sequence)
        VALUES($1,$2,$3,'PROBLEM','MEMBERS',1)`,[sourceId,subjects[index],id]);
      const photos=new RockdevPhotoService(pool,access,gateway);
      const topos=new RockdevTopoWorkflowService(pool,photos,gateway);
      const importer=new SourceTopoImporter(pool,photos,topos,{controlOrigin:"http://media-gateway:59090",rockdevOrigin:"https://rockdev.example"});
      const feed=new SourceTopoFeed(pool,"https://rockdb.example/api/","token");
      expect(await feed.receive()).toBe(1);
      expect(await feed.receive()).toBe(0);
      await feed.admit();
      // The third problem has not reached Rockdev yet; it only delays its own line.
      const importId=(await owner.query("SELECT id FROM rockdev.source_topo_imports")).rows[0].id;
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.source_topo_import_lines WHERE import_id=$1",[importId])).rows[0].n).toBe(2);
      await feed.admit();
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.source_topo_import_lines WHERE import_id=$1",[importId])).rows[0].n).toBe(2);

      const sessions=["01j5a7b8c9d0e1f2g3h4jkmnpq","01j5a7b8c9d0e1f2g3h4jkmnpr"],layers=[257,513];let layer=0,provisions=0;
      const agent={
        provisionDocument:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
          payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,sessionAlias:r.bootstrapContract.sessionAlias,
          drawpileSessionUlid:sessions[provisions++],photoLayerId:1,bootstrapContractSha256:r.bootstrapContractSha256,
          backgroundBlobSha256:r.bootstrapContract.backgroundBlobSha256,backgroundPixelSha256:r.bootstrapContract.backgroundPixelSha256,
          adminDescriptionSha256:r.bootstrapContract.adminDescriptionSha256,resetThreshold:0,verification:{serverRelease:"2.3.0",protocolVersion:"25.1",
            sessionHosted:true,photoLayerName:"PHOTO",photoLayerBottom:true,photoLayerLocked:true,photoLayerWritePolicy:"OPERATOR_ONLY",
            routeLayerPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",automaticHistoryReset:false}}),
        createRouteLayer:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
          payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,
          lineId:r.lineId,semanticLayerId:r.semanticLayerId,stableCode:r.stableCode,layerName:r.layerName,drawpileLayerId:layers[layer++],
          verification:{serverRelease:"2.3.0",protocolVersion:"25.1",layerIdUnique:true,photoLayerUnchanged:true,
            brushPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",structuralWritesOperatorOnly:true,automaticHistoryReset:false}}),
        replayTopoContribution:vi.fn(async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,
          idempotencyKey:r.idempotencyKey,payloadSha256:r.payloadSha256,contributionId:r.contributionId,
          drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,lineId:r.lineId,
          actorUserId:r.actorUserId,recordingSha256:r.recordingSha256,layerName:r.layerName,drawpileLayerId:r.targetRouteLayerId,
          replayedMessageCount:72,verification:{serverRelease:"2.3.0",protocolVersion:"25.1",recordingDigestVerified:true,
            baseSessionAndResetMatched:true,laterLiveHistoryAccepted:true,brushMessagesOnly:true,contributionLayerImmutable:true,
            durableSynchronized:true}})),
      };
      const reads={authorizeRead:async(r:any)=>({...r,url:"https://media.example/read",expiresAt:new Date(Date.now()+120000).toISOString()})};
      const worker=new DrawpileOutboxWorker(pool as never,agent as never,reads,reads,{workerInstanceId:"source-topo-test",
        recoveryAfterSeconds:30,maxAttempts:3,retryBaseSeconds:1,retryMaxSeconds:10,minimumReadAuthorizationLifetimeMs:5000});
      const step=async()=>{const result=await worker.runOnce();if(result.status!=="SUCCEEDED")throw new Error(JSON.stringify(result));return result;};
      let revisionNumber=0;
      const producer={reconcile:vi.fn(async(request:any)=>{
        const {numbering,...identity}=request;
        const pngSha=createHash("sha256").update(`fixture revision ${++revisionNumber}`).digest("hex");
        return DrawingRevisionResultSchema.parse({...identity,cutResetStartId:7,cutHistoryPosition:20+revisionNumber,
          recordingPrefixSha256:"d".repeat(64),renderedObjectKey:`sha256/${pngSha.slice(0,2)}/${pngSha}`,
          renderedPngSha256:pngSha,renderedPngByteSize:2048,verificationResult:{...numberedPresentation(request),exactPrefixVerified:true,
            ...(request.attributedContributions?{attributedContributions:request.attributedContributions}:{})},verifiedAt:new Date().toISOString()});
      })};
      const revisions=new DrawingRevisionWorker(pool,producer,0);

      await importer.tick();
      expect(JSON.stringify((await owner.query("SELECT state,failure_code FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0])).toBe(JSON.stringify({state:"PENDING",failure_code:null}));
      expect(put.mock.calls.map(call=>String(call[0]))).toContain("http://media-gateway:59090/v1/uploads/x/content?cap=abc");
      const photo=(await owner.query("SELECT uploader_user_id FROM rockdev.protected_photos photo JOIN rockdev.source_topo_imports i ON i.photo_id=photo.id WHERE i.id=$1",[importId])).rows[0];
      expect(photo.uploader_user_id).toBe(SOURCE_IMPORT_ACTOR);
      const lines=(await owner.query("SELECT line.id,line.created_by,line.problem_name FROM rockdev.source_topo_import_lines l JOIN rockdev.topo_lines line ON line.id=l.line_id WHERE l.import_id=$1 ORDER BY l.source_label",[importId])).rows;
      expect(lines.map(line=>[line.problem_name,line.created_by])).toEqual([["Bloco X",SOURCE_IMPORT_ACTOR],["Bloco Y",SOURCE_IMPORT_ACTOR]]);

      // One photo, one drawing, two layers.
      expect((await owner.query("SELECT count(DISTINCT drawing_document_id)::int n FROM rockdev.topo_lines WHERE id=ANY($1::uuid[])",[lines.map(line=>line.id)])).rows[0].n).toBe(1);

      expect(await step()).toMatchObject({commandTopic:"drawpile.document.provision"});
      expect(await step()).toMatchObject({commandTopic:"drawpile.route_layer.create"});
      expect(await step()).toMatchObject({commandTopic:"drawpile.route_layer.create"});
      await importer.tick();
      expect(agent.replayTopoContribution).not.toHaveBeenCalled();
      expect(await revisions.processNext()).toMatchObject({status:"SUCCEEDED"});

      // A person cannot open the layer while the import is still writing to it.
      const editing=new RockdevTopoWorkflowService(pool,photos,gateway,"https://draw.example");
      await expect(editing.launchEditor({userId:person,displayName:"Person"},lines[0].id,{mutationId:randomUUID()})).rejects.toMatchObject({code:"drawing_unavailable"});

      await importer.tick();
      expect(await step()).toMatchObject({commandTopic:"drawpile.topo_contribution.replay"});
      expect(await step()).toMatchObject({commandTopic:"drawpile.topo_contribution.replay"});
      const calls=agent.replayTopoContribution.mock.calls.map(call=>call[0] as any).sort((a,b)=>a.targetRouteLayerId-b.targetRouteLayerId);
      expect(calls.map(call=>[call.replayPolicy,call.targetRouteLayerId,call.actorUserId])).toEqual([
        ["SOURCE_IMPORT_ROUTE_LAYER_V1",257,SOURCE_IMPORT_ACTOR],["SOURCE_IMPORT_ROUTE_LAYER_V1",513,SOURCE_IMPORT_ACTOR]]);

      await importer.tick();
      expect(await revisions.processNext()).toMatchObject({status:"SUCCEEDED"});
      while((await revisions.processNext()).status!=="IDLE");
      // Source ink must not be presented to Drawpile as a locked branch.
      expect(producer.reconcile.mock.calls.at(-1)?.[0].attributedContributions).toBeUndefined();
      await importer.tick();
      expect((await owner.query("SELECT state,failure_code FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0]).toEqual({state:"APPLIED",failure_code:null});

      // A problem someone already drew keeps their line.
      const held=randomUUID();
      await owner.query(`INSERT INTO rockdev.undrawn_problems(id,boulder_id,name,description,grade,created_by,drawing_document_id)
        SELECT $1,$2,'Held','',NULL,$3,drawing_document_id FROM rockdev.topo_lines WHERE id=$4`,[held,boulder,person,lines[0].id]);
      await owner.query(`INSERT INTO rockdev.catalog_source_bindings(source_id,source_subject_id,record_id,record_kind,visibility,sequence)
        VALUES($1,$2,$3,'PROBLEM','MEMBERS',1)`,[sourceId,subjects[2],held]);
      await feed.admit();
      expect((await owner.query("SELECT outcome FROM rockdev.source_topo_inbox_lines WHERE source_subject_id=$1",[subjects[2]])).rows[0].outcome).toBe("ALREADY_DRAWN");

      // A line arriving after the photo was swapped for the current look goes on the new photo.
      const late=randomUUID(),restyledImage=Buffer.from("fixture restyled topo"),restyledSha=createHash("sha256").update(restyledImage).digest("hex");
      await owner.query(`INSERT INTO rockdev.undrawn_problems(id,boulder_id,name,description,grade,created_by) VALUES($1,$2,'Bloco Late','',NULL,$3)`,[late,boulder,person]);
      const sourcePhoto=(await owner.query("SELECT photo_id FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0].photo_id;
      uploaded={sha:restyledSha,bytes:restyledImage.length,width:1494,height:1056};
      const intent=await photos.createUploadIntent(SOURCE_IMPORT_ACTOR,boulder,{mutationId:randomUUID(),fileName:"restyled.jpg",byteSize:restyledImage.length,mimeType:"image/jpeg",
        sha256:restyledSha,width:1494,height:1056,capturedAt:new Date().toISOString()});
      const candidatePhoto=(await photos.completeUpload(SOURCE_IMPORT_ACTOR,intent.uploadId,{})).photoId;
      const candidateDrawing=(await topos.startTopo(SOURCE_IMPORT_ACTOR,candidatePhoto)).drawingDocumentId;
      expect(await step()).toMatchObject({commandTopic:"drawpile.document.provision"});
      const replacement=(await owner.query(`INSERT INTO rockdev.photo_replacements(source_photo_id,actor_user_id,mutation_id,state,source_snapshot,source_snapshot_sha256,candidate_photo_id,candidate_drawing_id,completed_at)
        VALUES($1,$2,$3,'COMPLETED','{}'::jsonb,$4,$5,$6,clock_timestamp()) RETURNING id`,[sourcePhoto,SOURCE_IMPORT_ACTOR,randomUUID(),"e".repeat(64),candidatePhoto,candidateDrawing])).rows[0].id;
      await owner.query(`INSERT INTO rockdev.source_topo_restyles(import_id,image_sha256,image_width,image_height,image_bytes,upload_mutation_id,replacement_mutation_id,replacement_id,state,completed_at)
        VALUES($1,$2,1494,1056,$3,$4,$5,$6,'APPLIED',clock_timestamp())`,[importId,restyledSha,restyledImage,randomUUID(),randomUUID(),replacement]);
      await owner.query(`INSERT INTO rockdev.catalog_source_bindings(source_id,source_subject_id,record_id,record_kind,visibility,sequence) VALUES($1,'subject-late',$2,'PROBLEM','MEMBERS',1)`,[sourceId,late]);
      await owner.query(`UPDATE rockdev.source_topo_inbox SET lines=lines||$1::jsonb`,[JSON.stringify([{sourceSubjectId:"subject-late",label:"22",points:[{x:0.7,y:0.9},{x:0.8,y:0.1}]}])]);
      await feed.admit();
      expect((await owner.query("SELECT state FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0].state).toBe("PENDING");
      await importer.tick();
      const lateLine=(await owner.query(`SELECT l.line_id,l.markup,line.drawing_document_id FROM rockdev.source_topo_import_lines l JOIN rockdev.topo_lines line ON line.id=l.line_id WHERE l.source_problem_id=$1`,[late])).rows[0];
      expect(lateLine.drawing_document_id).toBe(candidateDrawing);
      expect(lateLine.markup.image).toEqual({sha256:restyledSha,width:1494,height:1056});
      expect(lateLine.markup.strokes[0].widthFraction).toBeCloseTo(10/1056,6);
      expect(lateLine.markup.strokes[0].points[0]).toEqual({x:0.7,y:0.9});
      layers.push(769);
      expect(await step()).toMatchObject({commandTopic:"drawpile.route_layer.create"});
      await importer.tick();
      while((await revisions.processNext()).status!=="IDLE");
      await importer.tick();
      expect(await step()).toMatchObject({commandTopic:"drawpile.topo_contribution.replay"});
      expect(agent.replayTopoContribution.mock.calls.at(-1)?.[0]).toMatchObject({targetRouteLayerId:769,drawingDocumentId:candidateDrawing});
      await importer.tick();
      while((await revisions.processNext()).status!=="IDLE");
      await importer.tick();
      expect((await owner.query("SELECT state,failure_code FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0]).toEqual({state:"APPLIED",failure_code:null});

      // Only the system actor skips Platform.
      await expect(photos.createUploadIntent(person,boulder,{mutationId:randomUUID(),fileName:"x.jpg",byteSize:1,mimeType:"image/jpeg",sha256:sha,width:1,height:1,capturedAt:new Date().toISOString()}))
        .rejects.toMatchObject({code:"permission_denied"});
      expect(deny.check).toHaveBeenCalled();
      put.mockRestore();
    });
  });
  it("leaves a line that waits for its problem's boulder unlocked, pass after pass, and decides it once the boulder arrives",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      // 11-10: lines waiting for a boulder took a lock on their problem's cache row every 15 s, then rolled back.
      const sourceId=randomUUID(),boulder=randomUUID(),problem=randomUUID(),person=randomUUID();
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'owner-source-topo-fixture',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),person]);
      await owner.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
      const record=(id:string,kind:ClimbingRecord['kind'],parentId:string|null)=>ClimbingRecordSchema.parse({id,kind,parentId,
        revision:1,name:'Owner '+kind,description:'',visibility:'PUBLIC',stage:'DEVELOPMENT_STARTED',generated:false,
        spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
        sources:kind==='PROBLEM'?[{sourceId,subjectId:'source-route'}]:[],characteristics:[],media:[],establishment:[],grade:null,
        sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
      // The problem is delivered, but its boulder is not in the replica yet. Withdrawn, so once placed it is decided at once.
      await owner.query('INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,1,false,$2,$3)',
        [problem,[problem],JSON.stringify(record(problem,'PROBLEM',boulder))]);
      const image=Buffer.from('waiting source photo'),sha=createHash('sha256').update(image).digest('hex');
      await owner.query(`INSERT INTO rockdev.source_topo_inbox(sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes)
        VALUES(1,$1,$2,$3,747,528,7,'Owner guidebook p7',$4,$5)`,[sourceId,randomUUID(),sha,JSON.stringify([
          {sourceSubjectId:'source-route',label:'19',points:[{x:.2,y:.9},{x:.3,y:.1}]}]),image]);
      const statements:string[]=[];
      const spied={query:(sql:string,values?:unknown[])=>{statements.push(sql);return pool.query(sql,values);},
        connect:async()=>{const client=await pool.connect();return new Proxy(client,{get:(target,key)=>key==='query'?
          (sql:string,values?:unknown[])=>{statements.push(String(sql));return target.query(sql,values);}:
          typeof (target as never)[key]==='function'?((target as never)[key] as (...args:unknown[])=>unknown).bind(target):(target as never)[key]});}} as unknown as typeof pool;
      await owner.query('SET LOCAL ROLE rockdev_api');
      const feed=new SourceTopoFeed(spied,'https://fixture.invalid','fixture');
      await feed.admit();await feed.admit();
      expect(statements.some(sql=>sql.includes("record->'sources' @>"))).toBe(true);
      expect(statements.filter(sql=>sql.includes('FOR SHARE OF problem'))).toEqual([]);
      expect((await pool.query('SELECT outcome FROM rockdev.source_topo_inbox_lines')).rows).toEqual([]);
      await owner.query('RESET ROLE');
      await owner.query('INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,1,true,$2,$3)',
        [boulder,[boulder],JSON.stringify(record(boulder,'BOULDER',randomUUID()))]);
      await owner.query('SET LOCAL ROLE rockdev_api');
      statements.length=0;
      await feed.admit();
      expect(statements.some(sql=>sql.includes('FOR SHARE OF problem'))).toBe(true);
      expect((await pool.query('SELECT outcome FROM rockdev.source_topo_inbox_lines')).rows).toEqual([{outcome:'ALREADY_DRAWN'}]);
    });
  });
});
