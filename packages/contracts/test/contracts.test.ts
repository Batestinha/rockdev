import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalPlatformRockdevAuthorizationDecisionV1,
  CatalogProposalEnvelopeV1Schema,
  CatalogProposalEnvelopeV2Schema,
  requireCatalogCapabilitiesV2,
  CATALOG_PROPOSAL_V2_CONTRACT,
  CATALOG_V2_FAMILY_CONTRACTS,
  PlatformRockdevAuthorizationRequestV1Schema,
  PlatformRockdevAuthorizationResponseV1Schema,
  RockdevCatalogEvidenceRequestV1Schema,
  RockdevCatalogEvidenceResponseV1Schema,
  RockdevCatalogSourceReceiptV1Schema,
  RockdevCatalogSourceRequestV1Schema,
} from "../src/index.js";

const USER_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const ENTITY_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const PROPOSAL_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c";
const REQUEST_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";

describe("Rockdev-owned provider contracts", () => {
  it("requires every exact V2 family before sending a current proposal", () => {
    const envelope = CatalogProposalEnvelopeV2Schema.parse({ ...baseProposal(), schemaVersion: 2, contract: CATALOG_PROPOSAL_V2_CONTRACT });
    const capabilities = { schemaVersion: 2, contract: "topomare.rockdb.catalog-capabilities.v2", proposalContract: CATALOG_PROPOSAL_V2_CONTRACT,
      families: [{ family: "PLACE", contract: CATALOG_V2_FAMILY_CONTRACTS.PLACE }] };
    expect(requireCatalogCapabilitiesV2(envelope, capabilities)).toEqual(capabilities);
    expect(() => requireCatalogCapabilitiesV2(envelope, { ...capabilities, families: [] })).toThrow(/required PLACE/);
    expect(() => requireCatalogCapabilitiesV2(envelope, { ...capabilities, schemaVersion: 1 })).toThrow();
    expect(() => requireCatalogCapabilitiesV2(envelope, { ...capabilities, families: [{ family: "PLACE", contract: "unknown" }] })).toThrow();
  });

  it("pins the separate Platform authorization contract and exact permission enum", () => {
    const request = {
      schemaVersion: 1,
      contract: "topomare.platform.rockdev-request-authorization.v1",
      requestId: REQUEST_ID,
      method: "POST",
      path: "/v1/rockdev/sites",
      credential: { kind: "BEARER", authorization: "Bearer browser-or-api-token" },
      permissionKey: "rockdev.location.create",
    };
    expect(PlatformRockdevAuthorizationRequestV1Schema.parse(request)).toEqual(request);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request,
      permissionKey: "catalog.review",
    }).success).toBe(false);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request,
      resourceType: "rockdev.site",
      resourceId: ENTITY_ID,
    }).success).toBe(false);
  });

  it("requires request-bound, expiring authorization decisions", () => {
    const response = {
      schemaVersion: 1,
      contract: "topomare.platform.rockdev-request-authorization.v1",
      requestId: REQUEST_ID,
      allowed: true,
      actor: { topomareUserId: USER_ID, displayName: "Developer", credentialKind: "BEARER" },
      evidence: {
        decisionId: ENTITY_ID,
        issuedAt: "2026-08-20T12:00:00.000Z",
        expiresAt: "2026-08-20T12:05:00.000Z",
        decisionSha256: "a".repeat(64),
      },
    };
    expect(PlatformRockdevAuthorizationResponseV1Schema.safeParse(response).success).toBe(true);
    expect(PlatformRockdevAuthorizationResponseV1Schema.safeParse({
      ...response,
      evidence: { ...response.evidence, expiresAt: response.evidence.issuedAt },
    }).success).toBe(false);
  });

  it("limits the target-044 machine delegation to the reviewed rollout routes", () => {
    const credential = {
      kind: "MACHINE_DELEGATION" as const,
      authorization: `Bearer ${Buffer.alloc(32, 3).toString("base64url")}`,
    };
    const request = {
      schemaVersion: 1 as const,
      contract: "topomare.platform.rockdev-request-authorization.v1" as const,
      requestId: REQUEST_ID,
      permissionKey: "rockdev.admin" as const,
      credential,
    };
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request,
      method: "POST",
      path: "/v1/rockdev/dgt-acquisition/credential-validations",
    }).success).toBe(true);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request,
      method: "GET",
      path: `/v2/rockdev/detector-generation-profiles?areaPlaceId=${ENTITY_ID}`,
    }).success).toBe(false);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request, method: "GET", path: `/v3/rockdev/detector/generation-profiles?areaPlaceId=${ENTITY_ID}`,
    }).success).toBe(false);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request, credential: { kind: "BEARER", authorization: "Bearer opaque-current-platform-credential" },
      method: "GET", path: `/v3/rockdev/detector/generation-profiles?areaPlaceId=${ENTITY_ID}`,
    }).success).toBe(true);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request,
      method: "POST",
      path: "/v2/rockdev/places/regions",
      permissionKey: "rockdev.admin",
    }).success).toBe(true);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request,
      method: "POST",
      path: "/v2/rockdev/place-geometry-previews",
      permissionKey: "rockdev.location.create",
    }).success).toBe(true);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request,
      method: "POST",
      path: `/v2/rockdev/place-geometry-previews/${ENTITY_ID}/confirmations`,
      permissionKey: "rockdev.location.create",
    }).success).toBe(true);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request,
      method: "POST",
      path: "/v2/rockdev/places/regions",
      permissionKey: "rockdev.curate",
    }).success).toBe(false);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request,
      method: "DELETE",
      path: "/v1/rockdev/dgt-acquisition/credential-validations",
    }).success).toBe(false);
    expect(PlatformRockdevAuthorizationRequestV1Schema.safeParse({
      ...request,
      method: "POST",
      path: "/v1/rockdev/detector-corrections",
    }).success).toBe(false);
  });

  it("matches Platform's published Rockdev decision fixture digest", () => {
    const request = PlatformRockdevAuthorizationRequestV1Schema.parse({
      schemaVersion: 1,
      contract: "topomare.platform.rockdev-request-authorization.v1",
      requestId: "66666666-6666-4666-8666-666666666666",
      method: "POST",
      path: "/v1/rockdev/sites",
      credential: {
        kind: "BROWSER_SESSION",
        cookie: "__Host-topomare-session=session-token; __Host-topomare-csrf=csrf-token",
        host: "rockdev.topomare.test",
        origin: "https://rockdev.topomare.test",
        csrf: "csrf-token",
      },
      permissionKey: "rockdev.location.create",
    });
    const response = PlatformRockdevAuthorizationResponseV1Schema.parse({
      schemaVersion: 1,
      contract: "topomare.platform.rockdev-request-authorization.v1",
      requestId: request.requestId,
      allowed: true,
      actor: {
        topomareUserId: "77777777-7777-4777-8777-777777777777",
        displayName: "Rock Developer",
        credentialKind: "BROWSER_SESSION",
      },
      evidence: {
        decisionId: "88888888-8888-4888-8888-888888888888",
        issuedAt: "2026-08-20T12:00:00.000Z",
        expiresAt: "2026-08-20T12:01:00.000Z",
        decisionSha256: "55ead5ed80cd27fe5419ed749973dbaf88f17bf90f9587f93e87ef61122fd104",
      },
    });
    expect(createHash("sha256")
      .update(canonicalPlatformRockdevAuthorizationDecisionV1(request, response))
      .digest("hex"))
      .toBe("55ead5ed80cd27fe5419ed749973dbaf88f17bf90f9587f93e87ef61122fd104");
  });

  it("binds Catalog evidence to the exact proposal payload and import request", () => {
    const request = evidenceRequest();
    expect(RockdevCatalogEvidenceRequestV1Schema.parse(request)).toEqual(request);
    const topo = evidenceTopo();
    const response = {
      schemaVersion: 1,
      contract: "topomare.rockdev.catalog-evidence.v1",
      requestId: REQUEST_ID,
      proposalId: PROPOSAL_ID,
      proposalPayloadSha256: "9".repeat(64),
      generatedAt: "2026-08-20T12:00:00.000Z",
      expiresAt: "2026-08-20T12:05:00.000Z",
      topos: [topo],
      evidenceSha256: "a".repeat(64),
    };
    expect(RockdevCatalogEvidenceResponseV1Schema.safeParse(response).success).toBe(true);
    expect(RockdevCatalogEvidenceResponseV1Schema.safeParse({ ...response, topos: [topo, topo] }).success)
      .toBe(false);
  });

  it("requires strict source requests and receipt evidence", () => {
    const source = evidenceTopo().photoSource;
    const request = {
      schemaVersion: 1,
      contract: "topomare.rockdev.catalog-source.v1",
      copyRequest: {
        schemaVersion: 1,
        requestId: REQUEST_ID,
        proposalId: PROPOSAL_ID,
        topoLocalRef: "topo-1",
        source,
      },
    };
    expect(RockdevCatalogSourceRequestV1Schema.safeParse(request).success).toBe(true);
    const receipt = {
      schemaVersion: 1,
      contract: "topomare.rockdev.catalog-source.v1",
      requestId: REQUEST_ID,
      copyRequestSha256: "1".repeat(64),
      sourceObjectKey: source.objectKey,
      sha256: source.sha256,
      byteSize: source.byteSize,
      mimeType: source.mimeType,
      width: source.width,
      height: source.height,
      canonicalPixelSha256: source.canonicalPixelSha256,
      pixelDecoderSha256: source.pixelDecoderSha256,
      servedAt: "2026-08-20T12:00:00.000Z",
      receiptSha256: "2".repeat(64),
    };
    expect(RockdevCatalogSourceReceiptV1Schema.safeParse(receipt).success).toBe(true);
    expect(RockdevCatalogSourceReceiptV1Schema.safeParse({ ...receipt, localPath: "/tmp/source" }).success)
      .toBe(false);
  });

  it("retains only the RockDB proposal shape needed by sealed promotion snapshots", () => {
    expect(CatalogProposalEnvelopeV1Schema.safeParse(baseProposal()).success).toBe(true);
    expect(CatalogProposalEnvelopeV1Schema.safeParse({ ...baseProposal(), submittedByEmail: "x@y" }).success)
      .toBe(false);
  });
});

