import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  DrawpileDocumentProvisionAgentResponseSchema,
  DrawpileRouteLayerAgentResponseSchema,
  DrawpileRouteLayerAgentRequestSchema,
  DrawpileRouteLayerRenameAgentResponseSchema,
  DrawpileRouteLayerRenameAgentRequestSchema,
  DrawpileTopoContributionAgentRequestSchema,DrawpileTopoContributionAgentResponseSchema,
  drawpileRouteLayerName,
  DrawingRevisionCheckpointSchema,
  DrawingRevisionRequestSchema,
  type DrawingRevisionCheckpoint,
  type DrawingRevisionRequest,
  type DrawpileRouteLayerRenameAgentRequest,
  canonicalJson,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import { sha256Hex, type VerifiedCommandIdentity } from "./identity.js";
import { NativeProvisionRequestSchema } from "./native-contract.js";
import { ensurePrivateDirectory, preparePrivateStateFile } from "./private-files.js";

const COMMAND_TOPICS = [
  "drawpile.document.provision",
  "drawpile.route_layer.create",
  "drawpile.route_layer.rename",
  "drawpile.topo_contribution.replay",
  "drawpile.export.freeze",
  "drawpile.document.retire",
] as const;

const StoredRowSchema = z
  .object({
    idempotency_key: z.string(),
    command_topic: z.enum(COMMAND_TOPICS),
    payload_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    identity_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    identity_json: z.string(),
    state: z.enum(["PENDING", "COMPLETED"]),
    http_status: z.union([z.literal(200), z.literal(409)]).nullable(),
    result_json: z.string().nullable(),
    result_sha256: z.string().regex(/^[a-f0-9]{64}$/u).nullable(),
  })
  .strict();

export interface StoredCommand {
  idempotencyKey: string;
  commandTopic:
    | "drawpile.document.provision"
    | "drawpile.route_layer.create"
    | "drawpile.route_layer.rename"
    | "drawpile.topo_contribution.replay"
    | "drawpile.export.freeze"
    | "drawpile.document.retire";
  payloadSha256: string;
  identitySha256: string;
  identityJson: string;
  state: "PENDING" | "COMPLETED";
  httpStatus?: 200 | 409;
  result?: unknown;
}

export interface ProvisionEvidence {
  sessionAlias: string;
  photoLayerId: number;
  backgroundBlobSha256: string;
  backgroundPixelSha256: string;
  adminDescriptionSha256: string;
  bootstrapContractSha256: string;
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super("idempotency key is already bound to another command identity");
  }
}

export class DurableCommandStore {
  readonly #database: DatabaseSync;
  readonly #instanceLock: DatabaseSync;
  readonly #reportedCheckpoints = new Set<string>();

  private constructor(database: DatabaseSync, instanceLock: DatabaseSync) {
    this.#database = database;
    this.#instanceLock = instanceLock;
  }

