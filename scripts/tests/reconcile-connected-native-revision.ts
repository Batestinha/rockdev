/** Disposable native Drawpile save -> verified PNG -> protected preview gate. Run inside the local native image. */
import assert from "node:assert/strict";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import pg from "pg";
import {
  DrawpileDocumentProvisionAgentResponseSchema,DrawpileRouteLayerAgentResponseSchema,
  DrawingRevisionRequestSchema,
} from "@topomare/rockdev-contracts";
import {pixelDecoderSha256} from "../../services/media-gateway/src/decoder.js";
import {verifyCommandIdentity} from "../../services/drawpile-command-agent/src/identity.js";
import {DurableCommandStore} from "../../services/drawpile-command-agent/src/store.js";
import {SubprocessNativeRunner} from "../../services/drawpile-command-agent/src/native-runner.js";
import {buildNativeRevisionCheckpointEnvelope} from "../../services/drawpile-command-agent/src/native-contract.js";
import {DrawpileRevisionCoordinator} from "../../services/drawpile-command-agent/src/revision-coordinator.js";
import {NativeDrawpileExportVerifier} from "../../services/drawpile-export-worker/src/verifier.js";
import {DrawingRevisionProducerService,ProtectedRevisionMediaPublisher}
  from "../../services/drawpile-export-worker/src/revision-producer.js";
import {SqliteDrawingRevisionReceiptStore}
  from "../../services/drawpile-export-worker/src/revision-receipt-store.js";
import {createMediaGatewayServer} from "../../services/media-gateway/src/server.js";
import {HttpRockdevMediaGateway} from "../../services/api/src/rockdev/media-gateway.js";
import {RockdevPhotoService} from "../../services/api/src/rockdev/photo-service.js";
import {RockdevTopoWorkflowService} from "../../services/api/src/rockdev/topo-workflow-service.js";
import {DrawingRevisionWorker} from "../../services/api/src/rockdev/drawing-revision-worker.js";

const root=process.argv[2];
const prefix=process.argv[3]??"candidatefinal";
if(!root?.startsWith("/fixture") || !/^[a-z][a-z0-9-]{0,20}$/u.test(prefix)){
  throw new Error("usage: tsx reconcile-connected-native-revision.ts /fixture [fixture-prefix]");
}
const fixture=JSON.parse(await readFile(`${root}/${prefix}-fixture.json`,"utf8")) as {
  actor:string;fixtures:Array<{name:string;photoId:string;drawingDocumentId:string;
    sessionUlid:string;protectedObjectSha256:string}>;
};
const chosen=fixture.fixtures.find(item=>item.name===`${prefix}-chromium`);
assert(chosen);
const directory=`${root}/${chosen.name}`;
const metadata=JSON.parse(await readFile(`${directory}/metadata.json`,"utf8")) as {
  drawingDocumentId:string;photoId:string;backgroundBlobSha256:string;
  backgroundPixelSha256:string;bootstrapContractSha256:string;adminDescriptionSha256:string;
  sessionAlias:string;
};
const routes=JSON.parse(await readFile(`${directory}/routes.json`,"utf8")) as {
  drawpileSessionUlid:string;problems:Array<{problemId:string;layerId:number;routeFile:string}>;
};
assert.equal(routes.drawpileSessionUlid,chosen.sessionUlid);
const stateRoot=`${root}/revision-state-${prefix}`;
const artifactRoot=`${stateRoot}/artifacts`;
const mediaRoot=`${stateRoot}/media`;
await mkdir(artifactRoot,{recursive:true,mode:0o700});
await mkdir(mediaRoot,{recursive:true,mode:0o700});
const store=await DurableCommandStore.open(`${stateRoot}/commands`);
const url=(await readFile(`${root}/database-url`,"utf8")).trim();
const parsed=new URL(url);
assert.equal(parsed.hostname,"127.0.0.1");
assert.equal(parsed.port,"55489");
const pool=new pg.Pool({connectionString:url,max:4});
const serviceToken=randomBytes(32).toString("base64url");
const config={httpHost:"127.0.0.1",httpPort:59090,
  publicOrigin:"https://rockdevphotos.topomare.de",rockdevOrigin:"https://rockdev.topomare.de",
  dataRoot:mediaRoot,serviceToken,
  retentionServiceToken:randomBytes(32).toString("base64url"),
  merginImportToken:randomBytes(32).toString("base64url"),
  merginProtectedPromotionToken:randomBytes(32).toString("base64url"),
  drawpileExportWriteToken:randomBytes(32).toString("base64url"),
  drawpileReadAuthorizationToken:randomBytes(32).toString("base64url"),
  rockdbSourceToken:randomBytes(32).toString("base64url"),
  capabilityHmacKey:randomBytes(32),pixelDecoderSha256:pixelDecoderSha256(),
  maxUploadBytes:20_000_000,maxPixels:20_000_000,maxUploadAuthorizationSeconds:900,
  readAuthorizationSeconds:300,maxConcurrentFinalizations:2,maxConcurrentUploads:4,
  maxConcurrentReads:8,maxConcurrentSourceWrites:2};
