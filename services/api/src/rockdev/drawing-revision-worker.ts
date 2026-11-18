import {DrawingRenderedPresentationSchema} from '@topomare/rockdev-contracts';
import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  DrawingRevisionRequestSchema,
  type RockdevLineColor,
  DrawingRevisionResultSchema,
  drawpileContributionLayerName,
  UuidSchema,
  type DrawingRevisionRequest,
  type DrawingRevisionResult,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { DatabasePool } from "../database.js";

/** How long a new render request waits so that a burst of triggers renders once. */
/** rockdev.outbox_revision_max_attempts() (migration 400), which the worker role may not execute. */
const REVISION_MAX_ATTEMPTS = 20;
/** The producer refused this revision terminally (HTTP 422); retrying cannot succeed. */
export class DrawingRevisionRefusedError extends Error {
  constructor(readonly drawingDocumentId: string, readonly code: string) {
    super(`terminal refusal, not retried: drawing ${drawingDocumentId} revision_refused (${code})`);
  }
}

export const RENDER_COALESCE_SECONDS = 30;

export interface DrawingRevisionProducer {
  reconcile(input: DrawingRevisionRequest): Promise<DrawingRevisionResult>;
}

const ProducerOriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const privateHttp = url.protocol === "http:" && /^[a-z][a-z0-9-]{0,62}$/u.test(url.hostname);
  if ((url.protocol !== "https:" && !privateHttp) || value !== url.origin ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "drawing revision producer must be an exact credential-free origin",
    });
  }
});

export class HttpDrawingRevisionProducer implements DrawingRevisionProducer {
  readonly #origin: string;
  readonly #authorization: string;

  constructor(
    origin: string,
    serviceToken: string,
    private readonly timeoutMs = 120_000,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#origin = ProducerOriginSchema.parse(origin);
    if (!/^[A-Za-z0-9._~-]{32,512}$/u.test(serviceToken)) {
      throw new Error("drawing revision producer token is invalid");
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 300_000) {
      throw new Error("drawing revision producer timeout is invalid");
    }
    this.#authorization = `Bearer ${serviceToken}`;
  }

  async reconcile(inputValue: DrawingRevisionRequest): Promise<DrawingRevisionResult> {
    const input = DrawingRevisionRequestSchema.parse(inputValue);
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.#origin}/v1/drawing-revisions/reconcile`, {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: this.#authorization,
          accept: "application/json",
          "content-type": "application/json",
          "idempotency-key": input.idempotencyKey,
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new Error("drawing revision producer is unavailable");
    }
    if (response.status === 422) {
      // The producer's agent refused for a reason a retry cannot change (session contract mismatch, document gone).
      let code = "unknown";
      try {
        const named = ((await response.json()) as { code?: unknown } | null)?.code;
        if (typeof named === "string" && /^[a-z0-9_.-]{1,80}$/u.test(named)) code = named;
      } catch { /* keep "unknown" */ }
      throw new DrawingRevisionRefusedError(input.drawingDocumentId, code);
    }
    if (!response.ok || response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json") {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`drawing revision producer rejected the request (${response.status})`);
    }
    const chunks:Buffer[]=[];let length=0;
    const reader=response.body?.getReader();
    if(!reader)throw new Error("drawing revision producer returned an empty response");
    try{for(;;){const chunk=await reader.read();if(chunk.done)break;
      length+=chunk.value.length;
      if(length>4_194_304){await reader.cancel();throw new Error("drawing revision producer response is too large");}
      chunks.push(Buffer.from(chunk.value));
    }}finally{reader.releaseLock();}
    const bytes = Buffer.concat(chunks,length);
    if (bytes.length === 0) {
      throw new Error("drawing revision producer returned an invalid response size");
    }
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    } catch {
      throw new Error("drawing revision producer returned invalid JSON");
    }
    const result = DrawingRevisionResultSchema.parse(body);
    if (!sameSnapshot(input, result)) {
      throw new Error("drawing revision producer returned a different request identity");
    }
    return result;
  }
}

