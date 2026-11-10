import {
  CatalogCharacteristicV3Schema,
  CatalogManagedLinkCreateRequestSchema,
  CatalogManagedRevisionRequestSchema,
  canonicalJson,
  type CatalogManagedLinkCreateRequest,
  type CatalogManagedRevisionOperation,
  type CatalogManagedRevisionRequest,
} from "@topomare/rockdev-contracts";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { DatabasePool } from "../database.js";
import {problemPublicationBlocker} from './topo-completion.js';
import type { RockdbRequestCredential } from "./catalog-proposal-boundary.js";
import {
  ManagedCatalogConflictError,
  ManagedCatalogDisconnectedError,
  type ManagedCatalogBoundary,
} from "./managed-catalog-boundary.js";

interface LocalLine {
  id: string;
  drawpile_layer_id: string;
  stable_code: string;
  problem_name: string | null;
  grade_system: string | null;
  grade_value: string | null;
  description: string;
  metadata_revision: string;
  archived_at: Date | null;
}

interface LocalLink {
  id: string;
  catalog_link_id: string;
  drawing_document_id: string;
  accepted_proposal_id: string;
  state: "ACTIVE" | "REPLACING" | "PAUSED_CONFLICT" | "DISCONNECTED";
  boulder_catalog_entity_id: string;
  catalog_topo_entity_id: string;
  catalog_topo_version: string;
  visibility: "PRIVATE" | "MEMBERS" | "PUBLIC";
}

interface LocalMapping {
  topo_line_id: string;
  stable_code: string;
  catalog_problem_entity_id: string;
  catalog_version: string;
  catalog_state: "PUBLISHED" | "RETIRED";
  last_metadata_revision: string;
}

interface ManagedOutbox {
  id: string;
  aggregate_id: string;
  payload: unknown;
}

interface FrozenManagedRequest {
  managed_link_id: string;
  idempotency_key: string;
  request_payload: unknown;
  request_sha256: string;
}

interface VerifiedRevision {
  id: string;
  revision_number: string;
  recording_prefix_sha256: string;
  snapshot_sha256: string;
  active_line_mapping: unknown;
  rendered_object_key: string;
  rendered_png_sha256: string;
  rendered_png_byte_size: string;
  verification_result: unknown;
  verified_at: Date;
}

const LifecyclePayloadSchema = z.object({
  managedLinkId: z.string().uuid(),
  drawingDocumentId: z.string().uuid(),
  operation: z.enum(["RETIRE", "REACTIVATE"]),
  targetKind: z.enum(["PROBLEM", "TOPO"]),
  targetId: z.string().uuid(),
  idempotencyKey: z.string().min(1).max(255),
}).strict();
const RevisionPayloadSchema = z.object({
  managedLinkId: z.string().uuid(),
  drawingDocumentId: z.string().uuid(),
  drawingRevisionId: z.string().uuid(),
  operation: z.literal("UPSERT_REVISION"),
  idempotencyKey: z.string().min(1).max(255),
}).strict();
const ManagedPayloadSchema = z.union([LifecyclePayloadSchema, RevisionPayloadSchema]);

function safeVersion(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error("managed RockDB version exceeds the JavaScript bound");
  return parsed;
}

export class RockdevManagedCatalogService {
  constructor(private readonly pool: DatabasePool, private readonly boundary: ManagedCatalogBoundary) {}

