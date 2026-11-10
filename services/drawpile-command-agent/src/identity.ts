import { createHash } from "node:crypto";
import {
  DrawpileDocumentProvisionAgentRequestSchema,
  DrawpileDocumentRetireAgentRequestSchema,
  DrawpileExportFreezeAgentRequestSchema,
  DrawpileRouteLayerAgentRequestSchema,
  DrawpileRouteLayerRenameAgentRequestSchema,
  DrawpileTopoContributionAgentRequestSchema,
  canonicalJson,
  type DrawpileDocumentProvisionAgentRequest,
  type DrawpileDocumentRetireAgentRequest,
  type DrawpileExportFreezeAgentRequest,
  type DrawpileRouteLayerAgentRequest,
  type DrawpileRouteLayerRenameAgentRequest,
  type DrawpileTopoContributionAgentRequest,
} from "@topomare/rockdev-contracts";

export type DrawpileAgentRequest =
  | DrawpileDocumentProvisionAgentRequest
  | DrawpileRouteLayerRenameAgentRequest
  | DrawpileRouteLayerAgentRequest
  | DrawpileTopoContributionAgentRequest
  | DrawpileExportFreezeAgentRequest
  | DrawpileDocumentRetireAgentRequest;

export type ProvisionIdentityRequest = Omit<
  DrawpileDocumentProvisionAgentRequest,
  "backgroundReadAuthorization"
>;
export type ContributionIdentityRequest = Omit<
  DrawpileTopoContributionAgentRequest,
  "recordingReadAuthorization"
>;

export type CommandIdentityRequest =
  | ProvisionIdentityRequest
  | DrawpileRouteLayerRenameAgentRequest
  | DrawpileRouteLayerAgentRequest
  | ContributionIdentityRequest
  | DrawpileExportFreezeAgentRequest
  | DrawpileDocumentRetireAgentRequest;

export interface VerifiedCommandIdentity {
  request: DrawpileAgentRequest;
  identityRequest: CommandIdentityRequest;
  identityJson: string;
  identitySha256: string;
  payloadJsonbText: string;
}

export class CommandIdentityError extends Error {
  constructor() {
    super("command identity is invalid");
  }
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

export function postgresJsonbText(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new CommandIdentityError();
    }
    return String(Object.is(value, -0) ? 0 : value);
  }
  if (typeof value === "string") {
    assertPostgresJsonString(value);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => postgresJsonbText(entry)).join(", ")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [key, entry] of entries) {
      assertPostgresJsonString(key);
      if (entry === undefined) throw new CommandIdentityError();
    }
    entries.sort(([left], [right]) => {
      const leftBytes = Buffer.from(left, "utf8");
      const rightBytes = Buffer.from(right, "utf8");
      return leftBytes.length - rightBytes.length || Buffer.compare(leftBytes, rightBytes);
    });
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}: ${postgresJsonbText(entry)}`)
      .join(", ")}}`;
  }
  throw new CommandIdentityError();
}

