import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PlatformPlaceCommandAuthorityRequestV1Schema as Request, PlatformPlaceCommandAuthorityResponseV1Schema as Response,
  PLATFORM_PLACE_COMMAND_AUTHORITY_CONTRACT } from "../src/rockdev-place-command-authority.js";

const binding = { schemaVersion: 1, contract: PLATFORM_PLACE_COMMAND_AUTHORITY_CONTRACT, requestId: randomUUID(),
  commandId: randomUUID(), actorUserId: randomUUID(), projectId: "field-v2", placeId: randomUUID(), placeKind: "SECTOR",
  sourceFeatureId: randomUUID(), operation: "RENAME", expectedSourceProjectVersion: 3, requestSha256: "a".repeat(64), basisSha256: "b".repeat(64) };
const publication = { ...binding, stage: "PUBLICATION" };
const reconciliation = { ...binding, stage: "RECONCILIATION", intakeSha256: "c".repeat(64), sourceProjectVersion: 4 };
const decision = { decisionId: randomUUID(), issuedAt: "2026-09-11T22:00:00Z", expiresAt: "2026-09-11T22:02:00Z",
  permissions: { view: true, curate: false, transition: false, position: false } };
const credential = { purpose: "ROCKDEV_PLACE_COMMAND", leaseId: randomUUID(), actorUserId: binding.actorUserId, projectId: binding.projectId,
  login: "synthetic-native-author", password: "synthetic-native-password-000000000", expiresAt: decision.expiresAt };

describe("versioned place command authority", () => {
  it("separates exact publication and native N+1 reconciliation requests", () => {
    expect(Request.parse(publication)).toEqual(publication);
    expect(Request.parse(reconciliation)).toEqual(reconciliation);
    expect(Request.safeParse({ ...reconciliation, sourceProjectVersion: 5 }).success).toBe(false);
    expect(Request.safeParse({ ...publication, intakeSha256: reconciliation.intakeSha256 }).success).toBe(false);
    expect(Request.safeParse({ ...reconciliation, intakeSha256: undefined }).success).toBe(false);
  });
  it("rejects browser credentials, offline purposes, unknown fields and impossible operations", () => {
    for (const extra of [{ credential: { kind: "BEARER", authorization: "Bearer human" } }, { purpose: "ROCKDEV_OFFLINE_SYNC" },
      { permission: "rockdev.admin" }, { operation: "CONTAINER_GEOMETRY", placeKind: "BOULDER" }, { operation: "BOULDER_POSITION" },
      { expectedSourceProjectVersion: Number.MAX_SAFE_INTEGER }]) {
      expect(Request.safeParse({ ...publication, ...extra }).success).toBe(false);
    }
  });
  it("permits a native credential only on a granted publication with the exact purpose and bindings", () => {
    const allowed = { ...publication, ...decision, granted: true, credential };
    expect(Response.parse(allowed)).toEqual(allowed);
    for (const change of [{ purpose: "ROCKDEV_OFFLINE_SYNC" }, { actorUserId: randomUUID() }, { projectId: "crossed-project" },
      { expiresAt: "2026-09-11T22:01:00Z" }]) {
      expect(Response.safeParse({ ...allowed, credential: { ...credential, ...change } }).success).toBe(false);
    }
    expect(Response.safeParse({ ...reconciliation, ...decision, granted: true, credential }).success).toBe(false);
    expect(Response.safeParse({ ...publication, ...decision, granted: false, reason: "PERMISSION_DENIED", credential }).success).toBe(false);
  });
  it("bounds authority lifetime and preserves full bindings even for denial", () => {
    const denied = { ...reconciliation, ...decision, granted: false, reason: "PERMISSION_DENIED" };
    expect(Response.parse(denied)).toEqual(denied);
    for (const expiresAt of [decision.issuedAt, "2026-09-11T22:02:01Z"]) {
      expect(Response.safeParse({ ...denied, expiresAt }).success).toBe(false);
    }
    expect(Response.safeParse({ ...denied, intakeSha256: undefined }).success).toBe(false);
  });
});