  async admit(actorUserId: string, inputValue: CatalogManagedLinkCreateRequest, credential: RockdbRequestCredential) {
    const input = CatalogManagedLinkCreateRequestSchema.parse(inputValue);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`managed-catalog-admission:${input.drawingDocumentId}`]);
      const lines = (await client.query<LocalLine>(`
        SELECT id,drawpile_layer_id::text,stable_code,problem_name,grade_system,grade_value,description,metadata_revision::text,archived_at
        FROM rockdev.topo_lines WHERE drawing_document_id=$1 AND state='ACTIVE' ORDER BY stable_code FOR SHARE
      `, [input.drawingDocumentId])).rows;
      const requested = new Map(input.problems.map((problem) => [problem.rockdevProblemId, problem]));
      if (lines.length !== input.problems.length || lines.some((line) => requested.get(line.id)?.stableCode !== line.stable_code)) {
        throw new Error("managed RockDB admission does not match the complete Rockdev topo problem set");
      }
      const response = await this.boundary.createLink(input, credential);
      if (response.topo.entityId !== input.topoEntityId || response.topo.version !== input.topoVersion ||
          response.state !== "ACTIVE" || response.topo.state !== "PUBLISHED" ||
          response.mappings.length !== input.problems.length ||
          response.mappings.some((mapping) => mapping.state !== "PUBLISHED")) {
        throw new Error("RockDB managed-link response differs from the admission request");
      }
      const insertedLink = (await client.query<{ id: string }>(`
        INSERT INTO rockdev.managed_catalog_links(drawing_document_id,catalog_link_id,accepted_proposal_id,state,
          boulder_catalog_entity_id,catalog_topo_entity_id,catalog_topo_version,visibility,accepted_by_curator_id,accepted_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp())
        ON CONFLICT(drawing_document_id) DO NOTHING
        RETURNING id
      `, [input.drawingDocumentId, response.linkId, input.proposalId, response.state,
        input.boulderEntityId, response.topo.entityId, response.topo.version, input.visibility, actorUserId])).rows[0];
      const localLink = (await client.query<LocalLink>(`
        SELECT id,catalog_link_id,drawing_document_id,accepted_proposal_id,state,boulder_catalog_entity_id,
          catalog_topo_entity_id,catalog_topo_version::text,visibility
        FROM rockdev.managed_catalog_links WHERE drawing_document_id=$1 FOR UPDATE
      `, [input.drawingDocumentId])).rows[0];
      if (!localLink) throw new Error("managed RockDB link insert returned no identity");
      if (localLink.catalog_link_id !== response.linkId || localLink.accepted_proposal_id !== input.proposalId ||
          localLink.state !== response.state || localLink.boulder_catalog_entity_id !== input.boulderEntityId ||
          localLink.catalog_topo_entity_id !== response.topo.entityId ||
          safeVersion(localLink.catalog_topo_version) !== response.topo.version || localLink.visibility !== input.visibility) {
        throw new Error("managed RockDB admission conflicts with the existing local link");
      }
      const responseByLine = new Map(response.mappings.map((mapping) => [mapping.rockdevProblemId, mapping]));
      for (const line of lines) {
        const mapping = responseByLine.get(line.id);
        const admitted = requested.get(line.id);
        if (!mapping || !admitted || mapping.entityId !== admitted.entityId || mapping.version !== admitted.version) {
          throw new Error("RockDB managed problem mapping differs from the admission request");
        }
        await client.query(`INSERT INTO rockdev.managed_catalog_problem_mappings(managed_link_id,topo_line_id,stable_code,
          catalog_problem_entity_id,catalog_version,catalog_state,last_metadata_revision)
          VALUES($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT(managed_link_id,topo_line_id) DO NOTHING`, [localLink.id, line.id, line.stable_code,
          mapping.entityId, mapping.version, mapping.state, line.metadata_revision]);
        const stored = (await client.query<LocalMapping>(`
          SELECT topo_line_id,stable_code,catalog_problem_entity_id,catalog_version::text,catalog_state,
            last_metadata_revision::text
          FROM rockdev.managed_catalog_problem_mappings WHERE managed_link_id=$1 AND topo_line_id=$2
        `, [localLink.id, line.id])).rows[0];
        if (!stored || stored.stable_code !== line.stable_code || stored.catalog_problem_entity_id !== mapping.entityId ||
            safeVersion(stored.catalog_version) !== mapping.version || stored.catalog_state !== mapping.state) {
          throw new Error("managed RockDB admission conflicts with an existing local problem mapping");
        }
      }
      await client.query(`INSERT INTO rockdev.managed_catalog_events(managed_link_id,event_type,idempotency_key,detail)
        VALUES($1,'ACCEPTED',$2,$3::jsonb) ON CONFLICT(idempotency_key) DO NOTHING`,
      [localLink.id, input.idempotencyKey, JSON.stringify({ catalogLinkId: response.linkId, proposalId: input.proposalId })]);
      if (insertedLink) {
        await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
          VALUES($1,'rockdev.catalog.managed_link.accepted','drawing.document',$2,$3::jsonb)`,
        [actorUserId, input.drawingDocumentId, JSON.stringify({ catalogLinkId: response.linkId, proposalId: input.proposalId })]);
      }
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async processNext(): Promise<{ status: "IDLE" | "PUBLISHED" | "RETRY" | "PAUSED" | "DISCONNECTED"; outboxId?: string }> {
    const client = await this.pool.connect();
    let outbox: ManagedOutbox | undefined;
    let workerLocked = false;
    try {
      await client.query("SELECT pg_advisory_lock(hashtext('rockdev-managed-catalog-worker'))");
      workerLocked = true;
      await client.query("BEGIN");
      outbox = (await client.query<ManagedOutbox>(`
        SELECT id::text,aggregate_id,payload FROM rockdev.outbox
        WHERE topic='catalog.managed_revision' AND delivered_at IS NULL
          AND created_at <= clock_timestamp()-(interval '1 second' * least(300,power(2,least(attempts,8))))
        ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1
      `)).rows[0];
      if (!outbox) { await client.query("COMMIT"); return { status: "IDLE" }; }
      const payload = ManagedPayloadSchema.parse(outbox.payload);
      const link = (await client.query<LocalLink>("SELECT * FROM rockdev.managed_catalog_links WHERE id=$1 FOR UPDATE", [outbox.aggregate_id])).rows[0];
      if (!link || payload.managedLinkId !== outbox.aggregate_id || payload.drawingDocumentId !== link.drawing_document_id) {
        throw new Error("managed RockDB outbox identity mismatch");
      }
      if (link.state !== "ACTIVE") {
        await client.query("UPDATE rockdev.outbox SET delivered_at=clock_timestamp(),attempts=attempts+1,last_error=$2 WHERE id=$1::bigint",
          [outbox.id, `managed link is ${link.state.toLocaleLowerCase()}`]);
        await client.query("COMMIT");
        return { status: link.state === "DISCONNECTED" ? "DISCONNECTED" : "PAUSED", outboxId: outbox.id };
      }
      const frozen = (await client.query<FrozenManagedRequest>(`
        SELECT managed_link_id,idempotency_key,request_payload,request_sha256
        FROM rockdev.managed_catalog_requests WHERE outbox_id=$1::bigint FOR SHARE
      `, [outbox.id])).rows[0];
      let request: CatalogManagedRevisionRequest;
      if (frozen) {
        request = CatalogManagedRevisionRequestSchema.parse(frozen.request_payload);
        const requestSha256 = createHash("sha256").update(canonicalJson(request)).digest("hex");
        if (frozen.managed_link_id !== link.id || frozen.idempotency_key !== payload.idempotencyKey ||
            frozen.request_sha256 !== requestSha256 || request.linkId !== link.catalog_link_id ||
            request.idempotencyKey !== payload.idempotencyKey) {
          throw new Error("frozen managed RockDB request identity is invalid");
        }
      } else {
        request = await this.buildRevision(client, link, payload);
        const requestJson = canonicalJson(request);
        const requestSha256 = createHash("sha256").update(requestJson).digest("hex");
        await client.query(`INSERT INTO rockdev.managed_catalog_requests(
          outbox_id,managed_link_id,idempotency_key,request_payload,request_sha256)
          VALUES($1::bigint,$2,$3,$4::jsonb,$5)`,
        [outbox.id, link.id, payload.idempotencyKey, requestJson, requestSha256]);
      }
      await client.query("COMMIT");

      let response;
      try { response = await this.boundary.publishRevision(request); }
      catch (error) {
        if (error instanceof ManagedCatalogConflictError) {
          await client.query("BEGIN");
          await client.query("SELECT id FROM rockdev.outbox WHERE id=$1::bigint FOR UPDATE", [outbox.id]);
          await client.query("UPDATE rockdev.managed_catalog_links SET state='PAUSED_CONFLICT',conflict_detail=$2::jsonb WHERE id=$1",
            [link.id, JSON.stringify(error.response?.conflict ?? { reason: "catalog_version_conflict" })]);
          await this.event(client, link.id, "CONFLICT", payload.idempotencyKey, error.response?.conflict ?? {});
          await client.query("UPDATE rockdev.outbox SET delivered_at=clock_timestamp(),attempts=attempts+1,last_error='RockDB version conflict' WHERE id=$1::bigint", [outbox.id]);
          await client.query("COMMIT");
          return { status: "PAUSED", outboxId: outbox.id };
        }
        if (error instanceof ManagedCatalogDisconnectedError) {
          await client.query("BEGIN");
          await client.query("SELECT id FROM rockdev.outbox WHERE id=$1::bigint FOR UPDATE", [outbox.id]);
          await client.query("UPDATE rockdev.managed_catalog_links SET state='DISCONNECTED',disconnected_at=clock_timestamp(),conflict_detail=NULL WHERE id=$1", [link.id]);
          await this.event(client, link.id, "DISCONNECTED", payload.idempotencyKey, {});
          await client.query("UPDATE rockdev.outbox SET delivered_at=clock_timestamp(),attempts=attempts+1,last_error='managed link disconnected' WHERE id=$1::bigint", [outbox.id]);
          await client.query("COMMIT");
          return { status: "DISCONNECTED", outboxId: outbox.id };
        }
        throw error;
      }
      await client.query("BEGIN");
      const pending = (await client.query<{ delivered_at: Date | null }>(
        "SELECT delivered_at FROM rockdev.outbox WHERE id=$1::bigint FOR UPDATE", [outbox.id])).rows[0];
      if (!pending) throw new Error("managed RockDB outbox row disappeared");
      if (pending.delivered_at) { await client.query("COMMIT"); return { status: "PUBLISHED", outboxId: outbox.id }; }
      const currentLink = (await client.query<LocalLink>(
        "SELECT * FROM rockdev.managed_catalog_links WHERE id=$1 FOR UPDATE", [link.id])).rows[0];
      if (!currentLink || currentLink.state !== "ACTIVE") throw new Error("managed RockDB link changed while publishing");
      await this.applyResponse(client, currentLink, request, response);
      await this.event(client, currentLink.id, "REVISION_APPLIED", payload.idempotencyKey, { sourceRevision: request.sourceRevision });
      await client.query("UPDATE rockdev.outbox SET delivered_at=clock_timestamp(),attempts=attempts+1,last_error=NULL WHERE id=$1::bigint", [outbox.id]);
      await client.query("COMMIT");
      return { status: "PUBLISHED", outboxId: outbox.id };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (outbox) await this.pool.query(`UPDATE rockdev.outbox SET attempts=attempts+1,last_error=$2
        WHERE id=$1::bigint AND delivered_at IS NULL`, [outbox.id, error instanceof Error ? error.message.slice(0, 2_000) : "managed publication failed"])
        .catch(() => undefined);
      return { status: "RETRY", ...(outbox ? { outboxId: outbox.id } : {}) };
    } finally {
      if (workerLocked) await client.query("SELECT pg_advisory_unlock(hashtext('rockdev-managed-catalog-worker'))").catch(() => undefined);
      client.release();
    }
  }

  private async buildRevision(client: PoolClient, link: LocalLink, payload: z.infer<typeof ManagedPayloadSchema>): Promise<CatalogManagedRevisionRequest> {
    const mappings = (await client.query<LocalMapping>(`
      SELECT topo_line_id,stable_code,catalog_problem_entity_id,catalog_version::text,catalog_state,last_metadata_revision::text
      FROM rockdev.managed_catalog_problem_mappings WHERE managed_link_id=$1 ORDER BY stable_code FOR UPDATE
    `, [link.id])).rows;
    const mappingByLine = new Map(mappings.map((mapping) => [mapping.topo_line_id, mapping]));
    const operations: CatalogManagedRevisionOperation[] = [];
    if (payload.operation === "UPSERT_REVISION") {
      await this.requireDrawingSettled(client,link.drawing_document_id);
      const revision = (await client.query<VerifiedRevision>(`
        SELECT revision.id,revision.revision_number::text,revision.recording_prefix_sha256,revision.snapshot_sha256,
          revision.active_line_mapping,revision.rendered_object_key,revision.rendered_png_sha256,
          revision.rendered_png_byte_size::text,revision.verification_result,revision.verified_at
        FROM rockdev.drawing_documents document
        JOIN rockdev.drawing_revisions revision ON revision.id=document.latest_verified_revision_id
        WHERE document.id=$1 AND revision.verified FOR SHARE OF revision
      `, [link.drawing_document_id])).rows[0];
      if (!revision) throw new Error("verified drawing revision was not found");
      const revisionNumber=safeVersion(revision.revision_number);
      operations.push({ operation: "TOPO_UPDATE", expectedCatalogVersion: safeVersion(link.catalog_topo_version),
        render: { drawingRevisionId: revision.id, revisionNumber,
          source:{kind:"DRAWPILE_REVISION_PNG",drawingDocumentId:link.drawing_document_id,drawingRevisionId:revision.id,revisionNumber,
            objectKey:revision.rendered_object_key,sha256:revision.rendered_png_sha256,byteSize:safeVersion(revision.rendered_png_byte_size),
            mimeType:"image/png",recordingPrefixSha256:revision.recording_prefix_sha256,snapshotSha256:revision.snapshot_sha256,
            lineMappingSha256:createHash("sha256").update(canonicalJson(revision.active_line_mapping)).digest("hex")} } });
      const lines = (await client.query<LocalLine>(`
        SELECT id,drawpile_layer_id::text,stable_code,problem_name,grade_system,grade_value,description,metadata_revision::text,archived_at
        FROM rockdev.topo_lines WHERE drawing_document_id=$1 AND state='ACTIVE' ORDER BY stable_code FOR SHARE
      `, [link.drawing_document_id])).rows;
      for (const line of lines) {
        const mapping = mappingByLine.get(line.id);
        if (line.archived_at) {
          if (mapping?.catalog_state === "PUBLISHED") operations.push({ operation: "PROBLEM_RETIRE",
            rockdevProblemId: line.id, expectedCatalogVersion: safeVersion(mapping.catalog_version) });
          continue;
        }
        this.requireProblemComplete(line,revision);
        if (!mapping || safeVersion(mapping.last_metadata_revision) < safeVersion(line.metadata_revision)) {
          const characteristics = await this.characteristics(client, line.id);
          const metadata = { rockdevProblemId: line.id, problemName: line.problem_name, stableCode: line.stable_code,
            grade: line.grade_system && line.grade_value ? { system: line.grade_system, value: line.grade_value } : null,
            description: line.description, characteristics };
          operations.push(mapping ? { operation: "PROBLEM_UPDATE", expectedCatalogVersion: safeVersion(mapping.catalog_version), ...metadata }
            : { operation: "PROBLEM_CREATE", boulderEntityId: link.boulder_catalog_entity_id,
              layerId: line.drawpile_layer_id, visibility: link.visibility, ...metadata });
        }
      }
    } else if (payload.targetKind === "TOPO") {
      if(payload.operation==='REACTIVATE')await this.requireCurrentProblemsComplete(client,link.drawing_document_id);
      operations.push({ operation: payload.operation === "RETIRE" ? "TOPO_RETIRE" : "TOPO_REACTIVATE",
        expectedCatalogVersion: safeVersion(link.catalog_topo_version) });
    } else {
      const mapping = mappingByLine.get(payload.targetId);
      if (!mapping) throw new Error("managed problem mapping was not found");
      if(payload.operation==='REACTIVATE')await this.requireCurrentProblemsComplete(client,link.drawing_document_id,payload.targetId);
      operations.push({ operation: payload.operation === "RETIRE" ? "PROBLEM_RETIRE" : "PROBLEM_REACTIVATE",
        rockdevProblemId: payload.targetId, expectedCatalogVersion: safeVersion(mapping.catalog_version) });
      const revision=(await client.query<VerifiedRevision>(`SELECT revision.id,revision.revision_number::text,revision.recording_prefix_sha256,
        revision.snapshot_sha256,revision.active_line_mapping,revision.rendered_object_key,revision.rendered_png_sha256,
        revision.rendered_png_byte_size::text FROM rockdev.drawing_documents document
        JOIN rockdev.drawing_revisions revision ON revision.id=document.latest_verified_revision_id
        WHERE document.id=$1 AND revision.verified FOR SHARE OF revision`,[link.drawing_document_id])).rows[0];
      if(!revision)throw new Error("verified drawing revision was not found for managed relationship change");
      const revisionNumber=safeVersion(revision.revision_number);
      operations.push({operation:"TOPO_UPDATE",expectedCatalogVersion:safeVersion(link.catalog_topo_version),render:{drawingRevisionId:revision.id,
        revisionNumber,source:{kind:"DRAWPILE_REVISION_PNG",drawingDocumentId:link.drawing_document_id,drawingRevisionId:revision.id,revisionNumber,
          objectKey:revision.rendered_object_key,sha256:revision.rendered_png_sha256,byteSize:safeVersion(revision.rendered_png_byte_size),
          mimeType:"image/png",recordingPrefixSha256:revision.recording_prefix_sha256,snapshotSha256:revision.snapshot_sha256,
          lineMappingSha256:createHash("sha256").update(canonicalJson(revision.active_line_mapping)).digest("hex")}}});
    }
    return CatalogManagedRevisionRequestSchema.parse({ schemaVersion: 1, contract: "topomare.rockdb.managed-revision.v1",
      linkId: link.catalog_link_id, idempotencyKey: payload.idempotencyKey, sourceRevision: payload.idempotencyKey, operations });
  }

  private async requireDrawingSettled(client:PoolClient,drawingDocumentId:string){
    const row=(await client.query<{pending:boolean}>(`SELECT (
      EXISTS(SELECT 1 FROM rockdev.outbox o WHERE o.aggregate_id=document.id
        AND o.topic='drawing.revision.reconcile' AND o.delivered_at IS NULL AND o.settled_at IS NULL)
      OR EXISTS(SELECT 1 FROM rockdev.topo_editor_leases lease WHERE lease.drawing_document_id=document.id AND lease.released_at IS NULL)
      OR EXISTS(SELECT 1 FROM rockdev.topo_editor_launches launch WHERE launch.drawing_document_id=document.id
        AND launch.consumed_at IS NULL AND launch.cancelled_at IS NULL AND launch.expires_at>clock_timestamp())) pending
      FROM rockdev.drawing_documents document WHERE document.id=$1 FOR SHARE`,[drawingDocumentId])).rows[0];
    if(!row||row.pending)throw new Error('Finish editing and wait for drawing verification before managed publication.');
  }

  private requireProblemComplete(line:Pick<LocalLine,'id'|'description'>,revision:VerifiedRevision){
    const blocker=problemPublicationBlocker({problemId:line.id,description:line.description,pending:false,
      verificationResult:revision.verification_result,revision:{revisionId:revision.id,revisionNumber:safeVersion(revision.revision_number),
        renderedPngSha256:revision.rendered_png_sha256,verifiedAt:revision.verified_at.toISOString()}});
    if(blocker)throw new Error(`${line.id}: ${blocker}`);
  }

  private async requireCurrentProblemsComplete(client:PoolClient,drawingDocumentId:string,problemId?:string){
    await this.requireDrawingSettled(client,drawingDocumentId);
    const revision=(await client.query<VerifiedRevision>(`SELECT revision.* FROM rockdev.drawing_documents document
      JOIN rockdev.drawing_revisions revision ON revision.id=document.latest_verified_revision_id
      WHERE document.id=$1 AND revision.verified FOR SHARE OF revision`,[drawingDocumentId])).rows[0];
    if(!revision)throw new Error('Verify drawing content before managed reactivation.');
    const lines=(await client.query<Pick<LocalLine,'id'|'description'>>(`SELECT id,description FROM rockdev.topo_lines
      WHERE drawing_document_id=$1 AND state='ACTIVE' AND archived_at IS NULL
        AND ($2::uuid IS NULL OR id=$2) ORDER BY id FOR SHARE`,[drawingDocumentId,problemId??null])).rows;
    if(!lines.length)throw new Error('Managed reactivation requires a completed problem.');
    for(const line of lines)this.requireProblemComplete(line,revision);
  }

  private async characteristics(client: PoolClient, lineId: string) {
    const rows = (await client.query<{ key: string; value_schema_version: number; payload: unknown }>(`
      SELECT key::text,value_schema_version,payload FROM rockdev.subject_characteristics
      WHERE topo_line_id=$1 AND status='ACTIVE' ORDER BY key
    `, [lineId])).rows;
    return rows.map((row) => CatalogCharacteristicV3Schema.parse({ key: row.key,
      valueSchemaVersion: row.value_schema_version, resolution: "DIRECT", value: row.payload }));
  }

  private async applyResponse(client: PoolClient, link: LocalLink, request: CatalogManagedRevisionRequest,
    response: Awaited<ReturnType<ManagedCatalogBoundary["publishRevision"]>>) {
    if (response.linkId !== link.catalog_link_id || response.state !== "ACTIVE") throw new Error("RockDB returned a different managed link");
    await client.query("UPDATE rockdev.managed_catalog_links SET catalog_topo_version=$2 WHERE id=$1", [link.id, response.topo.version]);
    const operationByLine = new Map(request.operations.filter((operation) => "rockdevProblemId" in operation)
      .map((operation) => [operation.rockdevProblemId, operation]));
    for (const mapping of response.mappings) {
      const operation = operationByLine.get(mapping.rockdevProblemId);
      const line = (await client.query<{ stable_code: string; metadata_revision: string }>(
        "SELECT stable_code,metadata_revision::text FROM rockdev.topo_lines WHERE id=$1", [mapping.rockdevProblemId])).rows[0];
      if (!line) throw new Error("RockDB returned an unknown Rockdev problem mapping");
      await client.query(`INSERT INTO rockdev.managed_catalog_problem_mappings(managed_link_id,topo_line_id,stable_code,
        catalog_problem_entity_id,catalog_version,catalog_state,last_metadata_revision)
        VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(managed_link_id,topo_line_id) DO UPDATE SET catalog_problem_entity_id=EXCLUDED.catalog_problem_entity_id,
          catalog_version=EXCLUDED.catalog_version,catalog_state=EXCLUDED.catalog_state,
          last_metadata_revision=CASE WHEN $8 THEN EXCLUDED.last_metadata_revision
            ELSE rockdev.managed_catalog_problem_mappings.last_metadata_revision END`,
      [link.id, mapping.rockdevProblemId, line.stable_code, mapping.entityId, mapping.version, mapping.state,
        line.metadata_revision, operation?.operation === "PROBLEM_CREATE" || operation?.operation === "PROBLEM_UPDATE"]);
    }
  }

  private async event(client: PoolClient, linkId: string, eventType: string, key: string, detail: unknown) {
    await client.query(`INSERT INTO rockdev.managed_catalog_events(managed_link_id,event_type,idempotency_key,detail)
      VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(idempotency_key) DO NOTHING`, [linkId, eventType, key, canonicalJson(detail)]);
  }
}

export function startManagedCatalogWorker(
  service: Pick<RockdevManagedCatalogService, "processNext">,
  onError: (error: unknown) => void,
  intervalMs = 1_000,
): () => Promise<void> {
  if (!Number.isInteger(intervalMs) || intervalMs < 250 || intervalMs > 60_000) throw new Error("managed RockDB worker interval is invalid");
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> | undefined;
  const cycle = () => {
    if (stopped) return;
    inFlight = (async () => {
      try {
        for (let count = 0; count < 10 && !stopped; count += 1) {
          if ((await service.processNext()).status === "IDLE") break;
        }
      } catch (error) { onError(error); }
      finally {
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
