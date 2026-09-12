import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { RockdevPhotoService } from "../../services/api/src/rockdev/photo-service.ts";
import { RockdevDrawingExportService } from "../../services/api/src/rockdev/drawing-export-service.ts";
import { DrawpileOutboxWorker } from "../../services/api/src/rockdev/drawpile-outbox-worker.ts";
import { rejected, transaction } from "./current-place-workflows-fixture.mjs";

// Extend the existing place/PostgreSQL harness with its existing current Boulder.
// Gateways and the native companion are fakes; protocol/decoder acceptance stays
// in the existing native fixtures. This checks orchestration under runtime roles.
export async function verifyCurrentPlaceMedia(owner, fixture, checks, connect) {
  const api = await connect(), worker = await connect();
  const poolFor = (client) => ({ query: (...args) => client.query(...args),
    connect: async () => ({ query: (...args) => client.query(...args), release() {} }) });
  const pool = poolFor(api);
  const access = { check: async () => ({ allowed: true }) };
  const sha256 = "a".repeat(64), pixelSha256 = "b".repeat(64);
  const calls = { upload: 0, finalize: 0, provision: 0, line: 0 };
  const gateway = {
    async authorizeUpload({ uploadId }) {
      calls.upload++;
      return { uploadUrl: `https://media.example.test/uploads/${uploadId}`, uploadMethod: "PUT", requiredHeaders: {} };
    },
    async finalizeUpload() {
      calls.finalize++;
      return { objectKey: `sha256/aa/${sha256}`, sha256, byteSize: 2048, mimeType: "image/jpeg",
        width: 1600, height: 1200, canonicalPixelSha256: pixelSha256,
        pixelDecoderSha256: "c".repeat(64), verifiedAt: new Date().toISOString() };
    },
    async authorizeRead({ photoId }) {
      return { url: `https://media.example.test/read/${photoId}`, expiresAt: new Date(Date.now()+120000).toISOString() };
    },
  };
  const photos = new RockdevPhotoService(pool, access, gateway);
  const exports = new RockdevDrawingExportService(pool);
  const uploadRequest = () => ({ mutationId: randomUUID(), fileName: "wave.jpg", byteSize: 2048,
    mimeType: "image/jpeg", sha256, width: 1600, height: 1200, capturedAt: new Date().toISOString() });
  const setLifecycle = (lifecycle) => owner.query(`UPDATE rockdev.development_place_containers
    SET lifecycle=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1`,[fixture.sector,lifecycle]);
  let interruptProvision = false;
  const completions = [];
  const workerPool = { query: async (sql, params) => {
    if (/FROM rockdev.complete_drawpile_/u.test(sql)) completions.push([sql,params]);
    return worker.query(sql, params);
  } };
  const agent = {
    async provisionDocument(request) {
      calls.provision++;
      if (interruptProvision) await setLifecycle("BUSTED");
      const contract = request.bootstrapContract;
      return { schemaVersion: 1, status: "succeeded", commandTopic: request.commandTopic,
        idempotencyKey: request.idempotencyKey, payloadSha256: request.payloadSha256,
        drawingDocumentId: request.drawingDocumentId, sessionAlias: contract.sessionAlias,
        drawpileSessionUlid: calls.provision === 1 ? "01j5a7b8c9d0e1f2g3h4jkmnpq" : "01j5a7b8c9d0e1f2g3h4jkmnpr",
        photoLayerId: 1, bootstrapContractSha256: request.bootstrapContractSha256,
        backgroundBlobSha256: contract.backgroundBlobSha256, backgroundPixelSha256: contract.backgroundPixelSha256,
        adminDescriptionSha256: contract.adminDescriptionSha256, resetThreshold: 0,
        verification: { serverRelease: "2.3.0", protocolVersion: "25.1", sessionHosted: true,
          photoLayerName: "PHOTO", photoLayerBottom: true, photoLayerLocked: true, photoLayerWritePolicy: "OPERATOR_ONLY",
          routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY", automaticHistoryReset: false } };
    },
    async createRouteLayer(request) {
      calls.line++;
      return { schemaVersion: 1, status: "succeeded", commandTopic: request.commandTopic,
        idempotencyKey: request.idempotencyKey, payloadSha256: request.payloadSha256,
        drawingDocumentId: request.drawingDocumentId, drawpileSessionUlid: request.drawpileSessionUlid,
        lineId: request.lineId, semanticLayerId: request.semanticLayerId, stableCode: request.stableCode,
        layerName: request.layerName, drawpileLayerId: 2,
        verification: { serverRelease: "2.3.0", protocolVersion: "25.1", layerIdUnique: true,
          photoLayerUnchanged: true, brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
          structuralWritesOperatorOnly: true, automaticHistoryReset: false } };
    },
  };
  const outbox = new DrawpileOutboxWorker(workerPool, agent, {
    authorizeRead: async (input) => ({ ...input, ...await gateway.authorizeRead(input) }),
  }, {}, { workerInstanceId: "place-media-test", recoveryAfterSeconds: 300, maxAttempts: 8,
    retryBaseSeconds: 5, retryMaxSeconds: 300, minimumReadAuthorizationLifetimeMs: 30000 });
  try {
    // Attachment resolution runs through its existing definer functions; a new
    // direct grant would violate that worker's exact startup privilege allowlist.
    assert.equal((await owner.query(`SELECT has_function_privilege('rockdev_mergin_attachment_worker',
      'rockdev.lock_current_media_boulder(uuid)','EXECUTE') AS allowed`)).rows[0].allowed,false);
    await api.query("SET ROLE rockdev_api");
    await worker.query("SET ROLE rockdev_drawpile_worker");
    const request = uploadRequest();
    const upload = await photos.createUploadIntent(fixture.actor,fixture.boulder,request);
    assert.equal((await photos.createUploadIntent(fixture.actor,fixture.boulder,request)).uploadId,upload.uploadId);
    const completed = await photos.completeUpload(fixture.actor,upload.uploadId,{});
    assert.equal((await photos.completeUpload(fixture.actor,upload.uploadId,{})).photoId,completed.photoId);
    assert.equal(calls.finalize,1);
    const media = await photos.listPlaceMedia(fixture.actor,fixture.boulder);
    assert.equal(media.boulders[0].photos[0].id,completed.photoId);
    assert.match((await photos.authorizePhotoRead(fixture.actor,completed.photoId)).url,/\/read\//u);
    checks.push("current Boulder photo upload/read completes under the API role and exact completion retries reuse the protected receipt");

    await assert.rejects(photos.startTopo(fixture.actor,completed.photoId,{expectedBackgroundPixelSha256:sha256}),{code:"background_digest_mismatch"});
    const topo = await photos.startTopo(fixture.actor,completed.photoId,{expectedBackgroundPixelSha256:pixelSha256});
    assert.equal(topo.created,true);
    assert.equal(topo.bootstrapContract.photoLayer.locked,true);
    assert.equal(topo.bootstrapContract.photoLayer.writePolicy,"OPERATOR_ONLY");
    assert.equal((await photos.startTopo(fixture.actor,completed.photoId,{expectedBackgroundPixelSha256:pixelSha256})).created,false);
    assert.equal((await outbox.runOnce()).status,"SUCCEEDED");
    const lineRequest = {mutationId:randomUUID(),label:"North arête",problemName:"North arête"};
    const line = await photos.createLine(fixture.actor,topo.drawingDocumentId,lineRequest);
    assert.equal((await photos.createLine(fixture.actor,topo.drawingDocumentId,lineRequest)).lineId,line.lineId);
    assert.equal((await outbox.runOnce()).status,"SUCCEEDED");
    assert.equal(calls.provision,1); assert.equal(calls.line,1);
    for (const [sql,params] of completions) {
      assert.equal((await worker.query(sql,params)).rows[0].completion_outcome,"STALE");
    }
    checks.push("current photo freezes atomically and provisions native document/semantic line commands; exact worker receipts replay without new commands");

    await transaction(api,null,async () => {
      assert.equal((await api.query("SELECT rockdev.lock_current_media_boulder($1) AS allowed",[fixture.boulder])).rows[0].allowed,true);
      await transaction(owner,null,async () => {
        await owner.query("SET LOCAL lock_timeout='100ms'");
        await rejected(owner,`UPDATE rockdev.development_place_containers SET lifecycle='BUSTED',
          aggregate_revision=aggregate_revision+1 WHERE id=$1`,[fixture.area],/lock timeout/u);
      });
    });
    const pendingRequest = uploadRequest();
    const pending = await photos.createUploadIntent(fixture.actor,fixture.boulder,pendingRequest);
    await setLifecycle("BUSTED");
    const beforeGateway = {...calls};
    await assert.rejects(photos.createUploadIntent(fixture.actor,fixture.boulder,pendingRequest),{code:"boulder_unavailable"});
    await assert.rejects(photos.completeUpload(fixture.actor,pending.uploadId,{}),{code:"boulder_unavailable"});
    await assert.rejects(photos.createLine(fixture.actor,topo.drawingDocumentId,{...lineRequest,mutationId:randomUUID()}),{code:"drawing_unavailable"});
    await assert.rejects(exports.request(fixture.actor,topo.drawingDocumentId,{}),{code:"drawing_not_exportable"});
    assert.deepEqual(calls,beforeGateway);
    assert.equal((await photos.completeUpload(fixture.actor,upload.uploadId,{})).photoId,completed.photoId);
    await setLifecycle("SCOUTED");
    const exported = await exports.request(fixture.actor,topo.drawingDocumentId,{});
    assert.equal(exported.state,"QUEUED");
    await setLifecycle("ARCHIVED");
    assert.equal((await exports.request(fixture.actor,topo.drawingDocumentId,{})).exportJobId,exported.exportJobId);
    await assert.rejects(photos.createUploadIntent(fixture.actor,fixture.boulder,uploadRequest()),{code:"boulder_unavailable"});
    await setLifecycle("SCOUTED");
    checks.push("ancestry locks serialize media admission with lifecycle changes; blocked retries make no gateway calls and retained export receipts remain readable");

    const second = await photos.completeUpload(fixture.actor,pending.uploadId,{});
    const secondTopo = await photos.startTopo(fixture.actor,second.photoId,{expectedBackgroundPixelSha256:pixelSha256});
    interruptProvision = true;
    assert.deepEqual(await outbox.runOnce(),{status:"FAILED",commandTopic:"drawpile.document.provision",
      idempotencyKey:`drawpile-provision:${secondTopo.drawingDocumentId}`,attempt:1,failureCode:"drawing_unavailable",retryable:false});
    const orphan = (await owner.query(`SELECT event.kind,execution.result_payload IS NOT NULL AS retained
      FROM rockdev.drawpile_command_events event JOIN rockdev.adapter_command_executions execution USING(idempotency_key)
      WHERE event.idempotency_key=$1 AND event.kind='ORPHANED'`,[`drawpile-provision:${secondTopo.drawingDocumentId}`])).rows[0];
    assert.deepEqual(orphan,{kind:"ORPHANED",retained:true});
    await setLifecycle("SCOUTED");
    await transaction(worker,null,async () => {
      await rejected(worker,"SELECT id FROM rockdev.development_sites LIMIT 1",[],/permission denied/u);
      await rejected(worker,"UPDATE rockdev.protected_photos SET deleted_at=clock_timestamp() WHERE id=$1",[completed.photoId],/permission denied/u);
    });
    checks.push("Drawpile completion rechecks current ancestry after the native call, retains orphan evidence and has no legacy Site read or direct media-write grants");
  } finally { await api.end(); await worker.end(); }
}
