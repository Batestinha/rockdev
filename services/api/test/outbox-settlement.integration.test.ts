import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { ActivityQuerySchema } from "../src/activity-contract.js";
import { readRockdevActivity, resetSharedActivity } from "../src/activity-provider.js";
import type { DatabasePool } from "../src/database.js";
import { DrawingRevisionWorker } from "../src/rockdev/drawing-revision-worker.js";
import { DrawpileOutboxWorker } from "../src/rockdev/drawpile-outbox-worker.js";
import { assertDrawpileWorkerDatabaseContract } from "../src/rockdev/drawpile-worker-database-contract.js";
import { RockdevPhotoService, type RockdevMediaGateway } from "../src/rockdev/photo-service.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

const file = process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const sessions = ["01j5a7b8c9d0e1f2g3h4jkmnq0", "01j5a7b8c9d0e1f2g3h4jkmnq1", "01j5a7b8c9d0e1f2g3h4jkmnq2"];
const migration = new URL("../../../db/migrations/400_outbox_settlement.sql", import.meta.url);

const provisionReceipt = (index: number) => async (r: any) => ({ schemaVersion: 1, status: "succeeded",
  commandTopic: r.commandTopic, idempotencyKey: r.idempotencyKey, payloadSha256: r.payloadSha256,
  drawingDocumentId: r.drawingDocumentId, sessionAlias: r.bootstrapContract.sessionAlias,
  drawpileSessionUlid: sessions[index], photoLayerId: 1, bootstrapContractSha256: r.bootstrapContractSha256,
  backgroundBlobSha256: r.bootstrapContract.backgroundBlobSha256,
  backgroundPixelSha256: r.bootstrapContract.backgroundPixelSha256,
  adminDescriptionSha256: r.bootstrapContract.adminDescriptionSha256, resetThreshold: 0,
  verification: { serverRelease: "2.3.0", protocolVersion: "25.1", sessionHosted: true, photoLayerName: "PHOTO",
    photoLayerBottom: true, photoLayerLocked: true, photoLayerWritePolicy: "OPERATOR_ONLY",
    routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY", automaticHistoryReset: false } });

function drawpileWorker(pool: DatabasePool, provisionDocument: (r: any) => Promise<unknown>, maxAttempts = 3) {
  const media = { authorizeRead: async (r: any) => ({ ...r, url: "https://media.example/read",
    expiresAt: new Date(Date.now() + 120000).toISOString() }) };
  return new DrawpileOutboxWorker(pool as never, { provisionDocument } as never, media, {} as never, {
    workerInstanceId: "settle-test", recoveryAfterSeconds: 30, maxAttempts, retryBaseSeconds: 1, retryMaxSeconds: 10,
    minimumReadAuthorizationLifetimeMs: 5000 });
}

async function photoService(pool: DatabasePool, index: number) {
  const sha = String(index + 1).repeat(64), pixel = String(index + 3).repeat(64);
  const gateway: RockdevMediaGateway = {
    authorizeUpload: async () => ({ uploadUrl: "https://media.example/upload", uploadMethod: "PUT", requiredHeaders: {} }),
    finalizeUpload: async () => ({ objectKey: `sha256/${sha.slice(0, 2)}/${sha}`, sha256: sha, byteSize: 2048,
      mimeType: "image/jpeg", width: 100, height: 100, canonicalPixelSha256: pixel,
      pixelDecoderSha256: "c".repeat(64), verifiedAt: new Date().toISOString() }),
    authorizeRead: async () => ({ url: "https://media.example/photo", expiresAt: new Date(Date.now() + 60000).toISOString() }),
  };
  return { sha, pixel, service: new RockdevPhotoService(pool, { check: async () => ({ allowed: true }) } as never, gateway) };
}

/** A photo with a started topo whose provision command is still in the outbox. */
async function startedDrawing(owner: PoolClient, pool: DatabasePool, actor: string, boulder: string, index: number) {
  const { sha, pixel, service } = await photoService(pool, index);
  await owner.query("SET LOCAL ROLE rockdev_api");
  const upload = await service.createUploadIntent(actor, boulder, { mutationId: randomUUID(), fileName: `s${index}.jpg`,
    byteSize: 2048, mimeType: "image/jpeg", sha256: sha, width: 100, height: 100, capturedAt: new Date().toISOString() });
  const photo = await service.completeUpload(actor, upload.uploadId, {});
  const drawing = await service.startTopo(actor, photo.photoId, { expectedBackgroundPixelSha256: pixel });
  await owner.query("RESET ROLE");
  const submission = (await owner.query("SELECT submission_id FROM rockdev.protected_photos WHERE id=$1",
    [photo.photoId])).rows[0].submission_id as string;
  const outboxId = (await owner.query(`SELECT id::text FROM rockdev.outbox WHERE topic='drawpile.document.provision'
    AND aggregate_id=$1`, [drawing.drawingDocumentId])).rows[0].id as string;
  return { uploadId: upload.uploadId, photoId: photo.photoId, drawingId: drawing.drawingDocumentId, submissionId: submission, outboxId };
}

async function boulderFixture(owner: PoolClient, actor: string, name: string): Promise<string> {
  const boulder = randomUUID();
  await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
    position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,$3,'DIRECT',$2,2,
    ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER')`, [boulder, actor, name]);
  return boulder;
}

// The fixture never commits; fire the deferred settlement trigger as a commit would.
async function commitPoint(owner: PoolClient) {
  await owner.query("SET CONSTRAINTS ALL IMMEDIATE");
  await owner.query("SET CONSTRAINTS ALL DEFERRED");
}

const settlementOf = (owner: PoolClient, id: string) => owner.query(
  `SELECT delivered_at, settled_at IS NOT NULL settled, settlement, settlement_reason, attempts
   FROM rockdev.outbox WHERE id=$1::bigint`, [id]).then((result) => result.rows[0]);

async function attentionAsApi(owner: PoolClient, pool: DatabasePool) {
  // The API connects as rockdev_api: read the shared projection afresh under that role.
  await owner.query("SET LOCAL ROLE rockdev_api");
  try {
    resetSharedActivity();
    const page = await readRockdevActivity(pool as never, ActivityQuerySchema.parse({ view: "attention", limit: 100 }));
    return page.tasks.filter((task) => task.id.startsWith("rockdev:outbox-failure:"));
  } finally {
    resetSharedActivity();
    await owner.query("RESET ROLE");
  }
}

async function migrationBlock(tag: string): Promise<string> {
  const sql = await readFile(migration, "utf8");
  const match = sql.match(new RegExp(`DO \\$${tag}\\$[\\s\\S]*?\\$${tag}\\$;`, "u"));
  if (!match) throw new Error(`migration block ${tag} missing`);
  return match[0];
}

async function epoch(owner: PoolClient, actor: string) {
  await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-settle-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",
    ["a".repeat(64), actor]);
}

describe.skipIf(!file)("Outbox settlement against PostgreSQL (migration 400)", () => {
  it("settles terminal Drawpile failures, abandons archived targets, backfills and surfaces only live failures", async () => {
    await discoveryDatabaseFixture(file!, async (owner, pool) => {
      const actor = randomUUID();
      await epoch(owner, actor);
      const boulder = await boulderFixture(owner, actor, "Settlement fixture boulder");

      // The agent keeps failing and the policy allows one attempt: terminal unexpected_failure.
      const exhausted = async (): Promise<never> => { throw new Error("agent exploded"); };
      // A live drawing whose provision is rejected for good: FAILED_TERMINAL with the failure code.
      const live = await startedDrawing(owner, pool, actor, boulder, 0);
      expect(await drawpileWorker(pool, exhausted, 1).runOnce())
        .toMatchObject({ status: "FAILED", commandTopic: "drawpile.document.provision" });
      await commitPoint(owner);
      expect(await settlementOf(owner, live.outboxId)).toMatchObject({ delivered_at: null, settled: true,
        settlement: "FAILED_TERMINAL", settlement_reason: "unexpected_failure" });

      // A drawing whose photo was archived before its command failed: ABANDONED, naming the archive reason.
      const archived = await startedDrawing(owner, pool, actor, boulder, 1);
      await owner.query("UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,archive_reason='Replaced by a newer photo' WHERE id=$1",
        [archived.submissionId, actor]);
      expect(await drawpileWorker(pool, exhausted, 1).runOnce()).toMatchObject({ status: "FAILED" });
      await commitPoint(owner);
      const abandoned = await settlementOf(owner, archived.outboxId);
      expect(abandoned).toMatchObject({ delivered_at: null, settled: true, settlement: "ABANDONED_TARGET_ARCHIVED" });
      expect(abandoned.settlement_reason).toMatch(/^PHOTO_SUBMISSION_ARCHIVED; [a-z_]+$/u);

      // A successful provision is delivered and recorded as such; nothing else changes.
      const delivered = await startedDrawing(owner, pool, actor, boulder, 2);
      expect(await drawpileWorker(pool, provisionReceipt(2)).runOnce()).toMatchObject({ status: "SUCCEEDED" });
      expect(await settlementOf(owner, delivered.outboxId)).toMatchObject({ settled: true, settlement: "DELIVERED",
        settlement_reason: null });
      expect((await settlementOf(owner, delivered.outboxId)).delivered_at).not.toBeNull();

      // Attention: the live failure only, with its code and a link to the photo.
      const tasks = await attentionAsApi(owner, pool);
      expect(tasks.map((task) => task.id)).toEqual([`rockdev:outbox-failure:${live.outboxId}`]);
      expect(tasks[0]).toMatchObject({ state: "blocked", reason: "unexpected_failure", activity: "topo-drawings",
        path: `/?view=browse&boulder=${boulder}&photo=${live.photoId}` });

      // Settlement is final: it cannot be rewritten, and DELIVERED never re-opens.
      for (const [id, sql] of [[live.outboxId, "settlement='NO_CONSUMER'"],
        [delivered.outboxId, "settled_at=NULL,settlement=NULL,settlement_reason=NULL"]] as const) {
        await owner.query("SAVEPOINT final");
        await expect(owner.query(`UPDATE rockdev.outbox SET ${sql} WHERE id=$1::bigint`, [id])).rejects.toThrow(/settlement is final|delivered Drawpile outbox commands are immutable/u);
        await owner.query("ROLLBACK TO SAVEPOINT final");
      }

      // Backfill: rows that failed before migration 400 (production: 5, all archived) settle once, with one audit event.
      await owner.query(`UPDATE rockdev.outbox SET settled_at=NULL,settlement=NULL,settlement_reason=NULL
        WHERE id IN ($1::bigint,$2::bigint)`, [live.outboxId, archived.outboxId]);
      const audits = async () => (await owner.query(`SELECT detail FROM rockdev.audit_events
        WHERE action='rockdev.outbox.terminal_settlement_backfilled' ORDER BY id`)).rows;
      const before = (await audits()).length;
      await owner.query(await migrationBlock("backfill_terminal"));
      expect(await settlementOf(owner, live.outboxId)).toMatchObject({ settlement: "FAILED_TERMINAL",
        settlement_reason: "unexpected_failure" });
      expect(await settlementOf(owner, archived.outboxId)).toMatchObject({ settlement: "ABANDONED_TARGET_ARCHIVED",
        settlement_reason: abandoned.settlement_reason });
      const recorded = await audits();
      expect(recorded).toHaveLength(before + 1);
      expect(recorded.at(-1).detail).toMatchObject({ revisionRequestsPastCeiling: 0, revisionMaxAttempts: 20,
        drawpileCommands: [
          { outboxId: Number(live.outboxId), topic: "drawpile.document.provision", drawingDocumentId: live.drawingId, settlement: "FAILED_TERMINAL" },
          { outboxId: Number(archived.outboxId), drawingDocumentId: archived.drawingId, settlement: "ABANDONED_TARGET_ARCHIVED" },
        ] });
      // Idempotent: a second run touches nothing and records nothing.
      await owner.query(await migrationBlock("backfill_terminal"));
      expect(await audits()).toHaveLength(before + 1);

      // Archiving the live drawing's photo later quiets its attention task.
      await owner.query("UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,archive_reason='Replaced' WHERE id=$1",
        [live.submissionId, actor]);
      expect(await attentionAsApi(owner, pool)).toEqual([]);

      // The Drawpile worker still starts against a database migrated through 400.
      await owner.query("SET LOCAL ROLE rockdev_drawpile_worker");
      await assertDrawpileWorkerDatabaseContract(pool as never);
      await owner.query("RESET ROLE");
    });
  }, 120000);

  it("stops retrying a revision render after 20 attempts and surfaces it while the drawing lives", async () => {
    await discoveryDatabaseFixture(file!, async (owner, pool) => {
      const actor = randomUUID();
      await epoch(owner, actor);
      const boulder = await boulderFixture(owner, actor, "Ceiling fixture boulder");
      const drawing = await startedDrawing(owner, pool, actor, boulder, 0);
      expect(await drawpileWorker(pool, provisionReceipt(0)).runOnce()).toMatchObject({ status: "SUCCEEDED" });
      await owner.query(`UPDATE rockdev.outbox SET delivered_at=clock_timestamp() WHERE topic='drawing.revision.reconcile'
        AND delivered_at IS NULL AND settled_at IS NULL`);
      const request = (await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload) VALUES('drawing.revision.reconcile',$1,
        jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,'reason','PRESENTATION_UPGRADED','idempotencyKey','settle-test:'||$1::text))
        RETURNING id::text`, [drawing.drawingId, actor])).rows[0].id as string;
      const producer = { reconcile: vi.fn(async () => { throw new Error("native verification failed"); }) };
      const worker = new DrawingRevisionWorker(pool, producer as never, 0);
      const due = () => owner.query(`UPDATE rockdev.drawing_revision_attempts SET updated_at=clock_timestamp()-interval '1 day'
        WHERE outbox_id=$1::bigint`, [request]);

      // Failures below the ceiling keep retrying exactly as before.
      expect(await worker.processNext()).toMatchObject({ status: "FAILED", outboxId: request });
      expect(await settlementOf(owner, request)).toMatchObject({ attempts: 1, settled: false });
      await owner.query("UPDATE rockdev.outbox SET attempts=18 WHERE id=$1::bigint", [request]);
      await due();
      expect(await worker.processNext()).toMatchObject({ status: "FAILED", outboxId: request });
      expect(await settlementOf(owner, request)).toMatchObject({ attempts: 19, settled: false });
      // The 20th failure settles it, and it is never claimed again.
      await due();
      expect(await worker.processNext()).toMatchObject({ status: "FAILED", outboxId: request });
      const settled = await settlementOf(owner, request);
      expect(settled).toMatchObject({ attempts: 20, delivered_at: null, settled: true, settlement: "FAILED_TERMINAL" });
      expect(settled.settlement_reason).toBe("attempts_exhausted after 20 attempts: native verification failed");
      await due();
      expect(await worker.processNext()).toEqual({ status: "IDLE" });
      expect(producer.reconcile).toHaveBeenCalledTimes(3);

      // A settled request is not pending: the session-retirement check and new renders no longer wait for it.
      expect((await owner.query("SELECT blocked_reason FROM rockdev.drawpile_session_retirement_status($1)",
        [drawing.drawingId])).rows[0].blocked_reason).toBe("PHOTO_ACTIVE");

      const tasks = await attentionAsApi(owner, pool);
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ id: `rockdev:outbox-failure:${request}`, state: "blocked",
        reason: "drawing_render_attempts_exhausted", path: `/?view=browse&boulder=${boulder}&photo=${drawing.photoId}` });
      // The old drawing.revision queue tasks no longer count the settled request.
      await owner.query("SET LOCAL ROLE rockdev_api");
      resetSharedActivity();
      const all = await readRockdevActivity(pool as never, ActivityQuerySchema.parse({ view: "all", limit: 100 }));
      resetSharedActivity();
      await owner.query("RESET ROLE");
      expect(all.tasks.filter((task) => task.id.startsWith("rockdev:queue:drawing-revisions"))).toEqual([]);

      // A later delivered render of the same drawing answers the failure.
      await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload,delivered_at) VALUES('drawing.revision.reconcile',$1,
        jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,'reason','PRESENTATION_UPGRADED','idempotencyKey','settle-test-2:'||$1::text),
        clock_timestamp())`, [drawing.drawingId, actor]);
      expect(await attentionAsApi(owner, pool)).toEqual([]);

      // An archived drawing's request settles ABANDONED at the ceiling instead (quiet).
      await owner.query("UPDATE rockdev.drawing_documents SET pre_archive_state=state,state='ARCHIVED',archived_at=clock_timestamp(),archived_by=$2,archive_reason='fixture',lifecycle_revision=lifecycle_revision+1 WHERE id=$1",
        [drawing.drawingId, actor]);
      const archivedRequest = (await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload,attempts) VALUES('drawing.revision.reconcile',$1,
        jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,'reason','PRESENTATION_UPGRADED','idempotencyKey','settle-test-3:'||$1::text),19)
        RETURNING id::text`, [drawing.drawingId, actor])).rows[0].id as string;
      await owner.query("UPDATE rockdev.outbox SET attempts=attempts+1,last_error='boom' WHERE id=$1::bigint", [archivedRequest]);
      expect(await settlementOf(owner, archivedRequest)).toMatchObject({ settlement: "ABANDONED_TARGET_ARCHIVED",
        settlement_reason: "DRAWING_ARCHIVED; attempts_exhausted after 20 attempts: boom" });
      expect(await attentionAsApi(owner, pool)).toEqual([]);
    });
  }, 120000);

  it("no longer enqueues topics nothing reads and settles their old rows NO_CONSUMER with one audit event", async () => {
    await discoveryDatabaseFixture(file!, async (owner, pool) => {
      const actor = randomUUID();
      await epoch(owner, actor);
      const boulder = await boulderFixture(owner, actor, "Unconsumed fixture boulder");
      const drawing = await startedDrawing(owner, pool, actor, boulder, 0);
      const { service } = await photoService(pool, 0);
      await owner.query("SET LOCAL ROLE rockdev_api");
      const second = await service.createUploadIntent(actor, boulder, { mutationId: randomUUID(), fileName: "second.jpg",
        byteSize: 2048, mimeType: "image/jpeg", sha256: "9".repeat(64), width: 100, height: 100, capturedAt: new Date().toISOString() });
      await owner.query("RESET ROLE");
      const unconsumed = ["rockdev.photo.upload_intent.created", "rockdev.photo.direct.accepted"];
      // The audit trail keeps the events; the outbox no longer receives them.
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.outbox WHERE topic=ANY($1) AND aggregate_id=ANY($2::uuid[])",
        [unconsumed, [drawing.uploadId, drawing.photoId, second.uploadId]])).rows[0].n).toBe(0);
      expect((await owner.query(`SELECT array_agg(action ORDER BY action) actions FROM rockdev.audit_events
        WHERE action=ANY($1) AND target_id=ANY($2)`, [unconsumed, [drawing.uploadId, drawing.photoId, second.uploadId]])).rows[0].actions)
        .toEqual(["rockdev.photo.direct.accepted", "rockdev.photo.upload_intent.created", "rockdev.photo.upload_intent.created"]);

      // Rows still written by an older image or an SQL function settle as they are inserted.
      const late = (await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        VALUES('rockdev.mergin.version.reconciled',$1,'{}'::jsonb) RETURNING id::text`, [randomUUID()])).rows[0].id as string;
      expect(await settlementOf(owner, late)).toMatchObject({ delivered_at: null, settled: true, settlement: "NO_CONSUMER" });
      // The cleanup approval evidence is read, so it stays an ordinary row.
      const approval = (await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        VALUES('rockdev.media.cleanup.approved',$1,'{}'::jsonb) RETURNING id::text`, [randomUUID()])).rows[0].id as string;
      expect(await settlementOf(owner, approval)).toMatchObject({ settled: false, settlement: null });

      // Backfill of rows written before migration 400 (production: 2,417), reversible by re-opening.
      const old = [] as string[];
      for (const topic of ["rockdev.photo.deleted", "rockdev.photo.upload_intent.expired", "rockdev.media.cleanup.requested"]) {
        const id = (await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload) VALUES($1,$2,'{}'::jsonb) RETURNING id::text`,
          [topic, randomUUID()])).rows[0].id as string;
        old.push(id);
      }
      await owner.query("UPDATE rockdev.outbox SET settled_at=NULL,settlement=NULL,settlement_reason=NULL WHERE id=ANY($1::bigint[])", [old]);
      expect((await settlementOf(owner, old[0]!)).settled).toBe(false);
      const audits = async () => (await owner.query(`SELECT detail FROM rockdev.audit_events
        WHERE action='rockdev.outbox.no_consumer_settled' ORDER BY id`)).rows;
      const before = (await audits()).length;
      await owner.query(await migrationBlock("backfill_unconsumed"));
      for (const id of old) expect(await settlementOf(owner, id)).toMatchObject({ settled: true, settlement: "NO_CONSUMER", delivered_at: null });
      const recorded = await audits();
      expect(recorded).toHaveLength(before + 1);
      expect(recorded.at(-1).detail).toMatchObject({ rows: 3, topics: { "rockdev.photo.deleted": 1,
        "rockdev.photo.upload_intent.expired": 1, "rockdev.media.cleanup.requested": 1 } });
      await owner.query(await migrationBlock("backfill_unconsumed"));
      expect(await audits()).toHaveLength(before + 1);
      // NO_CONSUMER stays quiet.
      expect(await attentionAsApi(owner, pool)).toEqual([]);
    });
  }, 120000);
});