interface OutboxRow {
  id: string;
  aggregate_id: string;
  payload: unknown;
  created_at: Date;
}

interface DrawingRow {
  id: string;
  drawpile_session_ulid: string | null;
  state: string;
  lifecycle_revision: string;
}

interface LineRow {
  id: string;
  stable_code: string;
  semantic_layer_id: string;
  drawpile_layer_id: string | null;
  metadata_revision: string;
  lifecycle_revision: string;
  archived_at: Date | null;
  line_color: RockdevLineColor;
}

interface RevisionAttemptRow {
  claim_token: string;
  reserved_revision_number: string;
  request_snapshot: unknown;
  request_sha256: string;
  state: "PROCESSING" | "FAILED" | "SUCCEEDED";
}

const OutboxPayloadSchema = z.object({
  drawingDocumentId: UuidSchema,
  requestedBy: UuidSchema,
  reason: z.enum(["LAST_HUMAN_EDITOR_LEFT", "METADATA_CHANGED", "LIFECYCLE_CHANGED", "WATCHDOG_RELEASE",
    "PRESENTATION_UPGRADED","EXPLORER_PRESENTATION_V1","OFFLINE_MARKUP_BASE","OFFLINE_MARKUP_APPLIED"]),
  idempotencyKey: z.string().min(1).max(255),
}).strict();

const RevisionSnapshotSchema = z.object({
  request: DrawingRevisionRequestSchema,
  documentLifecycleRevision: z.number().int().positive().safe(),
  retainedLines: z.array(z.object({
    problemId: UuidSchema,
    stableCode: z.string().regex(/^R[0-9]{3,}$/u),
    semanticLayerId: UuidSchema,
    drawpileLayerId: z.string().regex(/^[1-9][0-9]{0,7}$/u),
    metadataRevision: z.number().int().positive().safe(),
    lifecycleRevision: z.number().int().positive().safe(),
    active: z.boolean(),
  }).strict()).max(256),
}).strict();

interface PreparedRevisionAttempt {
  outbox: OutboxRow;
  requestedBy: string;
  claimToken: string;
  revisionNumber: number;
  snapshotSha256: string;
  request: DrawingRevisionRequest;
}

function safeInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label} exceeds the JavaScript integer bound`);
  return parsed;
}

function sameSnapshot(request: DrawingRevisionRequest, result: DrawingRevisionResult): boolean {
  const presentation=DrawingRenderedPresentationSchema.safeParse(result.verificationResult.presentation);
  if(!presentation.success||presentation.data.schemaVersion!==6)return false;
  if(request.numbering&&(
    canonicalJson(presentation.data.numbering)!==canonicalJson(request.numbering)))return false;
  return result.idempotencyKey === request.idempotencyKey &&
    result.drawingDocumentId === request.drawingDocumentId &&
    result.drawpileSessionUlid === request.drawpileSessionUlid &&
    result.requestedAt === request.requestedAt &&
    canonicalJson(result.activeLines) === canonicalJson(request.activeLines) &&
    canonicalJson(result.retainedLines) === canonicalJson(request.retainedLines) &&
    canonicalJson(result.attributedContributions??[]) === canonicalJson(request.attributedContributions??[]);
}

/** Captures a short, fenced snapshot before doing slow native work outside a DB transaction. */
export class DrawingRevisionWorker {
  constructor(
    private readonly pool: DatabasePool,
    private readonly producer: DrawingRevisionProducer,
    /** How long a new render request waits for more changes to join it (tests take them at once). */
    private readonly coalesceSeconds = RENDER_COALESCE_SECONDS,
  ) {}

  async processNext(): Promise<{ status: "IDLE" | "DEFERRED" | "SUCCEEDED" | "FAILED"; outboxId?: string; revisionId?: string }> {
    let prepared: PreparedRevisionAttempt | undefined;
    try {
      const capture = await this.prepareAttempt();
      if (!capture) return { status: "IDLE" };
      if (capture === "DEFERRED") return { status: "DEFERRED" };
      prepared = capture;
      const result = DrawingRevisionResultSchema.parse(await this.producer.reconcile(prepared.request));
      if (!sameSnapshot(prepared.request, result)) throw new Error("drawing revision producer returned a different cut identity");
      const revisionId = await this.finalizeAttempt(prepared, result);
      return { status: "SUCCEEDED", outboxId: prepared.outbox.id, revisionId };
    } catch (error) {
      if (prepared) {
        const detail = error instanceof Error ? error.message.slice(0, 2_000) : "drawing revision failed";
        // A terminal refusal jumps straight to the retry ceiling, so the settlement trigger ends the row now
        // (FAILED_TERMINAL, or ABANDONED_TARGET_ARCHIVED for an archived drawing) instead of 20 backoff rounds.
        const terminal = error instanceof DrawingRevisionRefusedError;
        await this.pool.query(`WITH failed AS (
          UPDATE rockdev.drawing_revision_attempts SET state='FAILED',last_error=$3,updated_at=clock_timestamp()
          WHERE outbox_id=$1::bigint AND claim_token=$2::uuid AND state='PROCESSING' RETURNING outbox_id)
          UPDATE rockdev.outbox SET attempts=CASE WHEN $4::boolean
              THEN greatest(attempts+1,$5::integer) ELSE attempts+1 END,last_error=$3
          WHERE id IN (SELECT outbox_id FROM failed) AND delivered_at IS NULL`,
        [prepared.outbox.id, prepared.claimToken, detail, terminal, REVISION_MAX_ATTEMPTS]).catch(() => undefined);
      }
      return { status: "FAILED", ...(prepared ? { outboxId: prepared.outbox.id } : {}) };
    }
  }

  private async prepareAttempt(): Promise<PreparedRevisionAttempt | "DEFERRED" | undefined> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const outbox = (await client.query<OutboxRow>(`
        SELECT pending.id::text,pending.aggregate_id,pending.payload,pending.created_at
        FROM rockdev.outbox pending
        LEFT JOIN rockdev.drawing_revision_attempts attempt ON attempt.outbox_id=pending.id
        WHERE pending.topic='drawing.revision.reconcile' AND pending.delivered_at IS NULL AND pending.settled_at IS NULL
          AND (attempt.outbox_id IS NOT NULL OR (
            EXISTS(SELECT 1 FROM rockdev.drawing_documents document
              WHERE document.id=pending.aggregate_id AND document.state IN ('ACTIVE','ARCHIVED')
                AND document.drawpile_session_ulid IS NOT NULL)
            AND NOT EXISTS(SELECT 1 FROM rockdev.topo_editor_leases editor
              WHERE editor.drawing_document_id=pending.aggregate_id AND editor.released_at IS NULL)
            AND NOT EXISTS(SELECT 1 FROM rockdev.topo_lines line
              WHERE line.drawing_document_id=pending.aggregate_id AND line.state='ACTIVE'
                AND line.archived_at IS NULL AND line.drawpile_layer_id IS NULL)))
          -- A failure that repeats is usually deterministic, and every retry re-runs a full
          -- export and native verification. Up to 8 attempts retry within minutes; after
          -- that the wait doubles up to 6 h (9 drawings had been retried 808 times by 2026-11-09).
          -- A render request waits RENDER_COALESCE_SECONDS before its first attempt. Triggers that
          -- arrive meanwhile are not enqueued (one pending request per drawing), so a burst becomes
          -- one render of the latest state: on 2026-11-09 ~1,000 of 3,200 daily renders repeated the
          -- previous image within a minute (offline markup bursts). A person who just left the editor
          -- is not kept waiting.
          AND (attempt.outbox_id IS NOT NULL OR pending.payload->>'reason'='LAST_HUMAN_EDITOR_LEFT'
            OR pending.created_at<=clock_timestamp()-interval '${Number(this.coalesceSeconds)} seconds')
          AND (attempt.outbox_id IS NULL OR (attempt.state='FAILED' AND
              attempt.updated_at<=clock_timestamp()-interval '1 second' *
                least(21600,power(2,least(pending.attempts,15))))
            OR (attempt.state='PROCESSING' AND attempt.lease_expires_at<=clock_timestamp()))
        ORDER BY pending.id FOR UPDATE OF pending SKIP LOCKED LIMIT 1
      `)).rows[0];
      if (!outbox) { await client.query("COMMIT"); return undefined; }
      const payload = OutboxPayloadSchema.parse(outbox.payload);
      if (payload.drawingDocumentId !== outbox.aggregate_id) throw new Error("drawing revision outbox identity mismatch");
      const prior = (await client.query<RevisionAttemptRow>(`
        SELECT claim_token,reserved_revision_number::text,request_snapshot,request_sha256,state
        FROM rockdev.drawing_revision_attempts WHERE outbox_id=$1::bigint FOR UPDATE
      `, [outbox.id])).rows[0];
      const claimToken = randomUUID();
      if (prior) {
        const snapshot = RevisionSnapshotSchema.parse(prior.request_snapshot);
        if (createHash("sha256").update(canonicalJson(snapshot)).digest("hex") !== prior.request_sha256) {
          throw new Error("retained drawing revision snapshot failed its digest check");
        }
        await client.query(`UPDATE rockdev.drawing_revision_attempts SET claim_token=$2,state='PROCESSING',
          lease_expires_at=clock_timestamp()+interval '10 minutes',last_error=NULL,updated_at=clock_timestamp()
          WHERE outbox_id=$1::bigint`, [outbox.id, claimToken]);
        await client.query("COMMIT");
        return { outbox, requestedBy: payload.requestedBy, claimToken,
          revisionNumber: safeInteger(prior.reserved_revision_number, "reserved revision"),
          snapshotSha256: prior.request_sha256, request: snapshot.request };
      }
      const drawing = (await client.query<DrawingRow>(`
        SELECT id,drawpile_session_ulid,state::text,lifecycle_revision::text
        FROM rockdev.drawing_documents WHERE id=$1 FOR UPDATE
      `, [outbox.aggregate_id])).rows[0];
      if (!drawing || !["ACTIVE", "ARCHIVED"].includes(drawing.state) || !drawing.drawpile_session_ulid) {
        throw new Error("drawing is unavailable for revision reconciliation");
      }
      const activeEditor = await client.query(`SELECT 1 FROM rockdev.topo_editor_leases
        WHERE drawing_document_id=$1 AND released_at IS NULL LIMIT 1`, [drawing.id]);
      if (activeEditor.rows.length > 0) {
        await client.query(`UPDATE rockdev.outbox SET attempts=attempts+1,
          last_error='human editor is still connected or pending admission' WHERE id=$1`, [outbox.id]);
        await client.query("COMMIT");
        return "DEFERRED";
      }
      // An archived problem whose layer never existed has no native ink to
      // retain. It must not block previews of the successfully created layers.
      const lineRows = (await client.query<LineRow>(`
        SELECT id,stable_code,semantic_layer_id,drawpile_layer_id,metadata_revision::text,
          lifecycle_revision::text,coalesce(archived_at,climbing_archived_at) archived_at,line_color
        FROM rockdev.topo_lines WHERE drawing_document_id=$1 AND state='ACTIVE'
          AND (drawpile_layer_id IS NOT NULL OR (archived_at IS NULL AND climbing_archived_at IS NULL))
        ORDER BY stable_code,id FOR SHARE
      `, [drawing.id])).rows;
      if (lineRows.some((line) => line.drawpile_layer_id === null)) throw new Error("retained problem layer is not provisioned");
      const activeLines = lineRows.filter((line) => line.archived_at === null).map((line) => ({
        problemId: line.id, stableCode: line.stable_code, semanticLayerId: line.semantic_layer_id,
        drawpileLayerId: line.drawpile_layer_id!,
        metadataRevision: safeInteger(line.metadata_revision, "problem metadata revision"),
        lineColor: line.line_color,
      }));
      const retainedLines = lineRows.map((line) => ({
        problemId: line.id, stableCode: line.stable_code, semanticLayerId: line.semantic_layer_id,
        drawpileLayerId: line.drawpile_layer_id!,
        metadataRevision: safeInteger(line.metadata_revision, "problem metadata revision"),
        lineColor: line.line_color,
        active: line.archived_at === null,
      }));
      const contributions=(await client.query<{id:string;line_id:string;actor_user_id:string;
        recording_sha256:string;drawpile_layer_id:string;stable_code:string}>(`
        SELECT contribution.id,contribution.line_id,contribution.actor_user_id,
          contribution.recording_sha256,contribution.drawpile_layer_id::text,line.stable_code
        FROM rockdev.topo_line_contributions contribution JOIN rockdev.topo_lines line ON line.id=contribution.line_id
        WHERE line.drawing_document_id=$1 AND line.state='ACTIVE' AND contribution.state='APPLIED' AND NOT contribution.source_import
        ORDER BY contribution.drawpile_layer_id LIMIT 4097`,[drawing.id])).rows;
      const attributedContributions=contributions.map(contribution=>({contributionId:contribution.id,
        lineId:contribution.line_id,actorUserId:contribution.actor_user_id,
        recordingSha256:contribution.recording_sha256,drawpileLayerId:safeInteger(contribution.drawpile_layer_id,"contribution layer"),
        layerName:drawpileContributionLayerName(contribution.stable_code,contribution.actor_user_id,contribution.id),
        replayPolicy:"ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1" as const}));
      const numbering=(await client.query(`SELECT boulder_id,revision,number_offset,labels FROM rockdev.working_photo_numbering WHERE drawing_document_id=$1`,[drawing.id])).rows[0];
      const request = DrawingRevisionRequestSchema.parse({ schemaVersion: 1,
        ...(numbering?{numbering:numberingContext(numbering)}:{}),
        idempotencyKey: payload.idempotencyKey,drawingDocumentId: drawing.id,
        drawpileSessionUlid: drawing.drawpile_session_ulid.toLocaleLowerCase(),
        requestedAt: outbox.created_at.toISOString(),activeLines,retainedLines,
        ...(attributedContributions.length?{attributedContributions}:{}) });
      const snapshot = RevisionSnapshotSchema.parse({ request,
        documentLifecycleRevision: safeInteger(drawing.lifecycle_revision, "drawing lifecycle revision"),
        retainedLines: lineRows.map((line) => ({ problemId: line.id,stableCode: line.stable_code,
          semanticLayerId: line.semantic_layer_id,drawpileLayerId: line.drawpile_layer_id!,
          metadataRevision: safeInteger(line.metadata_revision, "problem metadata revision"),
          lifecycleRevision: safeInteger(line.lifecycle_revision, "problem lifecycle revision"),
          active: line.archived_at === null })) });
      const snapshotSha256 = createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
      const reserved = (await client.query<{ revision_number: string }>(`
        SELECT greatest(
          coalesce((SELECT max(revision_number) FROM rockdev.drawing_revisions WHERE drawing_document_id=$1),0),
          coalesce((SELECT max(reserved_revision_number) FROM rockdev.drawing_revision_attempts WHERE drawing_document_id=$1),0)
        )+1 AS revision_number
      `, [drawing.id])).rows[0]!;
      const revisionNumber = safeInteger(reserved.revision_number, "reserved revision");
      await client.query(`INSERT INTO rockdev.drawing_revision_attempts(outbox_id,drawing_document_id,
        claim_token,reserved_revision_number,request_snapshot,request_sha256,state,lease_expires_at)
        VALUES($1::bigint,$2,$3,$4,$5::jsonb,$6,'PROCESSING',clock_timestamp()+interval '10 minutes')`,
      [outbox.id,drawing.id,claimToken,revisionNumber,JSON.stringify(snapshot),snapshotSha256]);
      await client.query("COMMIT");
      return { outbox,requestedBy: payload.requestedBy,claimToken,revisionNumber,snapshotSha256,request };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  private async finalizeAttempt(prepared: PreparedRevisionAttempt, result: DrawingRevisionResult): Promise<string> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const fenced = (await client.query(`SELECT 1 FROM rockdev.drawing_revision_attempts
        WHERE outbox_id=$1::bigint AND claim_token=$2::uuid AND state='PROCESSING' FOR UPDATE`,
      [prepared.outbox.id,prepared.claimToken])).rows[0];
      if (!fenced) throw new Error("drawing revision attempt was superseded");
      const revisionId = await this.storeRevision(client, prepared, result);
      await client.query(`UPDATE rockdev.drawing_revision_attempts SET state='SUCCEEDED',
        updated_at=clock_timestamp() WHERE outbox_id=$1::bigint`,[prepared.outbox.id]);
      await client.query("COMMIT");
      return revisionId;
    } catch(error) { await client.query("ROLLBACK").catch(()=>undefined); throw error; }
    finally { client.release(); }
  }

  private async storeRevision(
    client: PoolClient,
    prepared: PreparedRevisionAttempt,
    result: DrawingRevisionResult,
  ): Promise<string> {
    const { outbox, requestedBy, request } = prepared;
    if(OutboxPayloadSchema.parse(outbox.payload).reason==='EXPLORER_PRESENTATION_V1')
      DrawingRenderedPresentationSchema.parse(result.verificationResult.presentation);
    const metadataRevision = request.retainedLines.reduce((maximum, line) => Math.max(maximum, line.metadataRevision), 1);
    const inserted = (await client.query<{ id: string }>(`
      INSERT INTO rockdev.drawing_revisions(
        drawing_document_id,revision_number,cut_session_ulid,cut_reset_start_id,cut_history_position,
        recording_prefix_sha256,snapshot_sha256,active_line_mapping,metadata_revision,rendered_object_key,
        rendered_png_sha256,rendered_png_byte_size,verification_result,verified,requested_at,verified_at)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13::jsonb,true,$14,$15
      RETURNING id
    `, [request.drawingDocumentId,prepared.revisionNumber,request.drawpileSessionUlid,result.cutResetStartId,
      result.cutHistoryPosition,result.recordingPrefixSha256,prepared.snapshotSha256,JSON.stringify(result.activeLines),
      metadataRevision,result.renderedObjectKey,result.renderedPngSha256,result.renderedPngByteSize,
      JSON.stringify(result.verificationResult),request.requestedAt,result.verifiedAt])).rows[0];
    if (!inserted) throw new Error("drawing revision insert returned no identity");
    await client.query(`UPDATE rockdev.drawing_documents document SET latest_verified_revision_id=$2
      WHERE document.id=$1 AND coalesce((SELECT revision_number FROM rockdev.drawing_revisions
        WHERE id=document.latest_verified_revision_id),0)<$3`,
    [request.drawingDocumentId, inserted.id, prepared.revisionNumber]);
    if(request.numbering)await client.query('SELECT rockdev.promote_boulder_presentation($1)',[request.numbering.boulderId]);
    await client.query(`UPDATE rockdev.outbox SET delivered_at=clock_timestamp(),attempts=attempts+1,last_error=NULL
      WHERE id=$1::bigint`, [outbox.id]);
    await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
      VALUES($1,'rockdev.drawing.revision.verified','drawing.document',$2,$3::jsonb)`,
    [requestedBy, request.drawingDocumentId, JSON.stringify({ revisionId: inserted.id,
      cutResetStartId: result.cutResetStartId, cutHistoryPosition: result.cutHistoryPosition,
      renderedPngSha256: result.renderedPngSha256 })]);
    await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
      SELECT 'catalog.managed_revision',link.id,jsonb_build_object(
        'managedLinkId',link.id,'drawingDocumentId',$1::uuid,'drawingRevisionId',$2::uuid,
        'operation','UPSERT_REVISION','idempotencyKey','managed-drawing-revision:'||$2::text)
      FROM rockdev.managed_catalog_links link
      WHERE link.drawing_document_id=$1::uuid AND link.state='ACTIVE'`, [request.drawingDocumentId, inserted.id]);
    const currentRows = (await client.query<LineRow>(`
      SELECT id,stable_code,semantic_layer_id,drawpile_layer_id,metadata_revision::text,
        lifecycle_revision::text,coalesce(archived_at,climbing_archived_at) archived_at,line_color
      FROM rockdev.topo_lines WHERE drawing_document_id=$1 AND state='ACTIVE'
        AND (drawpile_layer_id IS NOT NULL OR (archived_at IS NULL AND climbing_archived_at IS NULL))
      ORDER BY stable_code,id`, [request.drawingDocumentId])).rows;
    const currentRetained = currentRows.map((line) => ({
      problemId: line.id,stableCode: line.stable_code,semanticLayerId: line.semantic_layer_id,
      drawpileLayerId: line.drawpile_layer_id ?? "",metadataRevision: safeInteger(line.metadata_revision,
        "problem metadata revision"),lineColor:line.line_color,active: line.archived_at === null,
    }));
    const currentNumbering=(await client.query('SELECT boulder_id,revision,number_offset,labels FROM rockdev.working_photo_numbering WHERE drawing_document_id=$1',[request.drawingDocumentId])).rows[0];
    // Only what the image shows asks for another render: a problem's name, grade or description
    // (its metadata revision) and the numbering plan's own counter are not drawn (2026-11-09: such
    // follow-ups rendered identical images).
    const drawnLines=(lines:readonly {metadataRevision:number}[])=>canonicalJson(lines.map(({metadataRevision:_revision,...line})=>line));
    const drawnNumbering=(numbering:{revision:number}|null|undefined)=>canonicalJson(numbering?{...numbering,revision:0}:null);
    const numberingChanged=currentNumbering&&drawnNumbering(numberingContext(currentNumbering))!==drawnNumbering(request.numbering??null);
    if (drawnLines(currentRetained) !== drawnLines(request.retainedLines)||numberingChanged) {
      const followupDigest = createHash("sha256").update(canonicalJson(currentRetained)).digest("hex");
      await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'drawing.revision.reconcile',$1::uuid,jsonb_build_object('drawingDocumentId',$1::uuid,
          'requestedBy',$2::uuid,'reason','LIFECYCLE_CHANGED',
          'idempotencyKey','drawing-revision:'||$1::text||':followup:'||$3::text||':'||gen_random_uuid()::text)
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.topo_editor_leases lease
          WHERE lease.drawing_document_id=$1::uuid AND lease.released_at IS NULL)
          AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending
            WHERE pending.topic='drawing.revision.reconcile' AND pending.aggregate_id=$1::uuid
              AND pending.delivered_at IS NULL AND pending.settled_at IS NULL)`, [request.drawingDocumentId,requestedBy,followupDigest]);
    }
    return inserted.id;
  }
}

