import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { canonicalJson, PLATFORM_PLACE_COMMAND_AUTHORITY_PATH } from "@topomare/rockdev-contracts";
import { HttpPlatformPlaceCommandAuthority } from "../src/platform-place-command-authority-provider.js";
import { validatePlaceCommandPublication } from "../src/rockdev/mergin-place-command-transport.js";
import { PlaceCommandExecutionDenied } from "../src/rockdev/mergin-place-command-publisher.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const now = new Date("2026-09-11T22:00:00Z"), password = "synthetic-native-password-only-00001";
const token = "synthetic-platform-machine-token-00001";
function publication() {
  const actorId = randomUUID(), placeId = randomUUID(), featureId = randomUUID();
  const basis = { placeId, kind: "SECTOR", parentId: randomUUID(), name: "Original Sector", aggregateRevision: 1, geometryRevision: 1,
    sourceProjectId: "field-v2", sourceFeatureId: featureId, lifecycle: "DEVELOPMENT_STARTED", labelPoint: { type: "Point", coordinates: [-9, 38] },
    footprint: { type: "Polygon", coordinates: [[[-9.1, 37.9], [-8.9, 37.9], [-8.9, 38.1], [-9.1, 38.1], [-9.1, 37.9]]] }, footprintMode: "CURATED" };
  const request = { mutationId: randomUUID(), operation: "RENAME", expectedAggregateRevision: 1, expectedGeometryRevision: 1,
    expectedSourceProjectVersion: 3, reason: "Synthetic current permission check", name: "Corrected Sector" };
  return validatePlaceCommandPublication({ command: { schemaVersion: 1, contract: "topomare.rockdev.place-mergin-command.v1",
    commandId: randomUUID(), placeId, placeKind: "SECTOR", actor: { kind: "PLATFORM_USER", subject: actorId },
    source: { projectId: "field-v2", featureId, fieldSchemaVersion: "rockdev-field-v2" }, request, requestSha256: hash(request),
    status: "queued", statusRevision: 1, createdAt: now.toISOString(), statusAt: now.toISOString() },
    basis, basisSha256: hash(basis), parentFeatureId: randomUUID(), result: { ...basis, name: request.name, aggregateRevision: 2 } });
}
const json = (value: unknown, headers = {}) => new Response(JSON.stringify(value), {
  status: 200, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
});
function decision(request: Record<string, unknown>) {
  const expiresAt = new Date(now.getTime() + 120000).toISOString();
  return { ...request, granted: true, decisionId: randomUUID(), issuedAt: now.toISOString(), expiresAt,
    permissions: { view: true, curate: true, transition: true, position: true },
    ...(request.stage === "PUBLICATION" ? { credential: { purpose: "ROCKDEV_PLACE_COMMAND", leaseId: randomUUID(),
      actorUserId: request.actorUserId, projectId: request.projectId, login: "synthetic-native-author", password, expiresAt } } : {}) };
}
function provider(stage: "PUBLICATION" | "RECONCILIATION", transform: (value: ReturnType<typeof decision>) => unknown = value => value) {
  const requests: Record<string, unknown>[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe(`https://platform.test.invalid${PLATFORM_PLACE_COMMAND_AUTHORITY_PATH}`);
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${token}`);
    const input = JSON.parse(String(init?.body)) as Record<string, unknown>; requests.push(input);
    expect(input).not.toHaveProperty("credential"); expect(input).not.toHaveProperty("password");
    return json(transform(decision(input)));
  });
  const tokenProvider = vi.fn(async () => token);
  return { requests, fetcher, tokenProvider,
    service: new HttpPlatformPlaceCommandAuthority({ origin: "https://platform.test.invalid", stage, tokenProvider, fetchImplementation: fetcher, now: () => now }) };
}
const signal = () => new AbortController().signal;

describe("Platform command authority client", () => {
  it("maps a fresh exact publication response to the publisher without reusing the offline lease contract", async () => {
    const f = provider("PUBLICATION"), input = publication();
    const authority = await f.service.authorizePublication(input, signal());
    expect(authority).toMatchObject({ commandId: input.command.commandId, actorUserId: input.command.actor.subject,
      requestSha256: input.command.requestSha256, basisSha256: input.basisSha256, credential: { password } });
    expect(authority.credential).not.toHaveProperty("purpose");
    expect(f.requests[0]).toMatchObject({ contract: "topomare.platform.rockdev-place-command-authority.v1", stage: "PUBLICATION",
      placeId: input.command.placeId, sourceFeatureId: input.command.source.featureId, operation: "RENAME", expectedSourceProjectVersion: 3 });
    await f.service.authorizePublication(input, signal());
    expect(f.requests[1]?.requestId).not.toBe(f.requests[0]?.requestId);
  });
  it("returns credential-free reconciliation bound to actual intake N+1", async () => {
    const f = provider("RECONCILIATION"), intakeSha256 = "c".repeat(64);
    const result = await f.service.authorizeReconciliation({ publication: publication(), intakeSha256, sourceProjectVersion: 4 }, signal());
    expect(result).toMatchObject({ intakeSha256, sourceProjectVersion: 4 }); expect(result).not.toHaveProperty("credential");
    expect(JSON.stringify(f.requests)).not.toContain(password);
  });
  it.each(["requestId", "commandId", "actorUserId", "placeId", "sourceFeatureId", "projectId", "requestSha256", "basisSha256"])(
    "rejects a crossed %s before treating an allow or deny as authoritative", async key => {
      const changed = key === "projectId" ? "crossed-project" : key.endsWith("Sha256") ? "f".repeat(64) : randomUUID();
      for (const denied of [false, true]) {
        const f = provider("PUBLICATION", value => {
          const crossed: Record<string, unknown> = { ...value, [key]: changed };
          if (denied) { crossed.granted = false; crossed.reason = "PERMISSION_DENIED"; delete crossed.credential; }
          return crossed;
        });
        await expect(f.service.authorizePublication(publication(), signal())).rejects.toMatchObject({ code: "provider_invalid" });
      }
    });
  it("recognizes only a complete current request-bound denial as a permission denial", async () => {
    const f = provider("PUBLICATION", value => {
      const { credential: _credential, ...rest } = value; return { ...rest, granted: false, reason: "PERMISSION_DENIED" };
    });
    await expect(f.service.authorizePublication(publication(), signal())).rejects.toBeInstanceOf(PlaceCommandExecutionDenied);
    const stale = provider("RECONCILIATION", value => ({ ...value, granted: false, reason: "PERMISSION_DENIED", expiresAt: now.toISOString() }));
    await expect(stale.service.authorizeReconciliation({ publication: publication(), intakeSha256: "c".repeat(64), sourceProjectVersion: 4 }, signal()))
      .rejects.toMatchObject({ code: "provider_invalid" });
  });
  it("rejects credentials on reconciliation, crossed intake and insufficient authority lifetime", async () => {
    for (const change of [{ credential: { password } }, { intakeSha256: "d".repeat(64) }, { sourceProjectVersion: 5 },
      { expiresAt: new Date(now.getTime() + 4000).toISOString() }, { issuedAt: new Date(now.getTime() + 60000).toISOString() }]) {
      const f = provider("RECONCILIATION", value => ({ ...value, ...change }));
      await expect(f.service.authorizeReconciliation({ publication: publication(), intakeSha256: "c".repeat(64), sourceProjectVersion: 4 }, signal())).rejects.toThrow();
    }
  });
  it("refuses a provider configured for the other service stage before acquiring a token", async () => {
    const publicationProvider = provider("PUBLICATION"), intakeProvider = provider("RECONCILIATION");
    await expect(intakeProvider.service.authorizePublication(publication(), signal())).rejects.toMatchObject({ code: "wrong_stage" });
    await expect(publicationProvider.service.authorizeReconciliation({ publication: publication(), intakeSha256: "c".repeat(64), sourceProjectVersion: 4 }, signal()))
      .rejects.toMatchObject({ code: "wrong_stage" });
    expect(publicationProvider.tokenProvider).not.toHaveBeenCalled(); expect(intakeProvider.tokenProvider).not.toHaveBeenCalled();
  });
  it("bounds a stalled token provider and a stalled response body, and cancels the body", async () => {
    for (const stall of ["token", "body"]) {
      let cancelled = false;
      const f = new HttpPlatformPlaceCommandAuthority({ origin: "https://platform.test.invalid", stage: "PUBLICATION", timeoutMs: 250,
        tokenProvider: async () => stall === "token" ? new Promise<string>(() => undefined) : token,
        fetchImplementation: async () => new Response(new ReadableStream({ cancel: () => { cancelled = true; } }),
          { headers: { "content-type": "application/json", "cache-control": "no-store" } }), now: () => now });
      await expect(f.authorizePublication(publication(), signal())).rejects.toMatchObject({ code: "provider_unavailable" });
      if (stall === "body") expect(cancelled).toBe(true);
    }
  });
  it("stops a streamed oversized response at the byte bound and sanitizes upstream failures", async () => {
    let cancelled = false, chunks = 0;
    const fetcher: typeof fetch = async () => new Response(new ReadableStream({
      pull: controller => { chunks++; controller.enqueue(new Uint8Array(10000)); }, cancel: () => { cancelled = true; },
    }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
    const f = new HttpPlatformPlaceCommandAuthority({ origin: "https://platform.test.invalid", stage: "PUBLICATION",
      tokenProvider: async () => token, fetchImplementation: fetcher, now: () => now });
    await expect(f.authorizePublication(publication(), signal())).rejects.toMatchObject({ code: "provider_invalid" });
    expect(cancelled).toBe(true); expect(chunks).toBeLessThanOrEqual(3);
    const failed = new HttpPlatformPlaceCommandAuthority({ origin: "https://platform.test.invalid", stage: "PUBLICATION",
      tokenProvider: async () => { throw new Error(password); } });
    await expect(failed.authorizePublication(publication(), signal())).rejects.toMatchObject({ message: "Platform command authority could not be verified" });
  });
});