  static async open(stateRoot: string): Promise<DurableCommandStore> {
    await ensurePrivateDirectory(stateRoot);
    const lockPath = join(stateRoot, "instance-lock.sqlite");
    const databasePath = join(stateRoot, "commands.sqlite");
    const lockIdentity = await preparePrivateStateFile(lockPath);
    const databaseIdentity = await preparePrivateStateFile(databasePath);
    if (
      lockIdentity.device === databaseIdentity.device &&
      lockIdentity.inode === databaseIdentity.inode
    ) {
      throw new Error("state database and instance lock must be distinct files");
    }

    const instanceLock = new DatabaseSync(lockPath, { allowExtension: false });
    try {
      instanceLock.exec("PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF;");
      instanceLock.exec(
        "CREATE TABLE IF NOT EXISTS instance_lock (singleton INTEGER PRIMARY KEY CHECK (singleton = 1)) STRICT",
      );
      instanceLock.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;");
    } catch {
      instanceLock.close();
      throw new Error("another Drawpile command-agent instance holds the state root");
    }

    let database: DatabaseSync | undefined;
    try {
      database = new DatabaseSync(databasePath, { allowExtension: false });
      database.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA trusted_schema = OFF;
        PRAGMA foreign_keys = ON;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS commands (
          idempotency_key TEXT PRIMARY KEY,
          command_topic TEXT NOT NULL CHECK (
            command_topic IN (
              'drawpile.document.provision',
              'drawpile.route_layer.create',
              'drawpile.route_layer.rename',
              'drawpile.topo_contribution.replay',
              'drawpile.export.freeze',
              'drawpile.document.retire'
            )
          ),
          payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
          identity_sha256 TEXT NOT NULL CHECK (length(identity_sha256) = 64),
          identity_json TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('PENDING', 'COMPLETED')),
          http_status INTEGER CHECK (http_status IN (200, 409)),
          result_json TEXT,
          result_sha256 TEXT CHECK (result_sha256 IS NULL OR length(result_sha256) = 64),
          drawing_document_id TEXT NOT NULL,
          drawpile_session_ulid TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT,
          CHECK (
            (state = 'PENDING' AND http_status IS NULL AND result_json IS NULL
              AND result_sha256 IS NULL AND completed_at IS NULL)
            OR
            (state = 'COMPLETED' AND http_status IS NOT NULL AND result_json IS NOT NULL
              AND result_sha256 IS NOT NULL AND completed_at IS NOT NULL)
          )
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS commands_provision_evidence
          ON commands (drawing_document_id, drawpile_session_ulid)
          WHERE command_topic = 'drawpile.document.provision' AND state = 'COMPLETED';
        CREATE TABLE IF NOT EXISTS revision_checkpoints (
          idempotency_key TEXT PRIMARY KEY,
          request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
          request_json TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('PENDING', 'CHECKPOINTED', 'RELEASED')),
          result_json TEXT,
          result_sha256 TEXT CHECK (result_sha256 IS NULL OR length(result_sha256) = 64),
          created_at TEXT NOT NULL,
          checkpointed_at TEXT,
          released_at TEXT,
          CHECK (
            (state = 'PENDING' AND result_json IS NULL AND result_sha256 IS NULL
              AND checkpointed_at IS NULL AND released_at IS NULL)
            OR
            (state = 'CHECKPOINTED' AND result_json IS NOT NULL AND result_sha256 IS NOT NULL
              AND checkpointed_at IS NOT NULL AND released_at IS NULL)
            OR
            (state = 'RELEASED' AND result_json IS NOT NULL AND result_sha256 IS NOT NULL
              AND checkpointed_at IS NOT NULL AND released_at IS NOT NULL)
          )
        ) STRICT, WITHOUT ROWID;
      `);
      const schema = database.prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'commands'",
      ).get() as { sql?: unknown } | undefined;
      // Rebuild receipts created before a command kind existed; the CHECK on
      // command_topic is part of the table definition in SQLite.
      if (typeof schema?.sql !== "string" ||
          !COMMAND_TOPICS.every((topic) => (schema.sql as string).includes(`'${topic}'`))) {
        database.exec(`
          BEGIN IMMEDIATE;
          DROP INDEX IF EXISTS commands_provision_evidence;
          ALTER TABLE commands RENAME TO commands_before_topic_upgrade;
          CREATE TABLE commands (
            idempotency_key TEXT PRIMARY KEY,
            command_topic TEXT NOT NULL CHECK (
              command_topic IN (
                'drawpile.document.provision',
                'drawpile.route_layer.create',
                'drawpile.route_layer.rename',
                'drawpile.topo_contribution.replay',
                'drawpile.export.freeze',
                'drawpile.document.retire'
              )
            ),
            payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
            identity_sha256 TEXT NOT NULL CHECK (length(identity_sha256) = 64),
            identity_json TEXT NOT NULL,
            state TEXT NOT NULL CHECK (state IN ('PENDING', 'COMPLETED')),
            http_status INTEGER CHECK (http_status IN (200, 409)),
            result_json TEXT,
            result_sha256 TEXT CHECK (result_sha256 IS NULL OR length(result_sha256) = 64),
            drawing_document_id TEXT NOT NULL,
            drawpile_session_ulid TEXT,
            created_at TEXT NOT NULL,
            completed_at TEXT,
            CHECK (
              (state = 'PENDING' AND http_status IS NULL AND result_json IS NULL
                AND result_sha256 IS NULL AND completed_at IS NULL)
              OR
              (state = 'COMPLETED' AND http_status IS NOT NULL AND result_json IS NOT NULL
                AND result_sha256 IS NOT NULL AND completed_at IS NOT NULL)
            )
          ) STRICT, WITHOUT ROWID;
          INSERT INTO commands SELECT * FROM commands_before_topic_upgrade;
          DROP TABLE commands_before_topic_upgrade;
          CREATE INDEX commands_provision_evidence
            ON commands (drawing_document_id, drawpile_session_ulid)
            WHERE command_topic = 'drawpile.document.provision' AND state = 'COMPLETED';
          COMMIT;
        `);
      }
      return new DurableCommandStore(database, instanceLock);
    } catch (error) {
      database?.close();
      instanceLock.exec("ROLLBACK");
      instanceLock.close();
      throw error;
    }
  }

  recordOrLoad(identity: VerifiedCommandIdentity): StoredCommand {
    if (Buffer.byteLength(identity.identityJson, "utf8") > 262_144) {
      throw new Error("command identity exceeds durable receipt limit");
    }
    const existing = this.#select(identity.request.idempotencyKey);
    if (existing) {
      this.#assertIdentity(existing, identity);
      return existing;
    }
    this.#transaction(() => {
      const raced = this.#select(identity.request.idempotencyKey);
      if (raced) {
        this.#assertIdentity(raced, identity);
        return;
      }
      this.#database
        .prepare(
          `INSERT INTO commands (
             idempotency_key, command_topic, payload_sha256, identity_sha256,
             identity_json, state, drawing_document_id, drawpile_session_ulid, created_at
           ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
        )
        .run(
          identity.request.idempotencyKey,
          identity.request.commandTopic,
          identity.request.payloadSha256,
          identity.identitySha256,
          identity.identityJson,
          identity.request.drawingDocumentId,
          identity.request.commandTopic !== "drawpile.document.provision"
            ? identity.request.drawpileSessionUlid
            : null,
          new Date().toISOString(),
        );
    });
    const inserted = this.#select(identity.request.idempotencyKey);
    if (!inserted) throw new Error("durable command receipt was not committed");
    return inserted;
  }

  complete(
    identity: VerifiedCommandIdentity,
    httpStatus: 200 | 409,
    result: unknown,
  ): StoredCommand {
    const resultJson = canonicalJson(result);
    const resultSha256 = sha256Hex(resultJson);
    if (Buffer.byteLength(resultJson, "utf8") > 65_536) {
      throw new Error("command result exceeds durable receipt limit");
    }
    this.#transaction(() => {
      const current = this.#select(identity.request.idempotencyKey);
      if (!current) throw new Error("command receipt is missing");
      this.#assertIdentity(current, identity);
      if (current.state === "COMPLETED") {
        if (current.httpStatus !== httpStatus || canonicalJson(current.result) !== resultJson) {
          throw new Error("durable result differs from the completed receipt");
        }
        return;
      }
      let sessionUlid: string | null = null;
      if (httpStatus === 200 && identity.request.commandTopic === "drawpile.document.provision") {
        sessionUlid = DrawpileDocumentProvisionAgentResponseSchema.parse(result)
          .drawpileSessionUlid;
      }
      const update = this.#database
        .prepare(
          `UPDATE commands
           SET state = 'COMPLETED', http_status = ?, result_json = ?,
               result_sha256 = ?,
               drawpile_session_ulid = COALESCE(?, drawpile_session_ulid), completed_at = ?
           WHERE idempotency_key = ? AND state = 'PENDING'`,
        )
        .run(
          httpStatus,
          resultJson,
          resultSha256,
          sessionUlid,
          new Date().toISOString(),
          identity.request.idempotencyKey,
        );
      if (update.changes !== 1) throw new Error("durable command completion was not committed");
    });
    const completed = this.#select(identity.request.idempotencyKey);
    if (!completed || completed.state !== "COMPLETED") {
      throw new Error("durable command completion is unavailable");
    }
    return completed;
  }

  hasRouteLayerEvidence(request: DrawpileRouteLayerRenameAgentRequest): boolean {
    const stored = this.#select(`drawpile-layer:${request.lineId}`);
    if (!stored || stored.state !== "COMPLETED" || stored.httpStatus !== 200) return false;
    const creation = DrawpileRouteLayerAgentRequestSchema.parse(JSON.parse(stored.identityJson));
    const receipt = DrawpileRouteLayerAgentResponseSchema.parse(stored.result);
    return sha256Hex(stored.identityJson) === stored.identitySha256 &&
      receipt.payloadSha256 === stored.payloadSha256 && creation.payloadSha256 === stored.payloadSha256 &&
      receipt.drawingDocumentId === request.drawingDocumentId && creation.drawingDocumentId === request.drawingDocumentId &&
      receipt.lineId === request.lineId && receipt.semanticLayerId === request.semanticLayerId && creation.semanticLayerId === request.semanticLayerId &&
      receipt.stableCode === request.stableCode && creation.stableCode === request.stableCode &&
      receipt.drawpileSessionUlid === request.drawpileSessionUlid && creation.drawpileSessionUlid === request.drawpileSessionUlid &&
      receipt.drawpileLayerId === request.drawpileLayerId;
  }

  findProvisionEvidence(
    drawingDocumentId: string,
    drawpileSessionUlid: string,
  ): ProvisionEvidence | undefined {
    const row = this.#database
      .prepare(
        `SELECT result_json, result_sha256, identity_json, identity_sha256, payload_sha256
         FROM commands
         WHERE command_topic = 'drawpile.document.provision'
           AND state = 'COMPLETED' AND http_status = 200
           AND drawing_document_id = ? AND drawpile_session_ulid = ?`,
      )
      .get(drawingDocumentId, drawpileSessionUlid) as {
        result_json?: unknown;
        result_sha256?: unknown;
        identity_json?: unknown;
        identity_sha256?: unknown;
        payload_sha256?: unknown;
      } | undefined;
    if (!row) return undefined;
    if (
      typeof row.result_json !== "string" ||
      typeof row.result_sha256 !== "string" ||
      typeof row.identity_json !== "string" ||
      typeof row.identity_sha256 !== "string" ||
      typeof row.payload_sha256 !== "string"
    ) throw new Error("durable provision evidence row is corrupt");
    let response;
    let request;
    try {
      response = DrawpileDocumentProvisionAgentResponseSchema.parse(
        JSON.parse(row.result_json),
      );
      request = NativeProvisionRequestSchema.parse(JSON.parse(row.identity_json));
    } catch {
      throw new Error("durable provision evidence cannot be parsed");
    }
    if (
      canonicalJson(request) !== row.identity_json ||
      sha256Hex(row.identity_json) !== row.identity_sha256 ||
      canonicalJson(response) !== row.result_json ||
      sha256Hex(row.result_json) !== row.result_sha256 ||
      request.payloadSha256 !== row.payload_sha256 ||
      response.commandTopic !== request.commandTopic ||
      response.idempotencyKey !== request.idempotencyKey ||
      response.payloadSha256 !== request.payloadSha256 ||
      response.drawingDocumentId !== drawingDocumentId ||
      request.drawingDocumentId !== drawingDocumentId ||
      response.drawpileSessionUlid !== drawpileSessionUlid ||
      response.sessionAlias !== request.bootstrapContract.sessionAlias ||
      response.backgroundBlobSha256 !== request.bootstrapContract.backgroundBlobSha256 ||
      response.backgroundPixelSha256 !== request.bootstrapContract.backgroundPixelSha256 ||
      response.adminDescriptionSha256 !== request.bootstrapContract.adminDescriptionSha256 ||
      response.bootstrapContractSha256 !== request.bootstrapContractSha256
    ) {
      throw new Error("durable provision evidence identity is corrupt");
    }
    return {
      sessionAlias: response.sessionAlias,
      photoLayerId: response.photoLayerId,
      backgroundBlobSha256: response.backgroundBlobSha256,
      backgroundPixelSha256: response.backgroundPixelSha256,
      adminDescriptionSha256: response.adminDescriptionSha256,
      bootstrapContractSha256: response.bootstrapContractSha256,
    };
  }

  // A completed retirement receipt means the server no longer hosts this
  // session. Later native commands for it are refused instead of failing late.
  isSessionRetired(drawingDocumentId: string, drawpileSessionUlid: string): boolean {
    return this.#database.prepare(
      `SELECT 1 FROM commands WHERE command_topic = 'drawpile.document.retire'
         AND state = 'COMPLETED' AND http_status = 200
         AND drawing_document_id = ? AND drawpile_session_ulid = ? LIMIT 1`,
    ).get(drawingDocumentId, drawpileSessionUlid) !== undefined;
  }

  // A checkpoint cut that is not released still has its sealed recording in
  // the server's session directory and its revision is not yet delivered.
  hasUnreleasedRevision(drawingDocumentId: string, drawpileSessionUlid: string): boolean {
    const rows = this.#database.prepare(
      "SELECT idempotency_key,request_json FROM revision_checkpoints WHERE state <> 'RELEASED'",
    ).all() as Array<{ idempotency_key?: unknown; request_json?: unknown }>;
    return rows.some((row) => {
      const request = readRevisionRequest(row.request_json);
      if (request) {
        return request.drawingDocumentId === drawingDocumentId ||
          request.drawpileSessionUlid === drawpileSessionUlid;
      }
      // An unreadable checkpoint holds back only the drawing its key names. It used to count for
      // every drawing, so one damaged row would have stopped every session retirement.
      const key = typeof row.idempotency_key === "string" ? row.idempotency_key : "";
      if (key.includes(drawingDocumentId) || key.includes(drawpileSessionUlid)) return true;
      this.#reportUnreadableCheckpoint(key);
      return false;
    });
  }

  /** Idempotency keys of unreleased revision checkpoints whose request cannot be read. */
  unreadableRevisionCheckpoints(): string[] {
    const rows = this.#database.prepare(
      "SELECT idempotency_key,request_json FROM revision_checkpoints WHERE state <> 'RELEASED' ORDER BY idempotency_key",
    ).all() as Array<{ idempotency_key?: unknown; request_json?: unknown }>;
    return rows.filter((row) => !readRevisionRequest(row.request_json))
      .map((row) => typeof row.idempotency_key === "string" ? row.idempotency_key : "");
  }

  #reportUnreadableCheckpoint(key: string): void {
    if (this.#reportedCheckpoints.has(key)) return;
    this.#reportedCheckpoints.add(key);
    console.warn(JSON.stringify({ event: "drawpile-revision-checkpoint-unreadable", idempotencyKey: key.slice(0, 255) }));
  }

  hasRevisionLayerEvidence(request: DrawingRevisionRequest): boolean {
    return request.retainedLines.every((line) => {
      const stored = this.#select(`drawpile-layer:${line.problemId}`);
      if (!stored || stored.state !== "COMPLETED" || stored.httpStatus !== 200) return false;
      const creation = DrawpileRouteLayerAgentRequestSchema.parse(JSON.parse(stored.identityJson));
      const receipt = DrawpileRouteLayerAgentResponseSchema.parse(stored.result);
      return sha256Hex(stored.identityJson) === stored.identitySha256 &&
        creation.payloadSha256 === stored.payloadSha256 &&
        receipt.payloadSha256 === stored.payloadSha256 &&
        creation.drawingDocumentId === request.drawingDocumentId &&
        receipt.drawingDocumentId === request.drawingDocumentId &&
        creation.drawpileSessionUlid === request.drawpileSessionUlid &&
        receipt.drawpileSessionUlid === request.drawpileSessionUlid &&
        creation.lineId === line.problemId && receipt.lineId === line.problemId &&
        creation.semanticLayerId === line.semanticLayerId &&
        receipt.semanticLayerId === line.semanticLayerId &&
        creation.stableCode === line.stableCode && receipt.stableCode === line.stableCode &&
        // The creation receipt retains the original title. A later durable
        // rename may change it; the native checkpoint verifies the current
        // title against this same layer ID before rendering.
        creation.layerName === receipt.layerName &&
        String(receipt.drawpileLayerId) === line.drawpileLayerId;
    });
  }

  /** Every stored revision checkpoint for one document's Drawpile session: key, state and creation (2026-11-22). */
  revisionCheckpointsFor(drawingDocumentId: string, drawpileSessionUlid: string):
    Array<{ idempotencyKey: string; state: string; createdAt: string }> {
    return (this.#database.prepare(`SELECT idempotency_key,state,created_at FROM revision_checkpoints
      WHERE json_extract(request_json,'$.drawingDocumentId')=? AND json_extract(request_json,'$.drawpileSessionUlid')=?
      ORDER BY created_at,idempotency_key LIMIT 4096`).all(drawingDocumentId, drawpileSessionUlid) as Array<{
      idempotency_key: string; state: string; created_at: string }>)
      .map((row) => ({ idempotencyKey: row.idempotency_key, state: row.state, createdAt: row.created_at }));
  }

  revisionLayerNames(request: DrawingRevisionRequest): Map<string, string> | undefined {
    if (!this.hasRevisionLayerEvidence(request)) return undefined;
    for(const contribution of request.attributedContributions??[]){
      const stored=this.#select(`drawpile-contribution:${contribution.contributionId}`);
      if(!stored||stored.commandTopic!=="drawpile.topo_contribution.replay"||stored.state!=="COMPLETED"||stored.httpStatus!==200)
        return undefined;
      const identity=DrawpileTopoContributionAgentRequestSchema.innerType()
        .omit({recordingReadAuthorization:true}).parse(JSON.parse(stored.identityJson));
      const receipt=DrawpileTopoContributionAgentResponseSchema.parse(stored.result);
      const line=request.retainedLines.find(line=>line.problemId===contribution.lineId)!;
      if(canonicalJson(identity)!==stored.identityJson||sha256Hex(stored.identityJson)!==stored.identitySha256||
        identity.payloadSha256!==stored.payloadSha256||receipt.payloadSha256!==stored.payloadSha256||
        identity.drawingDocumentId!==request.drawingDocumentId||receipt.drawingDocumentId!==request.drawingDocumentId||
        identity.drawpileSessionUlid!==request.drawpileSessionUlid||receipt.drawpileSessionUlid!==request.drawpileSessionUlid||
        identity.contributionId!==contribution.contributionId||receipt.contributionId!==contribution.contributionId||
        identity.lineId!==contribution.lineId||receipt.lineId!==contribution.lineId||
        identity.actorUserId!==contribution.actorUserId||receipt.actorUserId!==contribution.actorUserId||
        identity.recordingSha256!==contribution.recordingSha256||receipt.recordingSha256!==contribution.recordingSha256||
        identity.layerName!==contribution.layerName||receipt.layerName!==contribution.layerName||
        receipt.drawpileLayerId!==contribution.drawpileLayerId||identity.replayPolicy!==contribution.replayPolicy||
        identity.semanticLayerId!==line.semanticLayerId||identity.stableCode!==line.stableCode)return undefined;
    }
    const names = new Map(request.retainedLines.map((line) => {
      const stored = this.#select(`drawpile-layer:${line.problemId}`)!;
      const creation = DrawpileRouteLayerAgentRequestSchema.parse(JSON.parse(stored.identityJson));
      return [line.problemId, creation.layerName] as const;
    }));
    const lines = new Map(request.retainedLines.map((line) => [line.problemId, line] as const));
    const renames = this.#database.prepare(`SELECT identity_json,identity_sha256,payload_sha256,
      result_json,result_sha256 FROM commands WHERE command_topic='drawpile.route_layer.rename'
      AND drawing_document_id=? AND drawpile_session_ulid=?
      AND state='COMPLETED' AND http_status=200 ORDER BY created_at,completed_at,idempotency_key`)
      .all(request.drawingDocumentId, request.drawpileSessionUlid) as Array<{
        identity_json: string; identity_sha256: string; payload_sha256: string;
        result_json: string; result_sha256: string;
      }>;
    for (const row of renames) {
      const rawIdentity: unknown = JSON.parse(row.identity_json);
      const parsed = DrawpileRouteLayerRenameAgentRequestSchema.safeParse(rawIdentity);
      const identity = parsed.success ? parsed.data :
        DrawpileRouteLayerRenameAgentRequestSchema.innerType().parse(rawIdentity);
      const line = lines.get(identity.lineId);
      if (!line) continue;
      const receipt = DrawpileRouteLayerRenameAgentResponseSchema.parse(JSON.parse(row.result_json));
      // Earlier native renames retained a duplicated stable code when the
      // submitted label equaled that code. Accept only that exact historical
      // form as evidence; new commands still use the strict current schema.
      const legacyDuplicateTitle = !parsed.success &&
        identity.newLabel === identity.stableCode &&
        identity.newLayerName === `${identity.stableCode} ${identity.stableCode}` &&
        identity.layerName === drawpileRouteLayerName(identity.stableCode, identity.label) &&
        identity.idempotencyKey === `drawpile-rename:${identity.renameId}`;
      if ((!parsed.success && !legacyDuplicateTitle) ||
          canonicalJson(identity) !== row.identity_json ||
          canonicalJson(receipt) !== row.result_json ||
          sha256Hex(row.identity_json) !== row.identity_sha256 ||
          sha256Hex(row.result_json) !== row.result_sha256 ||
          identity.payloadSha256 !== row.payload_sha256 ||
          receipt.payloadSha256 !== row.payload_sha256 ||
          identity.drawingDocumentId !== request.drawingDocumentId ||
          receipt.drawingDocumentId !== request.drawingDocumentId ||
          identity.drawpileSessionUlid !== request.drawpileSessionUlid ||
          receipt.drawpileSessionUlid !== request.drawpileSessionUlid ||
          identity.semanticLayerId !== line.semanticLayerId ||
          receipt.semanticLayerId !== line.semanticLayerId ||
          identity.stableCode !== line.stableCode ||
          receipt.stableCode !== line.stableCode ||
          String(identity.drawpileLayerId) !== line.drawpileLayerId ||
          String(receipt.drawpileLayerId) !== line.drawpileLayerId ||
          receipt.lineId !== identity.lineId || receipt.renameId !== identity.renameId ||
          receipt.layerName !== identity.layerName ||
          receipt.newLayerName !== identity.newLayerName ||
          names.get(line.problemId) !== identity.layerName) return undefined;
      names.set(line.problemId, identity.newLayerName);
    }
    return names;
  }

  recordOrLoadRevision(requestValue: DrawingRevisionRequest): {
    state: "PENDING" | "CHECKPOINTED" | "RELEASED";
    checkpoint?: DrawingRevisionCheckpoint;
  } {
    const request = DrawingRevisionRequestSchema.parse(requestValue);
    const requestJson = canonicalJson(request);
    const requestSha256 = sha256Hex(requestJson);
    this.#transaction(() => {
      const existing = this.#database.prepare(
        "SELECT request_sha256,request_json FROM revision_checkpoints WHERE idempotency_key=?",
      ).get(request.idempotencyKey) as { request_sha256?: unknown; request_json?: unknown } | undefined;
      if (existing) {
        if (existing.request_sha256 !== requestSha256 || existing.request_json !== requestJson) {
          throw new IdempotencyConflictError();
        }
        return;
      }
      this.#database.prepare(`INSERT INTO revision_checkpoints(
        idempotency_key,request_sha256,request_json,state,created_at)
        VALUES(?,?,?,'PENDING',?)`).run(
        request.idempotencyKey,
        requestSha256,
        requestJson,
        new Date().toISOString(),
      );
    });
    return this.#loadRevision(request);
  }

  completeRevision(
    request: DrawingRevisionRequest,
    checkpointValue: DrawingRevisionCheckpoint,
  ): DrawingRevisionCheckpoint {
    const checkpoint = DrawingRevisionCheckpointSchema.parse(checkpointValue);
    const resultJson = canonicalJson(checkpoint);
    const resultSha256 = sha256Hex(resultJson);
    this.#transaction(() => {
      const current = this.#loadRevision(request);
      if (current.state !== "PENDING") {
        if (!current.checkpoint || canonicalJson(current.checkpoint) !== resultJson) {
          throw new IdempotencyConflictError();
        }
        return;
      }
      const updated = this.#database.prepare(`UPDATE revision_checkpoints SET
        state='CHECKPOINTED',result_json=?,result_sha256=?,checkpointed_at=?
        WHERE idempotency_key=? AND state='PENDING'`).run(
        resultJson,
        resultSha256,
        new Date().toISOString(),
        request.idempotencyKey,
      );
      if (updated.changes !== 1) throw new Error("revision checkpoint receipt was not committed");
    });
    return this.#loadRevision(request).checkpoint!;
  }

  releaseRevision(request: DrawingRevisionRequest, checkpointNonce: string): void {
    this.#transaction(() => {
      const current = this.#loadRevision(request);
      if (!current.checkpoint || current.checkpoint.checkpointNonce !== checkpointNonce) {
        throw new IdempotencyConflictError();
      }
      if (current.state === "RELEASED") return;
      const updated = this.#database.prepare(`UPDATE revision_checkpoints SET
        state='RELEASED',released_at=? WHERE idempotency_key=? AND state='CHECKPOINTED'`).run(
        new Date().toISOString(),
        request.idempotencyKey,
      );
      if (updated.changes !== 1) throw new Error("revision release receipt was not committed");
    });
  }

  close(): void {
    this.#database.close();
    if (this.#instanceLock.isTransaction) this.#instanceLock.exec("ROLLBACK");
    this.#instanceLock.close();
  }

  #select(idempotencyKey: string): StoredCommand | undefined {
    const raw = this.#database
      .prepare(
        `SELECT idempotency_key, command_topic, payload_sha256, identity_sha256,
                identity_json, state, http_status, result_json, result_sha256
         FROM commands WHERE idempotency_key = ?`,
      )
      .get(idempotencyKey);
    if (!raw) return undefined;
    const row = StoredRowSchema.parse(raw);
    const result = row.result_json === null ? undefined : JSON.parse(row.result_json);
    if (
      result !== undefined &&
      (canonicalJson(result) !== row.result_json ||
        sha256Hex(row.result_json) !== row.result_sha256)
    ) {
      throw new Error("durable command result integrity is corrupt");
    }
    return {
      idempotencyKey: row.idempotency_key,
      commandTopic: row.command_topic,
      payloadSha256: row.payload_sha256,
      identitySha256: row.identity_sha256,
      identityJson: row.identity_json,
      state: row.state,
      ...(row.http_status === null ? {} : { httpStatus: row.http_status }),
      ...(result === undefined ? {} : { result }),
    };
  }

  #loadRevision(requestValue: DrawingRevisionRequest): {
    state: "PENDING" | "CHECKPOINTED" | "RELEASED";
    checkpoint?: DrawingRevisionCheckpoint;
  } {
    const request = DrawingRevisionRequestSchema.parse(requestValue);
    const row = this.#database.prepare(`SELECT request_sha256,request_json,state,
      result_json,result_sha256 FROM revision_checkpoints WHERE idempotency_key=?`).get(
      request.idempotencyKey,
    ) as {
      request_sha256?: unknown;
      request_json?: unknown;
      state?: unknown;
      result_json?: unknown;
      result_sha256?: unknown;
    } | undefined;
    if (!row || row.request_json !== canonicalJson(request) ||
        row.request_sha256 !== sha256Hex(canonicalJson(request)) ||
        !["PENDING", "CHECKPOINTED", "RELEASED"].includes(String(row.state))) {
      throw new IdempotencyConflictError();
    }
    if (row.state === "PENDING") {
      if (row.result_json !== null || row.result_sha256 !== null) throw new Error("revision receipt is corrupt");
      return { state: "PENDING" };
    }
    if (typeof row.result_json !== "string" || typeof row.result_sha256 !== "string" ||
        sha256Hex(row.result_json) !== row.result_sha256) {
      throw new Error("revision checkpoint result is corrupt");
    }
    const checkpoint = DrawingRevisionCheckpointSchema.parse(JSON.parse(row.result_json));
    if (canonicalJson(checkpoint) !== row.result_json) throw new Error("revision checkpoint is noncanonical");
    return { state: row.state as "CHECKPOINTED" | "RELEASED", checkpoint };
  }

  #assertIdentity(existing: StoredCommand, identity: VerifiedCommandIdentity): void {
    if (
      existing.commandTopic !== identity.request.commandTopic ||
      existing.payloadSha256 !== identity.request.payloadSha256 ||
      existing.identitySha256 !== identity.identitySha256 ||
      existing.identityJson !== identity.identityJson
    ) {
      throw new IdempotencyConflictError();
    }
  }

  #transaction(action: () => void): void {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      action();
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }
}

/** The drawing and session a stored revision request names, or undefined when the row cannot be read. */
function readRevisionRequest(value: unknown): { drawingDocumentId?: unknown; drawpileSessionUlid?: unknown } | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const request = JSON.parse(value) as unknown;
    return request !== null && typeof request === "object" && !Array.isArray(request)
      ? request as { drawingDocumentId?: unknown; drawpileSessionUlid?: unknown }
      : undefined;
  } catch {
    return undefined;
  }
}