export function verifyCommandIdentity(input: unknown): VerifiedCommandIdentity {
  const parsedProvision = DrawpileDocumentProvisionAgentRequestSchema.safeParse(input);
  const parsedRename = DrawpileRouteLayerRenameAgentRequestSchema.safeParse(input);
  const parsedRoute = DrawpileRouteLayerAgentRequestSchema.safeParse(input);
  const parsedContribution = DrawpileTopoContributionAgentRequestSchema.safeParse(input);
  const request: DrawpileAgentRequest = parsedProvision.success
    ? parsedProvision.data
    : parsedRoute.success
      ? parsedRoute.data
      : parsedContribution.success
        ? parsedContribution.data
        : parsedRename.success
          ? parsedRename.data
          : (input as { commandTopic?: unknown } | null)?.commandTopic === "drawpile.document.retire"
            ? DrawpileDocumentRetireAgentRequestSchema.parse(input)
            : DrawpileExportFreezeAgentRequestSchema.parse(input);

  let identityRequest: CommandIdentityRequest;
  let outboxPayload: Record<string, unknown>;
  if (request.commandTopic === "drawpile.document.provision") {
    const { backgroundReadAuthorization: authorization, ...durableRequest } = request;
    const bootstrap = request.bootstrapContract;
    const expectedAdminDescription =
      `topomare-topo-v2 document=${bootstrap.drawingDocumentId} photo=${bootstrap.photoId} ` +
      `backgroundPixelSha256=${bootstrap.backgroundPixelSha256} ` +
      "resetThreshold=0 lockedBackground=true";
    if (
      bootstrap.drawingDocumentId !== request.drawingDocumentId ||
      authorization.photoId !== bootstrap.photoId ||
      authorization.sha256 !== bootstrap.backgroundBlobSha256 ||
      authorization.objectKey !==
        `sha256/${bootstrap.backgroundBlobSha256.slice(0, 2)}/${bootstrap.backgroundBlobSha256}` ||
      bootstrap.adminDescription !== expectedAdminDescription ||
      sha256Hex(bootstrap.adminDescription) !== bootstrap.adminDescriptionSha256 ||
      sha256Hex(postgresJsonbText(bootstrap)) !== request.bootstrapContractSha256
    ) {
      throw new CommandIdentityError();
    }
    identityRequest = durableRequest;
    outboxPayload = {
      drawingDocumentId: bootstrap.drawingDocumentId,
      photoId: bootstrap.photoId,
      backgroundBlobId: bootstrap.backgroundBlobId,
      backgroundBlobSha256: bootstrap.backgroundBlobSha256,
      backgroundPixelSha256: bootstrap.backgroundPixelSha256,
      idempotencyKey: request.idempotencyKey,
      bootstrapContract: bootstrap,
      bootstrapContractSha256: request.bootstrapContractSha256,
    };
  } else if (request.commandTopic === "drawpile.route_layer.create") {
    identityRequest = request;
    outboxPayload = {
      drawingDocumentId: request.drawingDocumentId,
      lineId: request.lineId,
      stableCode: request.stableCode,
      semanticLayerId: request.semanticLayerId,
      label: request.label,
      layerName: request.layerName,
      brushPolicy: request.brushPolicy,
      idempotencyKey: request.idempotencyKey,
    };
  } else if (request.commandTopic === "drawpile.route_layer.rename") {
    identityRequest = request;
    const { schemaVersion: _version, commandTopic: _topic, payloadSha256: _digest,
      drawpileSessionUlid: _session, drawpileLayerId: _layer, ...payload } = request;
    outboxPayload = payload;
  } else if (request.commandTopic === "drawpile.topo_contribution.replay") {
    const { recordingReadAuthorization: authorization, ...durableRequest } = request;
    if (
      authorization.contributionId !== request.contributionId ||
      authorization.sha256 !== request.recordingSha256 ||
      authorization.byteSize !== request.recordingByteSize
    ) {
      throw new CommandIdentityError();
    }
    identityRequest = durableRequest;
    outboxPayload = {
      drawingDocumentId: request.drawingDocumentId,
      lineId: request.lineId,
      contributionId: request.contributionId,
      idempotencyKey: request.idempotencyKey,
    };
  } else if (request.commandTopic === "drawpile.document.retire") {
    identityRequest = request;
    outboxPayload = {
      drawingDocumentId: request.drawingDocumentId,
      drawpileSessionUlid: request.drawpileSessionUlid,
      idempotencyKey: request.idempotencyKey,
    };
  } else {
    identityRequest = request;
    outboxPayload = {
      drawingDocumentId: request.drawingDocumentId,
      exportJobId: request.exportJobId,
      drawpileSessionUlid: request.drawpileSessionUlid,
      idempotencyKey: request.idempotencyKey,
    };
  }

  const payloadJsonbText = postgresJsonbText(outboxPayload);
  if (sha256Hex(payloadJsonbText) !== request.payloadSha256) {
    throw new CommandIdentityError();
  }
  const identityJson = canonicalJson(identityRequest);
  return {
    request,
    identityRequest,
    identityJson,
    identitySha256: sha256Hex(identityJson),
    payloadJsonbText,
  };
}

function assertPostgresJsonString(value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0 || (code >= 0xd800 && code <= 0xdfff)) {
      if (
        code >= 0xd800 && code <= 0xdbff &&
        index + 1 < value.length &&
        value.charCodeAt(index + 1) >= 0xdc00 &&
        value.charCodeAt(index + 1) <= 0xdfff
      ) {
        index += 1;
        continue;
      }
      throw new CommandIdentityError();
    }
  }
}
