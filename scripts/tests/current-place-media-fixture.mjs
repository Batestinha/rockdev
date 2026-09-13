import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, CATALOG_V2_FAMILY_CONTRACTS, CATALOG_PROPOSAL_V2_CONTRACT, CatalogProposalEnvelopeV2Schema, RockdevPlacePromotionSnapshotV2Schema } from "../../packages/contracts/src/index.ts";
import { RockdevPhotoService } from "../../services/api/src/rockdev/photo-service.ts";
import { RockdevDrawingExportService } from "../../services/api/src/rockdev/drawing-export-service.ts";
import { RockdevPromotionService } from "../../services/api/src/rockdev/promotion-service.ts";
import { HttpRockdbCatalogProposalBoundary } from "../../services/api/src/rockdev/catalog-proposal-boundary.ts";
import { RockdevCatalogEvidenceService } from "../../services/api/src/rockdev/catalog-evidence-service.ts";
import { DrawpileExportSourceProducer, PostgresDrawpileExportSourcePublicationDatabase } from "../../services/api/src/rockdev/drawpile-export-source-producer.ts";
import { DrawpileOutboxWorker } from "../../services/api/src/rockdev/drawpile-outbox-worker.ts";
import { DrawpileExportDatabase } from "../../services/drawpile-export-worker/src/database.ts";
import { MerginAttachmentDatabase } from "../../services/mergin-attachment-worker/src/database.ts";
import { MerginAttachmentWorker } from "../../services/mergin-attachment-worker/src/worker.ts";
import { RockdevOfflineFieldService } from "../../services/api/src/rockdev/offline-field-service.ts";
import { MerginOfflinePublisherService, MerginCeOfflinePublisherTransport } from "../../services/api/src/rockdev/mergin-offline-publisher.ts";
import { MerginReconciliationService } from "../../services/api/src/rockdev/mergin-reconciliation-service.ts";
import { nativeFixture } from "./current-place-command-reconciliation-fixture.mjs";
import { rejected, transaction } from "./current-place-workflows-fixture.mjs";