const media=await createMediaGatewayServer({config});
const receipts=new SqliteDrawingRevisionReceiptStore(`${stateRoot}/receipts.sqlite`);
try{
  await media.listen({host:"127.0.0.1",port:59090});
  const provisionEnvelope=JSON.parse(await readFile(`${directory}/provision.json`,"utf8"));
  const provisionRequest={...provisionEnvelope.request,backgroundReadAuthorization:{
    photoId:metadata.photoId,objectKey:`sha256/${metadata.backgroundBlobSha256.slice(0,2)}/${metadata.backgroundBlobSha256}`,
    sha256:metadata.backgroundBlobSha256,
    url:`https://media.invalid/v1/objects/${metadata.backgroundBlobSha256}`,
    expiresAt:"2099-01-01T00:00:00.000Z"}};
  const provisionIdentity=verifyCommandIdentity(provisionRequest);
  const provisionResponse=DrawpileDocumentProvisionAgentResponseSchema.parse({
    schemaVersion:1,status:"succeeded",commandTopic:provisionRequest.commandTopic,
    idempotencyKey:provisionRequest.idempotencyKey,payloadSha256:provisionRequest.payloadSha256,
    drawingDocumentId:metadata.drawingDocumentId,sessionAlias:metadata.sessionAlias,
    drawpileSessionUlid:chosen.sessionUlid,photoLayerId:1,
    bootstrapContractSha256:metadata.bootstrapContractSha256,
    backgroundBlobSha256:metadata.backgroundBlobSha256,
    backgroundPixelSha256:metadata.backgroundPixelSha256,
    adminDescriptionSha256:metadata.adminDescriptionSha256,resetThreshold:0,
    verification:{serverRelease:"2.3.0",protocolVersion:"25.1",sessionHosted:true,
      photoLayerName:"PHOTO",photoLayerBottom:true,photoLayerLocked:true,
      photoLayerWritePolicy:"OPERATOR_ONLY",routeLayerPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",
      automaticHistoryReset:false},
  });
  store.recordOrLoad(provisionIdentity);
  store.complete(provisionIdentity,200,provisionResponse);
  for(const problem of routes.problems){
    const envelope=JSON.parse(await readFile(`${directory}/${problem.routeFile}`,"utf8"));
    const request=envelope.request;
    const identity=verifyCommandIdentity(request);
    const response=DrawpileRouteLayerAgentResponseSchema.parse({
      schemaVersion:1,status:"succeeded",commandTopic:request.commandTopic,
      idempotencyKey:request.idempotencyKey,payloadSha256:request.payloadSha256,
      drawingDocumentId:request.drawingDocumentId,drawpileSessionUlid:request.drawpileSessionUlid,
      lineId:request.lineId,semanticLayerId:request.semanticLayerId,stableCode:request.stableCode,
      layerName:request.layerName,drawpileLayerId:problem.layerId,
      verification:{serverRelease:"2.3.0",protocolVersion:"25.1",layerIdUnique:true,
        photoLayerUnchanged:true,brushPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",
        structuralWritesOperatorOnly:true,automaticHistoryReset:false},
    });
    store.recordOrLoad(identity);
    store.complete(identity,200,response);
  }
  const native=new SubprocessNativeRunner({executablePath:"/usr/local/bin/topomare-drawpile-native",
    accountPassword:Buffer.from(process.env.DRAWPILE_FIXTURE_ACCOUNT_PASSWORD??""),
    operatorRootSecret:Buffer.from(process.env.DRAWPILE_FIXTURE_OPERATOR_ROOT??""),
    serverCertificate:Buffer.from(process.env.DRAWPILE_FIXTURE_CERT_B64??"","base64"),
    timeoutMs:120_000,readinessTimeoutMs:10_000});
  const coordinator=new DrawpileRevisionCoordinator(store,native);
  const wrapper=`${stateRoot}/native-verifier`;
  await writeFile(wrapper,`#!/bin/sh\nnode --import /src/node_modules/tsx/dist/loader.mjs /src/services/drawpile-export-worker/src/native-verifier-cli.ts "$@" >${stateRoot}/native-stdout.log 2>>${stateRoot}/native-stderr.log\nstatus=$?\ncat ${stateRoot}/native-stdout.log\nexit "$status"\n`,{mode:0o700});
  const digest=(value:Buffer|string)=>createHash("sha256").update(value).digest("hex");
  const verifier=new NativeDrawpileExportVerifier({artifactRoot,
    recordingRoot:"/var/lib/drawpile/sessions",nativeExecutable:wrapper,
    nativeSha256:digest(await readFile(wrapper)),
    protocolSha256:digest(await readFile("/src/services/drawpile-export-worker/export-protocol-v1.json")),
    signingKey:await readFile(`${root}/signing-key`),signingKeyId:"fixture-revision",
    workerInstanceId:"fixture-revision-worker",maximumRecordingBytes:536_870_912,
    maximumArtifactBytes:536_870_912,requestTimeoutMs:120_000});
  const control="http://127.0.0.1:59090";
  const publicOrigin="https://rockdevphotos.topomare.de";
  const rockdevOrigin="https://rockdev.topomare.de";
  const publisher=new ProtectedRevisionMediaPublisher(control,publicOrigin,rockdevOrigin,serviceToken,30_000);
  const photoBytes=await readFile(`${directory}/photo.png`);
  assert.equal(digest(photoBytes),metadata.backgroundBlobSha256);
  const photoPublished=await publisher.publish({uploadId:randomUUID(),bytes:photoBytes,
    sha256:metadata.backgroundBlobSha256});
  assert.equal(photoPublished.objectKey,
    `sha256/${metadata.backgroundBlobSha256.slice(0,2)}/${metadata.backgroundBlobSha256}`);
  const gateway=new HttpRockdevMediaGateway(control,publicOrigin,serviceToken);
  const photos=new RockdevPhotoService(pool,{check:async()=>({allowed:true})} as never,gateway);
  const workflows=new RockdevTopoWorkflowService(pool,photos,gateway,"https://rockdevdraw.topomare.de");
  const before=await workflows.authorizePreview(fixture.actor,chosen.photoId);
  assert.equal(before.previewKind,"PHOTO");
  // This disposable browser fixture performs several Done cycles. Reconcile
  // the first saved cut; later requests belong to separate browser assertions.
  const firstOutbox=(await pool.query<{id:string}>(`SELECT id::text FROM rockdev.outbox
    WHERE topic='drawing.revision.reconcile' AND aggregate_id=$1
    ORDER BY id LIMIT 1`,[chosen.drawingDocumentId])).rows[0];
  assert(firstOutbox);
  await pool.query(`UPDATE rockdev.outbox SET delivered_at=NULL WHERE id=$1::bigint`,
    [firstOutbox.id]);
  await pool.query(`UPDATE rockdev.outbox SET delivered_at=clock_timestamp()
    WHERE topic='drawing.revision.reconcile' AND aggregate_id=$1 AND id<>$2::bigint`,
    [chosen.drawingDocumentId,firstOutbox.id]);
  await pool.query(`UPDATE rockdev.drawing_revision_attempts
    SET updated_at=clock_timestamp()-interval '10 minutes'
    WHERE outbox_id=$1::bigint AND state='FAILED'`,[firstOutbox.id]);
  let checkpointFailureCode:string|undefined;
  const producer=new DrawingRevisionProducerService({
    checkpointRevision:async input=>{
      try{return await coordinator.checkpoint(input);}catch(error){
        checkpointFailureCode=error instanceof Error && "code" in error
          ? String(error.code):undefined;
        throw error;
      }
    },
    releaseRevision:async(input,nonce)=>{await coordinator.release({request:input,checkpointNonce:nonce});},
  },{verify:async claim=>{
    try{return await verifier.verify(claim);}catch(error){
      process.stderr.write(`native export failure: ${error instanceof Error && "failureCode" in error
        ? String(error.failureCode):error instanceof Error?error.message:String(error)}\n`);
      throw error;
    }
  }},publisher,receipts,artifactRoot);
  const worker=new DrawingRevisionWorker(pool,producer);
  const first=await worker.processNext();
  if(first.status!=="SUCCEEDED"){
    const error=(await pool.query<{last_error:string}>(`SELECT last_error FROM rockdev.outbox
      WHERE id=$1`,[first.outboxId])).rows[0]?.last_error;
    if(first.outboxId){
      const attempt=(await pool.query<{request_snapshot:{request:unknown}}>(`
        SELECT request_snapshot FROM rockdev.drawing_revision_attempts WHERE outbox_id=$1`,
        [first.outboxId])).rows[0];
      if(attempt){
        const request=DrawingRevisionRequestSchema.parse(attempt.request_snapshot.request);
        const evidence=store.findProvisionEvidence(request.drawingDocumentId,request.drawpileSessionUlid);
        const names=store.revisionLayerNames(request);
        if(evidence&&names){
          const envelope=buildNativeRevisionCheckpointEnvelope(request,evidence,
            Buffer.from(process.env.DRAWPILE_FIXTURE_CERT_B64??"","base64"),names);
          await writeFile(`${stateRoot}/checkpoint-envelope.json`,JSON.stringify(envelope),{mode:0o600});
        }
      }
    }
    throw new Error(`native revision ${first.status}: ${error??"unknown"}`+
      (checkpointFailureCode?` (${checkpointFailureCode})`:""));
  }
  const after=await workflows.authorizePreview(fixture.actor,chosen.photoId);
  assert.equal(after.previewKind,"COMPOSITE");
  assert.equal(after.revisionId,first.revisionId);
  assert.notEqual(after.sha256,before.sha256);
  const publicUrl=new URL(after.url);
  const read=await fetch(`${control}${publicUrl.pathname}${publicUrl.search}`);
  assert.equal(read.status,200);
  const rendered=Buffer.from(await read.arrayBuffer());
  assert.equal(digest(rendered),after.sha256);
  const revision=(await pool.query<{verification_result:{activeLinePixelCounts:Record<string,number>}}>(`
    SELECT verification_result FROM rockdev.drawing_revisions WHERE id=$1`,[first.revisionId])).rows[0];
  assert(revision);
  assert((revision.verification_result.activeLinePixelCounts[routes.problems[0]!.problemId]??0)>100);
  await writeFile(`${stateRoot}/result.json`,JSON.stringify({passed:true,prefix,
    drawingDocumentId:chosen.drawingDocumentId,revisionId:first.revisionId,
    previewKindBefore:before.previewKind,previewKindAfter:after.previewKind,
    renderedPngSha256:after.sha256,renderedByteSize:rendered.length,
    linePixelCounts:revision.verification_result.activeLinePixelCounts},null,2)+"\n",{mode:0o600});
  process.stdout.write(JSON.stringify({passed:true,revisionId:first.revisionId,
    renderedPngSha256:after.sha256,renderedByteSize:rendered.length})+"\n");
}finally{
  receipts.close();
  store.close();
  await media.close().catch(()=>undefined);
  await pool.end();
}