export function startDrawingRevisionWorker(
  worker: Pick<DrawingRevisionWorker, "processNext">,
  onError: (error: unknown) => void,
  intervalMs = 1_000,
): () => Promise<void> {
  if (!Number.isInteger(intervalMs) || intervalMs < 250 || intervalMs > 60_000) {
    throw new Error("drawing revision worker interval is invalid");
  }
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> | undefined;
  const cycle = () => {
    if (stopped) return;
    inFlight = (async () => {
      try {
        for (let count = 0; count < 10 && !stopped; count += 1) {
          const result = await worker.processNext();
          if (result.status !== "SUCCEEDED") break;
        }
      } catch (error) {
        onError(error);
      } finally {
        inFlight = undefined;
        if (!stopped) timer = setTimeout(cycle, intervalMs);
      }
    })();
  };
  timer = setTimeout(cycle, 0);
  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    await inFlight;
  };
}

/** The boulder numbering a drawing is rendered with; printed labels only when the owner planned them for this photo. */
export function numberingContext(row:{boulder_id:string;revision:string|number;number_offset:number;labels?:Record<string,string>|null}){
  return {boulderId:row.boulder_id,revision:Number(row.revision),offset:row.number_offset,
    ...(row.labels&&Object.keys(row.labels).length?{labels:row.labels}:{})};
}
