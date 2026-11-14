import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { DrawpileOutboxWorker } from "../src/rockdev/drawpile-outbox-worker.js";
import { DrawpileSessionRetirementWorker } from "../src/rockdev/drawpile-session-retirement-worker.js";
import { RockdevPhotoService, type RockdevMediaGateway } from "../src/rockdev/photo-service.js";
import type { DatabasePool } from "../src/database.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

const file = process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const sessions = ["01j5a7b8c9d0e1f2g3h4jkmnp0", "01j5a7b8c9d0e1f2g3h4jkmnp1"];

async function provisionedDrawing(owner: PoolClient, pool: DatabasePool, actor: string, boulder: string, index: number) {
  const sha = String(index + 1).repeat(64), pixel = String(index + 3).repeat(64);
  const gateway: RockdevMediaGateway = {
    authorizeUpload: async () => ({ uploadUrl: "https://media.example/upload", uploadMethod: "PUT", requiredHeaders: {} }),
    finalizeUpload: async () => ({ objectKey: `sha256/${sha.slice(0, 2)}/${sha}`, sha256: sha, byteSize: 2048,
      mimeType: "image/jpeg", width: 100, height: 100, canonicalPixelSha256: pixel,
      pixelDecoderSha256: "c".repeat(64), verifiedAt: new Date().toISOString() }),
    authorizeRead: async () => ({ url: "https://media.example/photo", expiresAt: new Date(Date.now() + 60000).toISOString() }),
  };
  const service = new RockdevPhotoService(pool, { check: async () => ({ allowed: true }) } as never, gateway);
  await owner.query("SET LOCAL ROLE rockdev_api");
  const upload = await service.createUploadIntent(actor, boulder, { mutationId: randomUUID(), fileName: `f${index}.jpg`,
    byteSize: 2048, mimeType: "image/jpeg", sha256: sha, width: 100, height: 100, capturedAt: new Date().toISOString() });
  const photo = await service.completeUpload(actor, upload.uploadId, {});
  const drawing = await service.startTopo(actor, photo.photoId, { expectedBackgroundPixelSha256: pixel });
  await owner.query("RESET ROLE");
  const agent = {
    provisionDocument: async (r: any) => ({ schemaVersion: 1, status: "succeeded", commandTopic: r.commandTopic,
      idempotencyKey: r.idempotencyKey, payloadSha256: r.payloadSha256, drawingDocumentId: r.drawingDocumentId,
      sessionAlias: r.bootstrapContract.sessionAlias, drawpileSessionUlid: sessions[index], photoLayerId: 1,
      bootstrapContractSha256: r.bootstrapContractSha256, backgroundBlobSha256: r.bootstrapContract.backgroundBlobSha256,
      backgroundPixelSha256: r.bootstrapContract.backgroundPixelSha256,
      adminDescriptionSha256: r.bootstrapContract.adminDescriptionSha256, resetThreshold: 0,
      verification: { serverRelease: "2.3.0", protocolVersion: "25.1", sessionHosted: true, photoLayerName: "PHOTO",
        photoLayerBottom: true, photoLayerLocked: true, photoLayerWritePolicy: "OPERATOR_ONLY",
        routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY", automaticHistoryReset: false } }),
  };
  const media = { authorizeRead: async (r: any) => ({ ...r, url: "https://media.example/read",
    expiresAt: new Date(Date.now() + 120000).toISOString() }) };
  const worker = new DrawpileOutboxWorker(pool as never, agent as never, media, {} as never, {
    workerInstanceId: "retire-test", recoveryAfterSeconds: 30, maxAttempts: 3, retryBaseSeconds: 1, retryMaxSeconds: 10,
    minimumReadAuthorizationLifetimeMs: 5000 });
  expect(await worker.runOnce()).toMatchObject({ status: "SUCCEEDED", commandTopic: "drawpile.document.provision" });
  const submission = (await owner.query("SELECT submission_id FROM rockdev.protected_photos WHERE id=$1",
    [photo.photoId])).rows[0].submission_id as string;
  return { photoId: photo.photoId, drawingId: drawing.drawingDocumentId, submissionId: submission, session: sessions[index]! };
}

async function boulderFixture(owner: PoolClient, actor: string, name: string): Promise<string> {
  const boulder = randomUUID();
  await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
    position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,$3,'DIRECT',$2,2,
    ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER')`, [boulder, actor, name]);
  return boulder;
}

// A stored revision of the drawing (what the revision worker records once the producer has kept its raw recording).
async function storeRevision(owner: PoolClient, drawing: string, session: string, requestedAt = "now") {
  const digest = createHash("sha256").update(randomUUID()).digest("hex");
  await owner.query(`INSERT INTO rockdev.drawing_revisions(drawing_document_id,revision_number,cut_session_ulid,cut_reset_start_id,
    cut_history_position,recording_prefix_sha256,snapshot_sha256,active_line_mapping,metadata_revision,rendered_object_key,
    rendered_png_sha256,rendered_png_byte_size,verification_result,verified,requested_at,verified_at)
    SELECT $1,coalesce(max(revision_number),0)+1,$2,0,coalesce(max(revision_number),0)+1,$3,$3,'[]'::jsonb,1,$4,$3,2048,'{}'::jsonb,
      true,CASE WHEN $5='now' THEN clock_timestamp() ELSE $5::timestamptz END,clock_timestamp()
    FROM rockdev.drawing_revisions WHERE drawing_document_id=$1`, [drawing, session, digest, `sha256/${digest.slice(0, 2)}/${digest}`, requestedAt]);
}

const retirementRow = (owner: PoolClient, drawing: string) => owner.query(
  `SELECT state, origin, archive_reason, attempt, deferrals, last_blocker, payload, payload_sha256, session_present
   FROM rockdev.drawpile_session_retirements WHERE drawing_document_id=$1`, [drawing]).then((result) => result.rows[0]);

const retireReceipt = (claim: any, sessionPresent: boolean) => ({ schemaVersion: 1, status: "succeeded",
  commandTopic: "drawpile.document.retire", idempotencyKey: claim.idempotencyKey, payloadSha256: claim.payloadSha256,
  drawingDocumentId: claim.drawingDocumentId, drawpileSessionUlid: claim.drawpileSessionUlid,
  sessionAlias: "topo-0000000000000000001", sessionPresent,
  verification: { serverRelease: "2.3.0", protocolVersion: "25.1", terminationMethod: "WEB_ADMIN_DELETE_SESSION",
    serverArchiveMode: false, editorsConnected: false, sessionAbsentAfterRetire: true } });

describe.skipIf(!file)("Drawpile session retirement against PostgreSQL (migration 399)", () => {
  it("retires only archived drawings once every revision is delivered and keeps the drawing history", async () => {
    await discoveryDatabaseFixture(file!, async (owner, pool) => {
      const actor = randomUUID(), sha = "a".repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-retire-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)", [sha, actor]);
      const boulder = await boulderFixture(owner, actor, "Retire fixture boulder");
      const other = await boulderFixture(owner, actor, "Other fixture boulder");
      const first = await provisionedDrawing(owner, pool, actor, boulder, 0);
      const status = async (drawing: string) => (await owner.query(
        "SELECT archive_reason, blocked_reason FROM rockdev.drawpile_session_retirement_status($1)", [drawing])).rows[0];

      // Active photo: never eligible, nothing issued.
      expect(await status(first.drawingId)).toEqual({ archive_reason: null, blocked_reason: "PHOTO_ACTIVE" });
      // Moving an active photo to another boulder is not archival.
      await owner.query("UPDATE rockdev.photo_submissions SET boulder_id=$2 WHERE id=$1", [first.submissionId, other]);
      expect(await retirementRow(owner, first.drawingId)).toBeUndefined();
      expect(await status(first.drawingId)).toEqual({ archive_reason: null, blocked_reason: "PHOTO_ACTIVE" });
      await owner.query("UPDATE rockdev.photo_submissions SET boulder_id=$2 WHERE id=$1", [first.submissionId, boulder]);
      expect(await retirementRow(owner, first.drawingId)).toBeUndefined();
      // A replacement photo being redrawn is working media.
      await owner.query("SAVEPOINT pending_replacement");
      await owner.query("UPDATE rockdev.protected_photos SET publication_state='PENDING_REPLACEMENT' WHERE id=$1", [first.photoId]);
      expect(await status(first.drawingId)).toEqual({ archive_reason: null, blocked_reason: "PHOTO_ACTIVE" });
      expect(await retirementRow(owner, first.drawingId)).toBeUndefined();
      await owner.query("ROLLBACK TO SAVEPOINT pending_replacement");

      // A second photo archived before this policy existed is backlog.
      const second = await provisionedDrawing(owner, pool, actor, boulder, 1);
      await owner.query("ALTER TABLE rockdev.photo_submissions DISABLE TRIGGER drawpile_retire_on_submission_archive");
      await owner.query("UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,archive_reason='Replaced by a newer photo' WHERE id=$1",
        [second.submissionId, actor]);
      await owner.query("ALTER TABLE rockdev.photo_submissions ENABLE TRIGGER drawpile_retire_on_submission_archive");
      await storeRevision(owner, second.drawingId, second.session);
      const plan = async (apply: boolean, rows: number) => (await owner.query(
        "SELECT category, archive_reason, blocked_reason, sessions::int, recorded::int FROM rockdev.plan_drawpile_session_retirements($1,$2)",
        [apply, rows])).rows;
      const preview = await plan(false, 0);
      expect(preview).toContainEqual({ category: "KEEP_ACTIVE_PHOTO", archive_reason: null, blocked_reason: "PHOTO_ACTIVE", sessions: 1, recorded: 0 });
      expect(preview).toContainEqual({ category: "RETIRE_NOW", archive_reason: "PHOTO_SUBMISSION_ARCHIVED", blocked_reason: null, sessions: 1, recorded: 0 });
      expect(await retirementRow(owner, second.drawingId)).toBeUndefined();
      expect((await plan(true, 10)).find((row) => row.category === "RETIRE_NOW")).toMatchObject({ sessions: 1, recorded: 1 });
      expect(await retirementRow(owner, second.drawingId)).toMatchObject({ state: "PENDING", origin: "BACKLOG_CLEANUP" });
      expect((await plan(true, 10)).find((row) => row.category === "ALREADY_PENDING")).toMatchObject({ sessions: 1, recorded: 0 });

      // Archiving the first photo issues its retirement with the agent's payload digest.
      await owner.query("UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,archive_reason='Replaced by a newer photo' WHERE id=$1",
        [first.submissionId, actor]);
      const issued = await retirementRow(owner, first.drawingId);
      const key = `drawpile-retire:${first.drawingId}`;
      expect(issued).toMatchObject({ state: "PENDING", origin: "ARCHIVAL", archive_reason: "PHOTO_SUBMISSION_ARCHIVED",
        payload: { drawingDocumentId: first.drawingId, drawpileSessionUlid: first.session, idempotencyKey: key } });
      const jsonbText = `{"idempotencyKey": "${key}", "drawingDocumentId": "${first.drawingId}", "drawpileSessionUlid": "${first.session}"}`;
      expect(issued.payload_sha256).toBe(createHash("sha256").update(jsonbText).digest("hex"));

      // An undelivered revision blocks retirement without spending an attempt.
      const revision = (await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload) VALUES('drawing.revision.reconcile',$1,
        jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,'reason','PRESENTATION_UPGRADED','idempotencyKey','retire-test:'||$1::text))
        RETURNING id`, [first.drawingId, actor])).rows[0].id;
      await owner.query("UPDATE rockdev.drawpile_session_retirements SET next_attempt_at=clock_timestamp()+interval '1 hour' WHERE drawing_document_id=$1", [second.drawingId]);
      const calls: unknown[] = [];
      const agent = { retireDocument: async (request: any) => { calls.push(request); return retireReceipt(request, true) as never; } };
      const retirements = new DrawpileSessionRetirementWorker(pool as never, agent, { workerInstanceId: "retire-test",
        recoveryAfterSeconds: 30, minimumIntervalSeconds: 0, maxAttempts: 3, retryBaseSeconds: 1, retryMaxSeconds: 10 });
      expect(await retirements.runOnce()).toEqual({ status: "IDLE" });
      expect(calls).toEqual([]);
      expect(await retirementRow(owner, first.drawingId)).toMatchObject({ state: "PENDING", attempt: 0, deferrals: 1,
        last_blocker: "REVISION_UNDELIVERED" });

      await owner.query("UPDATE rockdev.outbox SET delivered_at=clock_timestamp() WHERE id=$1", [revision]);
      await storeRevision(owner, first.drawingId, first.session);
      await owner.query("UPDATE rockdev.drawpile_session_retirements SET next_attempt_at=clock_timestamp() WHERE drawing_document_id=$1", [first.drawingId]);
      expect(await retirements.runOnce()).toMatchObject({ status: "RETIRED", drawingDocumentId: first.drawingId,
        drawpileSessionUlid: first.session, sessionPresent: true, attempt: 1 });
      expect(calls).toEqual([{ schemaVersion: 1, commandTopic: "drawpile.document.retire", idempotencyKey: key,
        payloadSha256: issued.payload_sha256, drawingDocumentId: first.drawingId, drawpileSessionUlid: first.session }]);
      expect(await retirementRow(owner, first.drawingId)).toMatchObject({ state: "RETIRED", session_present: true });
      expect((await owner.query(`SELECT count(*)::int n FROM rockdev.audit_events WHERE action='rockdev.drawpile.session_retired'
        AND target_id=$1`, [first.drawingId])).rows[0].n).toBe(1);
      // Never repeats: the retired row is final and the backlog row is not due yet.
      expect(await retirements.runOnce()).toEqual({ status: "IDLE" });
      expect(calls).toHaveLength(1);

      // Drawing history stays; only the live session is gone.
      expect((await owner.query("SELECT drawpile_session_ulid, state::text FROM rockdev.drawing_documents WHERE id=$1",
        [first.drawingId])).rows[0]).toEqual({ drawpile_session_ulid: first.session, state: "ACTIVE" });
      // Re-opening is refused clearly, and new previews settle instead of failing against a missing session.
      await owner.query("SAVEPOINT restore");
      await expect(owner.query("UPDATE rockdev.photo_submissions SET archived_at=NULL,archived_by=NULL,archive_reason=NULL WHERE id=$1",
        [first.submissionId])).rejects.toThrow(/drawpile_session_retired/u);
      await owner.query("ROLLBACK TO SAVEPOINT restore");
      const settled = (await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload) VALUES('drawing.revision.reconcile',$1,
        jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,'reason','PRESENTATION_UPGRADED','idempotencyKey','retire-test-2:'||$1::text))
        RETURNING delivered_at IS NOT NULL delivered, last_error`, [first.drawingId, actor])).rows[0];
      expect(settled).toEqual({ delivered: true, last_error: "drawpile_session_retired" });
      // A retired receipt is immutable.
      await owner.query("SAVEPOINT immutable");
      await expect(owner.query("UPDATE rockdev.drawpile_session_retirements SET state='PENDING' WHERE drawing_document_id=$1",
        [first.drawingId])).rejects.toThrow(/immutable/u);
      await owner.query("ROLLBACK TO SAVEPOINT immutable");
      const after = await plan(false, 0);
      expect(after).toContainEqual({ category: "ALREADY_RETIRED", archive_reason: "PHOTO_SUBMISSION_ARCHIVED", blocked_reason: null, sessions: 1, recorded: 0 });
    });
  }, 60000);

  it("waits out the restore window for an archived topo and cancels when it is restored first", async () => {
    await discoveryDatabaseFixture(file!, async (owner, pool) => {
      const actor = randomUUID(), sha = "a".repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-retire-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)", [sha, actor]);
      const boulder = await boulderFixture(owner, actor, "Restore fixture boulder");
      const drawing = await provisionedDrawing(owner, pool, actor, boulder, 0);
      await owner.query(`UPDATE rockdev.drawing_documents SET pre_archive_state=state,state='ARCHIVED',archived_at=clock_timestamp(),
        archived_by=$2,archive_reason='fixture',lifecycle_revision=lifecycle_revision+1 WHERE id=$1`, [drawing.drawingId, actor]);
      expect(await retirementRow(owner, drawing.drawingId)).toMatchObject({ state: "PENDING", archive_reason: "DRAWING_ARCHIVED" });
      const agent = { retireDocument: async (): Promise<never> => { throw new Error("must not retire inside the restore window"); } };
      const retirements = new DrawpileSessionRetirementWorker(pool as never, agent, { workerInstanceId: "retire-test",
        recoveryAfterSeconds: 30, minimumIntervalSeconds: 0, maxAttempts: 3, retryBaseSeconds: 1, retryMaxSeconds: 10 });
      expect(await retirements.runOnce()).toEqual({ status: "IDLE" });
      expect(await retirementRow(owner, drawing.drawingId)).toMatchObject({ state: "PENDING", last_blocker: "RESTORE_WINDOW", attempt: 0 });
      await owner.query(`UPDATE rockdev.drawing_documents SET state=pre_archive_state,pre_archive_state=NULL,archived_at=NULL,
        archived_by=NULL,archive_reason=NULL,restored_at=clock_timestamp(),lifecycle_revision=lifecycle_revision+1 WHERE id=$1`,
        [drawing.drawingId]);
      expect(await retirementRow(owner, drawing.drawingId)).toMatchObject({ state: "CANCELLED", last_blocker: "RESTORED" });
      await owner.query("UPDATE rockdev.drawpile_session_retirements SET next_attempt_at=clock_timestamp() WHERE drawing_document_id=$1", [drawing.drawingId]);
      expect(await retirements.runOnce()).toEqual({ status: "IDLE" });
      // A later, final archival (photo deletion) re-opens the same retirement.
      await owner.query("UPDATE rockdev.protected_photos SET deleted_at=clock_timestamp(),deleted_by=$2,deletion_reason='fixture' WHERE id=$1",
        [drawing.photoId, actor]);
      expect(await retirementRow(owner, drawing.drawingId)).toMatchObject({ state: "PENDING", archive_reason: "PHOTO_DELETED" });
    });
  }, 60000);

  it("saves the strokes before retiring: requests one capture revision, waits for it, and waits on a failed capture", async () => {
    await discoveryDatabaseFixture(file!, async (owner, pool) => {
      const actor = randomUUID(), sha = "a".repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-retire-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)", [sha, actor]);
      const boulder = await boulderFixture(owner, actor, "Capture fixture boulder");
      const drawing = await provisionedDrawing(owner, pool, actor, boulder, 0);
      await owner.query("UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,archive_reason='Replaced by a newer photo' WHERE id=$1",
        [drawing.submissionId, actor]);
      const calls: unknown[] = [];
      const agent = { retireDocument: async (request: any) => { calls.push(request); return retireReceipt(request, true) as never; } };
      const retirements = new DrawpileSessionRetirementWorker(pool as never, agent, { workerInstanceId: "retire-test",
        recoveryAfterSeconds: 30, minimumIntervalSeconds: 0, maxAttempts: 3, retryBaseSeconds: 1, retryMaxSeconds: 10 });
      const due = () => owner.query("UPDATE rockdev.drawpile_session_retirements SET next_attempt_at=clock_timestamp() WHERE drawing_document_id=$1", [drawing.drawingId]);
      const captures = async () => (await owner.query(`SELECT id, payload->>'idempotencyKey' key, payload->>'reason' reason
        FROM rockdev.outbox WHERE topic='drawing.revision.reconcile' AND aggregate_id=$1 AND payload->>'idempotencyKey' LIKE 'retirement-capture:%'
        ORDER BY id`, [drawing.drawingId])).rows;

      // No stored revision: the session's strokes exist nowhere else, so a capture is requested and nothing is retired.
      expect(await retirements.runOnce()).toEqual({ status: "IDLE" });
      expect(await retirementRow(owner, drawing.drawingId)).toMatchObject({ state: "PENDING", attempt: 0, last_blocker: "FINAL_REVISION_PENDING" });
      expect(await captures()).toMatchObject([{ key: `retirement-capture:${drawing.drawingId}:1`, reason: "LIFECYCLE_CHANGED" }]);
      expect((await owner.query(`SELECT count(*)::int n FROM rockdev.audit_events WHERE action='rockdev.drawpile.retirement_capture_requested'
        AND target_id=$1`, [drawing.drawingId])).rows[0].n).toBe(1);
      // While it is pending nothing more is requested.
      await due();
      expect(await retirements.runOnce()).toEqual({ status: "IDLE" });
      expect(await retirementRow(owner, drawing.drawingId)).toMatchObject({ last_blocker: "REVISION_UNDELIVERED" });
      expect(await captures()).toHaveLength(1);

      // A capture that ended without a revision blocks the retirement; it is not requested again.
      const [capture] = await captures();
      await owner.query(`UPDATE rockdev.outbox SET settled_at=clock_timestamp(),settlement='FAILED_TERMINAL',
        settlement_reason='fixture: export failed' WHERE id=$1`, [capture.id]);
      await due();
      expect(await retirements.runOnce()).toEqual({ status: "IDLE" });
      expect(await retirementRow(owner, drawing.drawingId)).toMatchObject({ state: "PENDING", last_blocker: "FINAL_REVISION_FAILED" });
      expect(await captures()).toHaveLength(1);

      // A revision from before the export store kept raw recordings does not count.
      await storeRevision(owner, drawing.drawingId, drawing.session, "2026-11-09T12:00:00Z");
      await due();
      expect(await retirements.runOnce()).toEqual({ status: "IDLE" });
      expect(calls).toEqual([]);

      // A stored revision requested after the last stroke lets the retirement proceed.
      await storeRevision(owner, drawing.drawingId, drawing.session);
      await due();
      expect(await retirements.runOnce()).toMatchObject({ status: "RETIRED", drawingDocumentId: drawing.drawingId });
      expect(calls).toHaveLength(1);
    });
  }, 60000);

  it("a stroke after the stored revision needs a new capture", async () => {
    await discoveryDatabaseFixture(file!, async (owner, pool) => {
      const actor = randomUUID(), sha = "a".repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-retire-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)", [sha, actor]);
      const boulder = await boulderFixture(owner, actor, "Late stroke fixture boulder");
      const drawing = await provisionedDrawing(owner, pool, actor, boulder, 0);
      await storeRevision(owner, drawing.drawingId, drawing.session);
      const captured = async () => (await owner.query("SELECT rockdev.drawpile_retirement_strokes_captured($1) ok", [drawing.drawingId])).rows[0].ok;
      expect(await captured()).toBe(true);
      // Provisioning draws no strokes; a route-layer command after that revision does.
      // (Fixture only: the row skips the payload checks that tie a real route layer to its line.)
      await owner.query("SET LOCAL session_replication_role = replica");
      const rename = randomUUID();
      await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload,delivered_at) VALUES('drawpile.route_layer.rename',$1,
        jsonb_build_object('drawingDocumentId',$1::uuid,'lineId',$2::uuid,'renameId',$2::uuid,'stableCode','R000001',
          'semanticLayerId',$2::uuid,'label','1','newLabel','2','layerName','R000001','newLayerName','R000001',
          'idempotencyKey','drawpile-rename:'||$2::text),clock_timestamp()+interval '1 minute')`, [drawing.drawingId, rename]);
      await owner.query("SET LOCAL session_replication_role = origin");
      expect(await captured()).toBe(false);
    });
  }, 60000);
});
