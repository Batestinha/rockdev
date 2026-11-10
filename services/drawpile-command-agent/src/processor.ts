import {
  DrawpileCommandAgentRejectionSchema,
  DrawpileDocumentProvisionAgentResponseSchema,
  DrawpileDocumentRetireAgentResponseSchema,
  DrawpileExportFreezeAgentResponseSchema,
  DrawpileRouteLayerAgentResponseSchema,
  DrawpileRouteLayerRenameAgentResponseSchema,
  DrawpileTopoContributionAgentResponseSchema,
  type DrawpileCommandAgentRejectionCode,
  type DrawpileDocumentRetireAgentRequest,
  type DrawpileSessionRetirementDeferral,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import {
  BackgroundRejectedError,
  type BackgroundReader,
} from "./background.js";
import {
  CommandIdentityError,
  verifyCommandIdentity,
  type VerifiedCommandIdentity,
} from "./identity.js";
import {
  RecordingRejectedError,
  type RecordingReader,
} from "./recording.js";
import type { DrawpileNativeRunner } from "./native-runner.js";
import {
  SessionIdentityMismatchError,
  SessionRetirementDeferredError,
  type DrawpileSessionAdmin,
} from "./session-admin.js";
import {
  DurableCommandStore,
  IdempotencyConflictError,
  type StoredCommand,
} from "./store.js";

const CommandResultSchema = z.union([
  DrawpileDocumentProvisionAgentResponseSchema,
  DrawpileDocumentRetireAgentResponseSchema,
  DrawpileExportFreezeAgentResponseSchema,
  DrawpileRouteLayerAgentResponseSchema,
  DrawpileRouteLayerRenameAgentResponseSchema,
  DrawpileTopoContributionAgentResponseSchema,
  DrawpileCommandAgentRejectionSchema,
]);

export interface CommandHttpResult {
  statusCode: 200 | 409;
  body: z.infer<typeof CommandResultSchema>;
}

export interface CommandProcessorHooks {
  afterReceipt?: (identity: VerifiedCommandIdentity) => void | Promise<void>;
  afterCompletion?: (result: CommandHttpResult) => void | Promise<void>;
}

export class CommandRequestError extends Error {
  constructor() {
    super("command request is invalid");
  }
}

export class CommandServiceBusyError extends Error {
  constructor() {
    super("command service is busy");
  }
}

export class CommandExecutionUnavailableError extends Error {
  constructor() {
    super("command execution is unavailable");
  }
}

// The command is valid but must wait (an editor is connected, a revision cut is
// not released, ...). Nothing is recorded as a result; the caller retries later.
export class CommandDeferredError extends Error {
  constructor(readonly reason: DrawpileSessionRetirementDeferral) {
    super("command execution is deferred");
  }
}

export { IdempotencyConflictError };

export interface CommandProcessor {
  process(input: unknown): Promise<CommandHttpResult>;
}

export class DrawpileCommandProcessor implements CommandProcessor {
  readonly #inFlight = new Map<string, Promise<CommandHttpResult>>();
  readonly #documentTails = new Map<string, Promise<void>>();
  #activeExecutions = 0;
  #accepting = true;

  constructor(
    private readonly store: DurableCommandStore,
    private readonly backgroundReader: BackgroundReader,
    private readonly recordingReader: RecordingReader,
    private readonly runner: DrawpileNativeRunner,
    private readonly maximumConcurrentExecutions: number,
    private readonly hooks: CommandProcessorHooks = {},
    private readonly sessionAdmin?: DrawpileSessionAdmin,
  ) {
    if (
      !Number.isInteger(maximumConcurrentExecutions) ||
      maximumConcurrentExecutions < 1 ||
      maximumConcurrentExecutions > 16
    ) {
      throw new Error("command execution concurrency is invalid");
    }
  }

  async process(input: unknown): Promise<CommandHttpResult> {
    if (!this.#accepting) throw new CommandServiceBusyError();
    let identity: VerifiedCommandIdentity;
    try {
      identity = verifyCommandIdentity(input);
    } catch (error) {
      if (error instanceof IdempotencyConflictError) throw error;
      throw new CommandRequestError();
    }

    let stored: StoredCommand;
    try {
      stored = this.store.recordOrLoad(identity);
    } catch (error) {
      if (error instanceof IdempotencyConflictError) throw error;
      throw new CommandExecutionUnavailableError();
    }
    if (stored.state === "COMPLETED") return parseStoredResult(stored, identity);

    const existing = this.#inFlight.get(identity.request.idempotencyKey);
    if (existing) return existing;
    const execution = this.#execute(identity).finally(() => {
      this.#inFlight.delete(identity.request.idempotencyKey);
    });
    this.#inFlight.set(identity.request.idempotencyKey, execution);
    return execution;
  }

  async drain(): Promise<void> {
    this.#accepting = false;
    while (this.#inFlight.size > 0) {
      await Promise.allSettled([...this.#inFlight.values()]);
    }
  }

  async #execute(identity: VerifiedCommandIdentity): Promise<CommandHttpResult> {
    try {
      await this.hooks.afterReceipt?.(identity);
    } catch {
      throw new CommandExecutionUnavailableError();
    }
    if (this.#activeExecutions >= this.maximumConcurrentExecutions) {
      throw new CommandServiceBusyError();
    }
    this.#activeExecutions += 1;
    try {
      return await this.#withDocumentLock(identity);
    } finally {
      this.#activeExecutions -= 1;
    }
  }

  async #withDocumentLock(identity: VerifiedCommandIdentity): Promise<CommandHttpResult> {
    const documentId = identity.request.drawingDocumentId;
    const previous = this.#documentTails.get(documentId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => current);
    this.#documentTails.set(documentId, tail);
    await previous.catch(() => undefined);
    try {
      return await this.#executeLocked(identity);
    } finally {
      release();
      if (this.#documentTails.get(documentId) === tail) {
        this.#documentTails.delete(documentId);
      }
    }
  }

  async #executeLocked(identity: VerifiedCommandIdentity): Promise<CommandHttpResult> {
    try {
      let result: z.infer<typeof CommandResultSchema>;
      if (identity.request.commandTopic === "drawpile.document.retire") {
        return await this.#retire(identity, identity.request);
      }
      if (identity.request.commandTopic !== "drawpile.document.provision" &&
          this.store.isSessionRetired(identity.request.drawingDocumentId, identity.request.drawpileSessionUlid)) {
        result = rejection(identity, "document_unavailable");
        return await this.#complete(identity, 409, result);
      }
      if (identity.request.commandTopic === "drawpile.document.provision") {
        let background;
        try {
          background = await this.backgroundReader.read(identity.request);
        } catch (error) {
          if (error instanceof BackgroundRejectedError) {
            result = rejection(identity, error.code);
            return await this.#complete(identity, 409, result);
          }
          throw new CommandExecutionUnavailableError();
        }
        try {
          result = CommandResultSchema.parse(
            await this.runner.provision(identity.request, background),
          );
        } catch {
          throw new CommandExecutionUnavailableError();
        } finally {
          background.pixels.fill(0);
        }
      } else if (identity.request.commandTopic === "drawpile.route_layer.create") {
        const evidence = this.store.findProvisionEvidence(
          identity.request.drawingDocumentId,
          identity.request.drawpileSessionUlid,
        );
        if (!evidence) {
          result = rejection(identity, "document_unavailable");
          return await this.#complete(identity, 409, result);
        }
        try {
          result = CommandResultSchema.parse(
            await this.runner.createRouteLayer(identity.request, evidence),
          );
        } catch {
          throw new CommandExecutionUnavailableError();
        }
      } else if (identity.request.commandTopic === "drawpile.route_layer.rename") {
        const evidence = this.store.findProvisionEvidence(
          identity.request.drawingDocumentId,
          identity.request.drawpileSessionUlid,
        );
        if (!evidence || !this.store.hasRouteLayerEvidence(identity.request)) {
          result = rejection(identity, "document_unavailable");
          return await this.#complete(identity, 409, result);
        }
        try {
          result = CommandResultSchema.parse(
            await this.runner.renameRouteLayer(identity.request, evidence),
          );
        } catch {
          throw new CommandExecutionUnavailableError();
        }
      } else if (identity.request.commandTopic === "drawpile.topo_contribution.replay") {
        const evidence = this.store.findProvisionEvidence(
          identity.request.drawingDocumentId,
          identity.request.drawpileSessionUlid,
        );
        if (!evidence) {
          result = rejection(identity, "document_unavailable");
          return await this.#complete(identity, 409, result);
        }
        let recording: Buffer;
        try {
          recording = await this.recordingReader.read(identity.request);
        } catch (error) {
          if (error instanceof RecordingRejectedError) {
            result = rejection(identity, error.code);
            return await this.#complete(identity, 409, result);
          }
          throw new CommandExecutionUnavailableError();
        }
        try {
          result = CommandResultSchema.parse(
            await this.runner.replayTopoContribution(identity.request, evidence, recording),
          );
        } catch {
          throw new CommandExecutionUnavailableError();
        } finally {
          recording.fill(0);
        }
      } else {
        const evidence = this.store.findProvisionEvidence(
          identity.request.drawingDocumentId,
          identity.request.drawpileSessionUlid,
        );
        if (!evidence) {
          result = rejection(identity, "document_unavailable");
          return await this.#complete(identity, 409, result);
        }
        try {
          result = CommandResultSchema.parse(
            await this.runner.freezeExport(identity.request, evidence),
          );
        } catch {
          throw new CommandExecutionUnavailableError();
        }
      }
      assertResultIdentity(identity, result);
      return await this.#complete(identity, result.status === "succeeded" ? 200 : 409, result);
    } catch (error) {
      if (error instanceof CommandExecutionUnavailableError || error instanceof CommandDeferredError) throw error;
      throw new CommandExecutionUnavailableError();
    }
  }

  async #retire(
    identity: VerifiedCommandIdentity,
    request: DrawpileDocumentRetireAgentRequest,
  ): Promise<CommandHttpResult> {
    const evidence = this.store.findProvisionEvidence(
      request.drawingDocumentId,
      request.drawpileSessionUlid,
    );
    if (!evidence) {
      return this.#complete(identity, 409, rejection(identity, "document_unavailable"));
    }
    if (this.store.hasUnreleasedRevision(request.drawingDocumentId, request.drawpileSessionUlid)) {
      throw new CommandDeferredError("revision_checkpoint_unreleased");
    }
    if (!this.sessionAdmin) throw new CommandExecutionUnavailableError();
    let retired;
    try {
      retired = await this.sessionAdmin.retireSession(request.drawpileSessionUlid, evidence.sessionAlias);
    } catch (error) {
      if (error instanceof SessionRetirementDeferredError) throw new CommandDeferredError(error.reason);
      if (error instanceof SessionIdentityMismatchError) {
        return this.#complete(identity, 409, rejection(identity, "session_contract_mismatch"));
      }
      throw new CommandExecutionUnavailableError();
    }
    const result = DrawpileDocumentRetireAgentResponseSchema.parse({
      schemaVersion: 1,
      status: "succeeded",
      commandTopic: request.commandTopic,
      idempotencyKey: request.idempotencyKey,
      payloadSha256: request.payloadSha256,
      drawingDocumentId: request.drawingDocumentId,
      drawpileSessionUlid: request.drawpileSessionUlid,
      sessionAlias: evidence.sessionAlias,
      sessionPresent: retired.sessionPresent,
      verification: {
        serverRelease: "2.3.0",
        protocolVersion: "25.1",
        terminationMethod: "WEB_ADMIN_DELETE_SESSION",
        serverArchiveMode: false,
        editorsConnected: false,
        sessionAbsentAfterRetire: true,
      },
    });
    return this.#complete(identity, 200, result);
  }

  async #complete(
    identity: VerifiedCommandIdentity,
    statusCode: 200 | 409,
    result: z.infer<typeof CommandResultSchema>,
  ): Promise<CommandHttpResult> {
    assertResultIdentity(identity, result);
    let completed: StoredCommand;
    try {
      completed = this.store.complete(identity, statusCode, result);
    } catch {
      throw new CommandExecutionUnavailableError();
    }
    const response = parseStoredResult(completed, identity);
    try {
      await this.hooks.afterCompletion?.(response);
    } catch {
      throw new CommandExecutionUnavailableError();
    }
    return response;
  }
}