// Extend the existing place/PostgreSQL harness with its existing current Boulder.
// Gateways and the native companion are fakes; protocol/decoder acceptance stays
// in the existing native fixtures. This checks orchestration under runtime roles.
export async function verifyCurrentPlaceMedia(owner, fixture, checks, connect) {
  const api = await connect(), worker = await connect();
  let attachmentClient;
  const poolFor = (client) => ({ query: (...args) => client.query(...args),
    connect: async () => ({ query: (...args) => client.query(...args), release() {} }) });
  const pool = poolFor(api);
  const access = { check: async () => ({ allowed: true }) };
  const sha256 = "a".repeat(64), pixelSha256 = "b".repeat(64);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMQ1Y38D8IMMAYAM+YGaW/gw7sAAAAASUVORK5CYII=","base64");
  const calls = { upload: 0, finalize: 0, provision: 0, line: 0, contribution: 0 };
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
    async replayTopoContribution(request) {
      calls.contribution++;
      return {schemaVersion:1,status:"succeeded",commandTopic:request.commandTopic,
        idempotencyKey:request.idempotencyKey,payloadSha256:request.payloadSha256,
        contributionId:request.contributionId,drawingDocumentId:request.drawingDocumentId,
        drawpileSessionUlid:request.drawpileSessionUlid,lineId:request.lineId,actorUserId:request.actorUserId,
        recordingSha256:request.recordingSha256,layerName:request.layerName,drawpileLayerId:3,replayedMessageCount:1,
        verification:{serverRelease:"2.3.0",protocolVersion:"25.1",recordingDigestVerified:true,
          baseSessionAndResetMatched:true,laterLiveHistoryAccepted:true,brushMessagesOnly:true,
          contributionLayerImmutable:true,durableSynchronized:true}};
    },
  };
  const outbox = new DrawpileOutboxWorker(workerPool, agent, {
    authorizeRead: async (input) => ({ ...input, ...await gateway.authorizeRead(input) }),
  }, {authorizeRead:async input=>({...input,url:`https://media.example.test/recordings/${input.contributionId}`,
    expiresAt:new Date(Date.now()+120000).toISOString()})}, { workerInstanceId: "place-media-test", recoveryAfterSeconds: 300, maxAttempts: 8,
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
    let completed = await photos.completeUpload(fixture.actor,upload.uploadId,{});
    assert.equal((await photos.completeUpload(fixture.actor,upload.uploadId,{})).photoId,completed.photoId);
    assert.equal(calls.finalize,1);
    const media = await photos.listPlaceMedia(fixture.actor,fixture.boulder);
    assert.equal(media.boulders[0].photos[0].id,completed.photoId);
    assert.match((await photos.authorizePhotoRead(fixture.actor,completed.photoId)).url,/\/read\//u);
    checks.push("current Boulder photo upload/read completes under the API role and exact completion retries reuse the protected receipt");

    await owner.query(`UPDATE rockdev.development_place_containers SET lifecycle='DEVELOPMENT_ADVANCED',
      aggregate_revision=aggregate_revision+1 WHERE id=ANY($1::uuid[])`,[[fixture.region,fixture.area,fixture.sector]]);
    let submissions = 0, oversizedCancelled = false, capabilityChecks = 0;
    let capabilityMode = "valid";
    const browserCredential = { cookie: "topomare-session=isolated-curator-fixture", host: "rockdev.topomare.test",
      origin: "https://rockdev.topomare.test", csrf: "isolated-curator-csrf" };
    let catalogProposalId=randomUUID();
    const boundary = new HttpRockdbCatalogProposalBoundary("https://rockdb.topomare.test",1000,async (url,init) => {
      assert.equal(init.headers.authorization,undefined);
      for (const [name,value] of Object.entries(browserCredential)) assert.equal(init.headers[name === "csrf" ? "x-topomare-csrf" : name],value);
      assert.equal(init.redirect,"error");
      if (url === "https://rockdb.topomare.test/v2/catalog/capabilities") {
        capabilityChecks++;
        assert.equal(init.method,"GET");
        return Response.json({ schemaVersion: 2, contract: "topomare.rockdb.catalog-capabilities.v2", proposalContract: CATALOG_PROPOSAL_V2_CONTRACT,
          families: capabilityMode === "missing" ? [] : ["PLACE","PROBLEM","ROCKDEV_TOPO"].map(family => ({ family,
            contract: capabilityMode === "mismatch" ? "unknown-contract" : CATALOG_V2_FAMILY_CONTRACTS[family] })) });
      }
      assert.equal(url,"https://rockdb.topomare.test/v2/catalog/proposals");
      assert.equal(init.method,"POST");
      CatalogProposalEnvelopeV2Schema.parse(JSON.parse(init.body));
      submissions++;
      const payloadSha256=createHash("sha256").update(canonicalJson(JSON.parse(init.body))).digest("hex");
      if (submissions === 1) return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(65537)); },
        cancel() { oversizedCancelled=true; },
      }),{status:201,headers:{"content-type":"application/json"}});
      return new Response(JSON.stringify({id:catalogProposalId,state:"SUBMITTED",payloadSha256,created:false}),{
        status:201,headers:{"content-type":"application/json"}});
    });
    const promotion = new RockdevPromotionService(pool,access,boundary);
    const submit = (id,request) => promotion.submitPlaceSnapshot(fixture.actor,id,request,browserCredential);
    const seal = async (id) => promotion.createPlaceSnapshot(fixture.actor,{mutationId:randomUUID(),selectedPlaceId:id,
      expectedAggregateRevision:Number((await owner.query(`SELECT aggregate_revision FROM rockdev.development_place_containers WHERE id=$1
        UNION ALL SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1`,[id])).rows[0].aggregate_revision),visibility:"MEMBERS"});
    const rootSnapshot = await seal(fixture.region), staleSnapshot = await seal(fixture.boulder);
    assert.deepEqual(rootSnapshot.ancestorChain,[]);
    assert.equal(rootSnapshot.envelope.schemaVersion,2);
    const historical = structuredClone(rootSnapshot);
    historical.envelope.schemaVersion=1; delete historical.envelope.contract;
    assert.equal(RockdevPlacePromotionSnapshotV2Schema.parse(historical).envelope.schemaVersion,1);
    await transaction(api,null,async () => {
      await rejected(api,`INSERT INTO rockdev.place_promotion_snapshots_v2
        (id,mutation_id,selected_container_place_id,actor_user_id,request_sha256,selected_aggregate_revision,canonical_payload,snapshot_sha256)
        SELECT $2,$3,selected_container_place_id,actor_user_id,request_sha256,selected_aggregate_revision,
          jsonb_set(canonical_payload,'{envelope,schemaVersion}','1'),$4
        FROM rockdev.place_promotion_snapshots_v2 WHERE id=$1`,[rootSnapshot.snapshotId,randomUUID(),randomUUID(),"f".repeat(64)],/current Catalog proposal contract/u);
    });
    const sealedPhoto = rootSnapshot.media.photos.find(photo => photo.id === completed.photoId);
    assert.ok(sealedPhoto, "the Region seal retains the uploaded photo alongside earlier review evidence");
    assert.equal(rootSnapshot.media.exports.length,0);
    assert.equal((await promotion.readPlaceSnapshot(fixture.actor,rootSnapshot.snapshotId)).snapshotSha256,rootSnapshot.snapshotSha256);
    const submitRequest={mutationId:randomUUID(),expectedSnapshotSha256:rootSnapshot.snapshotSha256,
      expectedAggregateRevision:rootSnapshot.subtree[0].aggregateRevision};
    for (const mode of ["missing","mismatch"]) {
      capabilityMode=mode;
      await assert.rejects(submit(rootSnapshot.snapshotId,submitRequest),{code:"rockdb_unavailable"});
      assert.equal(submissions,0);
    }
    capabilityMode="valid";
    await assert.rejects(submit(rootSnapshot.snapshotId,submitRequest),{code:"rockdb_unavailable"});
    assert.equal(oversizedCancelled,true);
    const submitted = await submit(rootSnapshot.snapshotId,submitRequest);
    assert.equal(submitted.replayed,false);
    assert.equal((await api.query("SELECT rockdb_endpoint_version AS version FROM rockdev.place_catalog_submissions_v2 WHERE snapshot_id=$1",[rootSnapshot.snapshotId])).rows[0].version,"v2");
    await transaction(api,null,async () => {
      await rejected(api,`INSERT INTO rockdev.place_catalog_submissions_v2
        (id,snapshot_id,request_id,proposal_id,request_sha256,response_sha256,rockdb_endpoint_version,submitted_by)
        SELECT $2,snapshot_id,$3,$4,request_sha256,response_sha256,'v1',submitted_by
        FROM rockdev.place_catalog_submissions_v2 WHERE snapshot_id=$1`,[rootSnapshot.snapshotId,randomUUID(),randomUUID(),randomUUID()],/V2 endpoint/u);
    });
    assert.equal((await submit(rootSnapshot.snapshotId,{...submitRequest,mutationId:randomUUID()})).catalogProposalId,submitted.catalogProposalId);
    await assert.rejects(submit(staleSnapshot.snapshotId,{mutationId:submitRequest.mutationId,
      expectedSnapshotSha256:staleSnapshot.snapshotSha256,expectedAggregateRevision:staleSnapshot.subtree[0].aggregateRevision}),{code:"idempotency_conflict"});
    await photos.deletePhoto({photoId:completed.photoId,actorUserId:fixture.actor,reason:"Fixture retained snapshot reference"});
    assert.equal((await api.query("SELECT rockdev.media_blob_is_purgeable($1) AS purgeable",[sealedPhoto.blobId])).rows[0].purgeable,false);
    assert.equal((await submit(rootSnapshot.snapshotId,submitRequest)).catalogProposalId,submitted.catalogProposalId);
    await assert.rejects(submit(staleSnapshot.snapshotId,{mutationId:randomUUID(),
      expectedSnapshotSha256:staleSnapshot.snapshotSha256,expectedAggregateRevision:staleSnapshot.subtree[0].aggregateRevision}),{code:"snapshot_review_mismatch"});
    assert.equal(submissions,2);
    assert.equal(capabilityChecks,4);
    await transaction(api,null,async () => {
      await rejected(api,"UPDATE rockdev.place_promotion_snapshot_photos_v2 SET evidence='{}' WHERE snapshot_id=$1",[rootSnapshot.snapshotId],/permission denied|immutable/u);
      await rejected(api,`INSERT INTO rockdev.place_promotion_snapshot_photos_v2(snapshot_id,photo_id,blob_id,evidence)
        VALUES ($1,$2,$3,'{}')`,[rootSnapshot.snapshotId,completed.photoId,sealedPhoto.blobId],/does not match/u);
    });
    assert.equal((await api.query("SELECT count(*)::integer AS count FROM rockdev.catalog_evidence_snapshots WHERE proposal_id=$1",[submitted.catalogProposalId])).rows[0].count,1);
    await owner.query(`UPDATE rockdev.development_place_containers SET lifecycle='SCOUTED',
      aggregate_revision=aggregate_revision+1 WHERE id=ANY($1::uuid[])`,[[fixture.region,fixture.area,fixture.sector]]);
    checks.push("V2 Region/Boulder seals negotiate exact capabilities with original browser credentials, reject new V1 writes, retain photo pins and exact receipts, and block stale submissions");
    const currentUpload = await photos.createUploadIntent(fixture.actor,fixture.boulder,uploadRequest());
    completed = await photos.completeUpload(fixture.actor,currentUpload.uploadId,{});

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

    const offline = new RockdevOfflineFieldService(pool,access);
    await offline.createPlaceAssignment(fixture.actor,{assignmentId:randomUUID(),placeId:fixture.boulder,actorUserId:fixture.actor});
    const basis=(await owner.query(`SELECT source_feature_id,aggregate_revision,geometry_revision,
      (SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$2) AS project_version
      FROM rockdev.boulders WHERE id=$1`,[fixture.boulder,fixture.project])).rows[0];
    const recording=Buffer.from("isolated native contribution recording"),recordingId=randomUUID(),contributionId=randomUUID();
    const batch={schemaVersion:3,contract:"topomare.rockdev.offline-sync.v3",batchId:randomUUID(),deviceId:randomUUID(),sequence:1,
      projectId:fixture.project,baseProjectVersion:Number(basis.project_version),createdAt:new Date().toISOString(),submissionState:"NEVER_ATTEMPTED",
      operations:[{kind:"TOPO_CONTRIBUTION",operationId:randomUUID(),contributionId,
        place:{referenceKind:"ASSIGNED_PLACE",placeId:fixture.boulder,sourceFeatureId:basis.source_feature_id,
          expectedAggregateRevision:Number(basis.aggregate_revision),expectedGeometryRevision:Number(basis.geometry_revision)},
        drawingDocumentId:topo.drawingDocumentId,lineId:line.lineId,recordingObjectId:recordingId,
        baseSessionUlid:"01j5a7b8c9d0e1f2g3h4jkmnpq",baseResetStartId:1,baseHistoryPosition:0,
        backgroundPixelSha256:pixelSha256,recordedAt:new Date().toISOString()}],
      objects:[{objectId:recordingId,kind:"DRAWPILE_RECORDING",relativePath:`recordings/${recordingId}.dprec`,
        sha256:createHash("sha256").update(recording).digest("hex"),byteSize:recording.length,mimeType:"application/x-drawpile-recording"}]};
    assert.equal((await offline.submitBatchV3(fixture.actor,batch)).stage,"QUEUED");
    await offline.uploadObject(fixture.actor,batch.batchId,recordingId,recording);
    const photoFeatureId=randomUUID(),photoObjectId=randomUUID();
    const native=await nativeFixture(owner,{...fixture,command:{expected_source_project_version:batch.baseProjectVersion}},
      {dropFinish:true,nativeChangeset:[{table:"photo_submissions",type:"insert",
        changes:[{column:1,name:"id",type:"text",new:photoFeatureId}]}]});
    await worker.query("SET ROLE rockdev_mergin_worker");
    const publisher=new MerginOfflinePublisherService(poolFor(worker),{lease:async()=>({login:fixture.username,
      password:"isolated-offline-credential",expiresAt:new Date(Date.now()+120000).toISOString()})},
      new MerginCeOfflinePublisherTransport("https://native.example.test",1000,native.fetch));
    assert.equal((await publisher.runOnce()).status,"RETRY");
    assert.equal((await offline.status(fixture.actor,batch.batchId)).stage,"PUBLISHING");
    assert.equal((await publisher.runOnce()).status,"IDLE");
    assert.equal(native.state.pushes,1);
    const reconciler=new MerginReconciliationService(poolFor(worker),native.adapter);
    assert.equal((await reconciler.reconcileNext(fixture.project)).status,"APPLIED");
    assert.deepEqual(native.versions.get(native.state.head).metadata.changes.updated,[]);
    assert.equal(native.state.requests.some(request=>request.path.startsWith("/v1/resource/changesets/")),false);
    assert.equal((await offline.status(fixture.actor,batch.batchId)).stage,"APPLIED");
    assert.equal((await owner.query("SELECT count(*)::integer AS count FROM rockdev.offline_sync_receipts_v3 WHERE batch_id=$1",[batch.batchId])).rows[0].count,1);
    await worker.query("SET ROLE rockdev_drawpile_worker");
    assert.equal((await outbox.runOnce()).status,"SUCCEEDED");
    assert.equal(calls.contribution,1);
    assert.equal((await owner.query("SELECT state FROM rockdev.topo_line_contributions WHERE id=$1",[contributionId])).rows[0].state,"APPLIED");
    const [contributionSql,contributionParams]=completions.at(-1);
    assert.equal((await worker.query(contributionSql,contributionParams)).rows[0].completion_outcome,"STALE");
    checks.push("sync-v3 topo recording recovers a lost native finish response through exact-marker intake and attributed Drawpile completion with one publication and terminal receipt");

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
    assert.equal((await photos.completeUpload(fixture.actor,currentUpload.uploadId,{})).photoId,completed.photoId);
    await setLifecycle("SCOUTED");
    const exported = await exports.request(fixture.actor,topo.drawingDocumentId,{});
    assert.equal(exported.state,"QUEUED");
    await setLifecycle("ARCHIVED");
    assert.equal((await exports.request(fixture.actor,topo.drawingDocumentId,{})).exportJobId,exported.exportJobId);
    await assert.rejects(photos.createUploadIntent(fixture.actor,fixture.boulder,uploadRequest()),{code:"boulder_unavailable"});
    await setLifecycle("SCOUTED");
    checks.push("ancestry locks serialize media admission with lifecycle changes; blocked retries make no gateway calls and retained export receipts remain readable");

    // Run the existing export database adapter with a fake native result, then
    // the real source producer and evidence provider under their runtime roles.
    await worker.query("SET ROLE rockdev_drawpile_export_worker");
    const exportDatabase = new DrawpileExportDatabase(poolFor(worker),"place-media-test",300);
    await exportDatabase.assertAccessBoundary();
    const freeze = await exportDatabase.claimFreeze();
    assert.equal(freeze.export_job_id,exported.exportJobId);
    assert.deepEqual(freeze.freeze_contract.contributionMappings.map(row=>row.contributionId),[contributionId]);
    const digest = (value) => createHash("sha256").update(value).digest("hex");
    const jsonDigest = (value) => digest(canonicalJson(value));
    const cut = {sessionUlid:freeze.drawpile_session_ulid,exportNonce:sha256,
      recordingFileName:`.topomare-export-${freeze.drawpile_session_ulid}-${sha256}.dprec`,
      recordingByteSize:4096,recordingSha256:digest("fixture native recording"),policyBindingSha256:pixelSha256,
      resetStartId:1,firstHistoryPosition:0,historyPosition:27,sealedAt:new Date().toISOString()};
    await exportDatabase.recordFreeze(freeze.claim_token,cut);
    await exportDatabase.recordFreeze(freeze.claim_token,cut);
    assert.deepEqual((await owner.query(`SELECT cut_assignment_claim_token,cut_assignment_execution_key
      FROM rockdev.drawing_export_jobs WHERE id=$1`,[exported.exportJobId])).rows[0],
      {cut_assignment_claim_token:freeze.claim_token,cut_assignment_execution_key:null});
    await transaction(owner,null,async () => {
      await rejected(owner,"UPDATE rockdev.drawing_export_jobs SET cut_assignment_claim_token=$2 WHERE id=$1",
        [exported.exportJobId,randomUUID()],/immutable/u);
    });
    const verification = await exportDatabase.claimVerification();
    const manifest = {historyIndex:{sessionUlid:cut.sessionUlid,resetStartId:cut.resetStartId,
      firstHistoryPosition:cut.firstHistoryPosition,historyPosition:cut.historyPosition},
      rawHistorySha256:cut.recordingSha256,filteredHistorySha256:digest("fixture filtered recording"),
      backgroundPixelSha256:pixelSha256};
    const bundle = {id:verification.drawing_export_bundle_id,manifest,manifestSha256:jsonDigest(manifest),
      bundleSha256:jsonDigest({manifest,document:topo.drawingDocumentId}),backgroundBlobSha256:sha256,
      backgroundPixelSha256:pixelSha256,replayedBackgroundPixelSha256:pixelSha256,
      rawHistorySha256:cut.recordingSha256,filteredHistorySha256:manifest.filteredHistorySha256,
      deniedMessageCount:0,deniedMessageAuditSha256:digest("fixture denied audit"),annotationMessageCount:0,
      operatorPutImageCount:1,untrustedPutImageCount:0,photoDrawpileLayerId:1,photoLayerBottomVerified:true,
      activeLineMappingVerified:true,routeBrushPolicyVerified:true,caughtUpIndexEchoVerified:true,
      observedAdminDescriptionSha256:verification.expected_admin_description_sha256,
      rawRecordingSealSha256:cut.recordingSha256,rawRecordingSealedAt:cut.sealedAt,
      replayToolDigestSha256:sha256,protocolDigestSha256:sha256,aclVerified:true,replayVerified:true,
      verifierServiceId:"isolated-fake-native",verifierKeyId:"isolated-key",verificationSignature:"a".repeat(86),
      verifiedAt:new Date().toISOString()};
    // Reuse the tiny PNG from the existing source-producer/native fixtures.
    const signed = Buffer.from(canonicalJson({schemaVersion:1,manifest,manifestSha256:bundle.manifestSha256,
      verifierKeyId:bundle.verifierKeyId,verificationSignature:bundle.verificationSignature}));
    const artifacts = ["RAW_DPREC","ACL_FILTERED_DPREC","DENIED_MESSAGE_AUDIT","DPCS","ORA","PNG","SIGNED_MANIFEST"].map((kind) => {
      const bytes = kind === "PNG" ? png : kind === "SIGNED_MANIFEST" ? signed : Buffer.from(`fixture ${kind}`);
      const sha = kind === "RAW_DPREC" ? bundle.rawHistorySha256 : kind === "ACL_FILTERED_DPREC" ? bundle.filteredHistorySha256
        : kind === "DENIED_MESSAGE_AUDIT" ? bundle.deniedMessageAuditSha256 : digest(bytes);
      return {id:randomUUID(),kind,object_key:`sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byte_size:bytes.length,
        mime_type:kind === "PNG" ? "image/png" : kind === "SIGNED_MANIFEST" ? "application/json" : "application/octet-stream"};
    });
    assert.equal(await exportDatabase.completeVerification(verification.claim_token,bundle,artifacts),bundle.id);
    assert.equal(await exportDatabase.completeVerification(verification.claim_token,bundle,artifacts),bundle.id);
    const publication = await exportDatabase.claimPublication();
    await assert.rejects(exportDatabase.completePublication(publication.claim_token),/receipt is not bound/u);
    await owner.query(`UPDATE rockdev.development_place_containers SET lifecycle='DEVELOPMENT_ADVANCED',
      aggregate_revision=aggregate_revision+1 WHERE id=ANY($1::uuid[])`,[[fixture.region,fixture.area,fixture.sector]]);
    await assert.rejects(seal(fixture.boulder),{code:"snapshot_not_ready"});
    let sourceReceipt, sourceWrites=0;
    const producer = new DrawpileExportSourceProducer(new PostgresDrawpileExportSourcePublicationDatabase(pool),{
      reconcile:async () => sourceReceipt,
      publish:async (request,bytes) => {
        sourceWrites++; assert.deepEqual(bytes,png);
        const body={schemaVersion:1,authority:"DRAWPILE_EXPORT_WRITE",requestId:request.requestId,
          requestSha256:jsonDigest(request),sourceBindingSha256:jsonDigest(request.sourceBinding),
          object:{schemaVersion:1,objectKey:publication.object_key,sha256:digest(png),byteSize:png.length,
            mimeType:"image/png",width:2,height:2,canonicalPixelSha256:pixelSha256,pixelDecoderSha256:sha256,
            verifiedAt:new Date().toISOString()}};
        sourceReceipt={...body,receiptSha256:jsonDigest(body)};
        return sourceReceipt;
      },
    });
    await producer.publish(publication.export_artifact_id,png);
    await producer.publish(publication.export_artifact_id,png);
    assert.equal(sourceWrites,1);
    await exportDatabase.completePublication(publication.claim_token);
    const topoSnapshot=await seal(fixture.boulder);
    assert.equal(topoSnapshot.media.exports[0].id,bundle.id);
    catalogProposalId=randomUUID();
    await submit(topoSnapshot.snapshotId,{mutationId:randomUUID(),expectedSnapshotSha256:topoSnapshot.snapshotSha256,
      expectedAggregateRevision:topoSnapshot.subtree[0].aggregateRevision});
    const topoChange=topoSnapshot.envelope.changes.find((change)=>change.entityKind==="TOPO");
    const evidenceRequest={schemaVersion:1,contract:"topomare.rockdev.catalog-evidence.v1",requestId:randomUUID(),
      proposalId:catalogProposalId,proposalPayloadSha256:jsonDigest(topoSnapshot.envelope),
      importRequest:{schemaVersion:1,idempotencyKey:randomUUID(),topos:[{localRef:topoChange.localRef,
        photoRightsStatement:"Isolated fixture photo permission",exportRightsStatement:"Isolated fixture export permission"}]}};
    assert.equal(topoSnapshot.envelope.changes.find(change=>change.entityKind==="TOPO").origin,"ROCKDEV_DRAWPILE");
    const evidenceService=new RockdevCatalogEvidenceService(pool);
    const evidence=await evidenceService.load(catalogProposalId,evidenceRequest);
    assert.equal(evidence.topos[0].sourceSnapshotId,topoSnapshot.snapshotId);
    assert.equal(evidence.topos[0].photoSource.protectedPhotoId,completed.photoId);
    assert.equal(evidence.topos[0].exportSource.exportArtifactId,publication.export_artifact_id);
    assert.deepEqual(evidence.topos[0].lines.map((row)=>row.rockdevLineId),[line.lineId]);
    assert.equal(evidence.topos[0].lineMappingSha256,(await api.query(
      "SELECT rockdev.drawpile_export_line_mapping_sha256($1) AS digest",[bundle.id])).rows[0].digest);
    await assert.rejects(evidenceService.load(catalogProposalId,{...evidenceRequest,proposalPayloadSha256:sha256}),{code:"conflict"});
    await owner.query(`UPDATE rockdev.development_place_containers SET lifecycle='SCOUTED',
      aggregate_revision=aggregate_revision+1 WHERE id=ANY($1::uuid[])`,[[fixture.region,fixture.area,fixture.sector]]);
    await worker.query("SET ROLE rockdev_drawpile_worker");
    checks.push("current topo export requires a durable PNG source receipt; current promotion pins and provider evidence preserve its exact photo, artifact and semantic line mapping");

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

    const photoBatch={...batch,batchId:randomUUID(),sequence:2,baseProjectVersion:native.state.head,
      operations:[{kind:"BOULDER_PHOTO_SUBMISSION",operationId:randomUUID(),featureId:photoFeatureId,
        boulder:batch.operations[0].place,objectId:photoObjectId,capturedAt:new Date().toISOString(),width:2,height:2}],
      objects:[{objectId:photoObjectId,kind:"PHOTO",relativePath:`photos/${photoObjectId}.png`,
        sha256:createHash("sha256").update(png).digest("hex"),byteSize:png.length,mimeType:"image/png"}]};
    assert.equal((await offline.submitBatchV3(fixture.actor,photoBatch)).stage,"QUEUED");
    await offline.uploadObject(fixture.actor,photoBatch.batchId,photoObjectId,png);
    await worker.query("SET ROLE rockdev_mergin_worker");
    assert.equal((await publisher.runOnce()).status,"PUBLISHED");
    const imported=await reconciler.reconcileNext(fixture.project);
    assert.equal(imported.status,"APPLIED");assert.equal(imported.appliedCount,1);
    const importedPhoto=(await owner.query(`SELECT id,boulder_id,submitted_sha256,source_version
      FROM rockdev.photo_submissions WHERE source_project_id=$1 AND source_feature_id=$2`,[fixture.project,photoFeatureId])).rows[0];
    assert.equal(importedPhoto.boulder_id,fixture.boulder);
    assert.equal(importedPhoto.submitted_sha256,photoBatch.objects[0].sha256);
    assert.equal((await offline.status(fixture.actor,photoBatch.batchId)).stage,"APPLIED");
    assert.equal((await publisher.runOnce()).status,"IDLE");
    assert.equal((await reconciler.reconcileNext(fixture.project)).status,"UP_TO_DATE");
    assert.equal(native.state.pushes,2);
    checks.push("sync-v3 photo bytes publish through the current GeoPackage and reconcile to the assigned Boulder under the Mergin worker role without duplicate publication or intake");

    // Reuse the verified current native version to check a later source edit.
    // Blocking the same Boulder must quarantine an update, including unchanged
    // target references, without turning the database trigger into a stuck cursor.
    const photoVersion=await native.adapter.readFinalVersion({id:fixture.project,providerNamespace:"workflow-test",
      upstreamProjectId:fixture.upstream,projectPath:"topomare/rockdev-field-v2",fieldSchemaVersion:"rockdev-field-v2",
      nextVersion:native.state.head});
    const blockedVersion={...photoVersion,projectVersion:native.state.head+1,publicationMarkers:[]};
    blockedVersion.canonicalPayload=canonicalJson({...JSON.parse(photoVersion.canonicalPayload),
      projectVersion:blockedVersion.projectVersion,publicationMarkers:[]});
    blockedVersion.changesetSha256=createHash("sha256").update(blockedVersion.canonicalPayload).digest("hex");
    await setLifecycle("BUSTED");
    const blocked=await new MerginReconciliationService(poolFor(worker),{readFinalVersion:async()=>blockedVersion})
      .reconcileNext(fixture.project);
    assert.equal(blocked.status,"APPLIED_WITH_QUARANTINE");assert.equal(blocked.appliedCount,0);
    assert.equal((await owner.query("SELECT reason_code FROM rockdev.quarantined_changes WHERE intake_batch_id=$1",[blocked.batchId])).rows[0].reason_code,"boulder_unavailable");
    assert.equal((await owner.query("SELECT source_version FROM rockdev.photo_submissions WHERE id=$1",[importedPhoto.id])).rows[0].source_version,importedPhoto.source_version);
    await setLifecycle("DEVELOPMENT_ADVANCED");
    await worker.query("SET ROLE rockdev_drawpile_worker");
    checks.push("a photo source update under newly blocked current ancestry is retained in quarantine and advances intake without changing accepted media");

    attachmentClient=await connect("rockdev_mergin_attachment_worker");
    const attachments=new MerginAttachmentDatabase(poolFor(attachmentClient));
    await attachments.assertAccessBoundary();
    let attachmentReceipt,attachmentWrites=0,attachmentPromotions=0;
    const attachmentWorker=new MerginAttachmentWorker(attachments,native.reader,{
      reconcileSourceReceipt:async()=>attachmentReceipt,
      publish:async(request,bytes,derived)=>{
        assert.deepEqual(bytes,png);attachmentWrites++;
        const body={schemaVersion:1,authority:"MERGIN_IMPORT",requestId:request.requestId,
          requestSha256:jsonDigest(request),sourceBindingSha256:jsonDigest(request.sourceBinding),
          object:{schemaVersion:1,objectKey:`sha256/${derived.observedSha256.slice(0,2)}/${derived.observedSha256}`,
            sha256:derived.observedSha256,byteSize:derived.observedByteSize,mimeType:derived.mimeType,
            width:derived.width,height:derived.height,canonicalPixelSha256:derived.canonicalPixelSha256,
            pixelDecoderSha256:derived.pixelDecoderSha256,verifiedAt:new Date().toISOString()}};
        attachmentReceipt={...body,receiptSha256:jsonDigest(body)};
        return {request,receipt:attachmentReceipt};
      },
      promote:async(intent,source)=>{
        attachmentPromotions++;
        const body={schemaVersion:1,authority:"MERGIN_PROTECTED_PROMOTION",outcome:"PROMOTED",requestId:intent.requestId,
          promotionIntentSha256:jsonDigest(intent),sourceRequestSha256:intent.sourceRequestSha256,
          sourceBindingSha256:intent.sourceBindingSha256,sourceReceiptSha256:intent.sourceReceiptSha256,object:source.object};
        return {...body,receiptSha256:jsonDigest(body)};
      },
    },{workerInstanceId:"current-attachment-test",leaseSeconds:300,maximumPixels:100});
    assert.equal(await attachmentWorker.runOnce(),true);
    const attachment=(await owner.query(`SELECT id,state,last_result_lease_token FROM rockdev.mergin_attachment_imports
      WHERE photo_submission_id=$1`,[importedPhoto.id])).rows[0];
    assert.equal(attachment.state,"COMPLETED");
    await attachments.resolve({importId:attachment.id,leaseToken:attachment.last_result_lease_token});
    assert.equal(await attachmentWorker.runOnce(),false);
    assert.equal(attachmentWrites,1);assert.equal(attachmentPromotions,1);
    const protectedImport=(await owner.query(`SELECT photo.id,blob.sha256 FROM rockdev.protected_photos photo
      JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id WHERE photo.submission_id=$1`,[importedPhoto.id])).rows[0];
    assert.equal(protectedImport.sha256,photoBatch.objects[0].sha256);
    assert.match((await photos.authorizePhotoRead(fixture.actor,protectedImport.id)).url,/\/read\//u);
    checks.push("current Mergin photo import reads its immutable native bytes, decodes the PNG and binds source/protected receipts under the restricted attachment role; completion replay preserves one protected photo");
  } finally { await attachmentClient?.end(); await api.end(); await worker.end(); }
}