function evidenceRequest() {
  return {
    schemaVersion: 1 as const,
    contract: "topomare.rockdev.catalog-evidence.v1" as const,
    requestId: REQUEST_ID,
    proposalId: PROPOSAL_ID,
    proposalPayloadSha256: "9".repeat(64),
    importRequest: {
      schemaVersion: 1 as const,
      idempotencyKey: "rockdev-import-1",
      topos: [{
        localRef: "topo-1",
        photoRightsStatement: "Contributor grants publication rights.",
        exportRightsStatement: "Reviewed export may be published.",
      }],
    },
  };
}

function evidenceTopo() {
  const photoDigest = "b".repeat(64);
  const exportDigest = "d".repeat(64);
  return {
    localRef: "topo-1",
    sourceSnapshotId: USER_ID,
    photoSource: {
      kind: "ROCKDEV_PHOTO" as const,
      protectedPhotoId: USER_ID,
      blobId: ENTITY_ID,
      sourceLocator: { kind: "DIRECT_PROTECTED_UPLOAD" as const, uploadId: PROPOSAL_ID },
      objectKey: `protected/sha256/bb/${photoDigest}`,
      sha256: photoDigest,
      byteSize: 100,
      mimeType: "image/jpeg" as const,
      width: 10,
      height: 20,
      canonicalPixelSha256: "c".repeat(64),
      pixelDecoderSha256: "e".repeat(64),
    },
    exportSource: {
      kind: "DRAWPILE_TOPO_PNG" as const,
      drawingDocumentId: USER_ID,
      drawingExportBundleId: ENTITY_ID,
      exportArtifactId: PROPOSAL_ID,
      objectKey: `sha256/dd/${exportDigest}`,
      sha256: exportDigest,
      byteSize: 200,
      mimeType: "image/png" as const,
      exportBundleSha256: "e".repeat(64),
      exportManifestSha256: "f".repeat(64),
      lineMappingSha256: "8".repeat(64),
    },
    lines: [{
      rockdevLineId: ENTITY_ID,
      semanticLayerId: "line-1",
      drawpileLayerId: 1,
      problem: { kind: "SOURCE" as const, localRef: "problem-1" },
      label: "Orange arete",
      sortOrder: 0,
    }],
    lineMappingSha256: "8".repeat(64),
  };
}

function baseProposal() {
  return {
    schemaVersion: 1 as const,
    sourceSystem: "ROCKDEV" as const,
    sourceRecordId: "site-1",
    sourceVersion: "aggregate-1",
    idempotencyKey: "rockdev-site-1-aggregate-1",
    submittedByUserId: USER_ID,
    changes: [{
      entityKind: "PLACE" as const,
      localRef: "place-1",
      placeKind: "AREA" as const,
      name: "Test Area",
      aliases: [],
      location: { type: "Point" as const, coordinates: [-9.14, 38.72] as [number, number] },
      visibility: "MEMBERS" as const,
    }],
    provenance: [{ kind: "FIELD_OBSERVATION" as const, reference: "observation-1" }],
  };
}