function rejection(
  identity: VerifiedCommandIdentity,
  code: DrawpileCommandAgentRejectionCode,
): z.infer<typeof DrawpileCommandAgentRejectionSchema> {
  return DrawpileCommandAgentRejectionSchema.parse({
    schemaVersion: 1,
    status: "rejected",
    commandTopic: identity.request.commandTopic,
    idempotencyKey: identity.request.idempotencyKey,
    payloadSha256: identity.request.payloadSha256,
    code,
  });
}

function parseStoredResult(
  stored: StoredCommand,
  identity: VerifiedCommandIdentity,
): CommandHttpResult {
  if (
    stored.state !== "COMPLETED" ||
    stored.httpStatus === undefined ||
    stored.result === undefined
  ) {
    throw new CommandExecutionUnavailableError();
  }
  let result: z.infer<typeof CommandResultSchema>;
  try {
    result = CommandResultSchema.parse(stored.result);
    assertResultIdentity(identity, result);
  } catch {
    throw new CommandExecutionUnavailableError();
  }
  if (
    (stored.httpStatus === 200) !== (result.status === "succeeded") ||
    (stored.httpStatus === 409) !== (result.status === "rejected")
  ) {
    throw new CommandExecutionUnavailableError();
  }
  return { statusCode: stored.httpStatus, body: result };
}

function assertResultIdentity(
  identity: VerifiedCommandIdentity,
  result: z.infer<typeof CommandResultSchema>,
): void {
  const request = identity.request;
  if (
    result.commandTopic !== request.commandTopic ||
    result.idempotencyKey !== request.idempotencyKey ||
    result.payloadSha256 !== request.payloadSha256
  ) {
    throw new CommandIdentityError();
  }
  if (result.status === "rejected") return;
  if (result.drawingDocumentId !== request.drawingDocumentId) {
    throw new CommandIdentityError();
  }
  if (
    request.commandTopic === "drawpile.document.provision" &&
    (result.commandTopic !== "drawpile.document.provision" ||
      result.sessionAlias !== request.bootstrapContract.sessionAlias ||
      result.bootstrapContractSha256 !== request.bootstrapContractSha256 ||
      result.backgroundBlobSha256 !== request.bootstrapContract.backgroundBlobSha256 ||
      result.backgroundPixelSha256 !== request.bootstrapContract.backgroundPixelSha256 ||
      result.adminDescriptionSha256 !== request.bootstrapContract.adminDescriptionSha256)
  ) {
    throw new CommandIdentityError();
  }
  if (
    request.commandTopic === "drawpile.route_layer.create" &&
    (result.commandTopic !== "drawpile.route_layer.create" ||
      result.drawpileSessionUlid !== request.drawpileSessionUlid ||
      result.lineId !== request.lineId ||
      result.semanticLayerId !== request.semanticLayerId ||
      result.stableCode !== request.stableCode ||
      result.layerName !== request.layerName)
  ) {
    throw new CommandIdentityError();
  }
  if (
    request.commandTopic === "drawpile.route_layer.rename" &&
    (result.commandTopic !== "drawpile.route_layer.rename" ||
      result.drawpileSessionUlid !== request.drawpileSessionUlid ||
      result.lineId !== request.lineId ||
      result.renameId !== request.renameId ||
      result.drawpileLayerId !== request.drawpileLayerId ||
      result.newLayerName !== request.newLayerName ||
      result.semanticLayerId !== request.semanticLayerId ||
      result.stableCode !== request.stableCode ||
      result.layerName !== request.layerName)
  ) {
    throw new CommandIdentityError();
  }
  if (
    request.commandTopic === "drawpile.document.retire" &&
    (result.commandTopic !== "drawpile.document.retire" ||
      result.drawpileSessionUlid !== request.drawpileSessionUlid)
  ) {
    throw new CommandIdentityError();
  }
  if (
    request.commandTopic === "drawpile.export.freeze" &&
    (result.commandTopic !== "drawpile.export.freeze" ||
      result.drawpileSessionUlid !== request.drawpileSessionUlid ||
      result.exportJobId !== request.exportJobId)
  ) {
    throw new CommandIdentityError();
  }
  if (
    request.commandTopic === "drawpile.topo_contribution.replay" &&
    (result.commandTopic !== "drawpile.topo_contribution.replay" ||
      result.contributionId !== request.contributionId ||
      result.drawpileSessionUlid !== request.drawpileSessionUlid ||
      result.lineId !== request.lineId ||
      result.actorUserId !== request.actorUserId ||
      result.recordingSha256 !== request.recordingSha256 ||
      result.layerName !== request.layerName)
  ) {
    throw new CommandIdentityError();
  }
}
