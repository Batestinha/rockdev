import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { canonicalJson } from "@topomare/rockdev-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  RockdevDgtAcquisitionError,
  RockdevDgtAcquisitionService,
} from "../src/rockdev/dgt-acquisition-service.js";

const validationId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
const checkedAt = "2026-09-03T10:00:00.000Z";

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function evidence() {
  const unsigned = {
    validationId,
    credentialVersion: 7,
    result: "VALID" as const,
    checkedAt,
  };
  return { ...unsigned, evidenceSha256: digest(unsigned), replayed: false };
}

describe("DGT credential validation evidence", () => {
  it("reads completion by immutable validation request ID", async () => {
    const pool = {
      query: vi.fn().mockImplementation((sql: string) => {
        expect(sql).toContain("evidence.mutation_id = request.id");
        return Promise.resolve({ rows: [{
          id: validationId,
          requested_at: new Date("2026-09-03T09:59:00.000Z"),
          credential_version: "7",
          result: "VALID",
          checked_at: new Date(checkedAt),
          evidence_sha256: evidence().evidenceSha256,
        }] });
      }),
    };
    await expect(new RockdevDgtAcquisitionService(pool as never)
      .credentialValidation(actorId, validationId)).resolves.toEqual({
        validationId,
        state: "COMPLETED",
        requestedAt: "2026-09-03T09:59:00.000Z",
        credentialVersion: 7,
        result: "VALID",
        checkedAt,
        evidenceSha256: evidence().evidenceSha256,
      });
  });

  it("validates the canonical digest and reports an idempotent replay", async () => {
    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{ actor_user_id: actorId }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{
          credential_version: "7",
          result: "VALID",
          checked_at: new Date(checkedAt),
          evidence_sha256: evidence().evidenceSha256,
        }] }),
    };
    await expect(new RockdevDgtAcquisitionService(pool as never)
      .completeCredentialValidation(evidence())).resolves.toMatchObject({ replayed: true });
  });

  it("rejects validation evidence whose digest does not bind its fields", async () => {
    const pool = { query: vi.fn() };
    await expect(new RockdevDgtAcquisitionService(pool as never)
      .completeCredentialValidation({ ...evidence(), evidenceSha256: "0".repeat(64) }))
      .rejects.toMatchObject<RockdevDgtAcquisitionError>({ code: "agent_submission_mismatch" });
    expect(pool.query).not.toHaveBeenCalled();
  });
});

describe("DGT catalog mainland review", () => {
  it("treats a reviewed collection extent as mainland when it intersects the boundary", async () => {
    const policyId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d03";
    const mutationId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d04";
    const snapshotId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d05";
    const extent = {
      type: "Polygon" as const,
      coordinates: [[[-9.84, 36.56], [-5.86, 36.56], [-5.86, 42.34],
        [-9.84, 42.34], [-9.84, 36.56]]],
    };
    const normalized = {
      providerCollectionId: "MDT-50cm",
      title: "LiDAR — MDT 50 cm",
      extent,
    };
    const collection = {
      snapshotId,
      observedAt: checkedAt,
      ...normalized,
      normalizedCollectionSha256: digest(normalized),
      reviewStatus: "REVIEW_REQUIRED" as const,
    };
    const catalogSha256 = digest({
      collections: [{ ...normalized, normalizedCollectionSha256: collection.normalizedCollectionSha256 }],
    });
    const query = vi.fn().mockImplementation((sql: string, parameters?: unknown[]) => {
      if (sql === "BEGIN" || sql === "COMMIT") return Promise.resolve({ rows: [] });
      if (sql.includes("SELECT DISTINCT ON")) return Promise.resolve({ rows: [{
        id: policyId,
        provider_collection_id: "MDT-50cm",
        provider_catalog_sha256: catalogSha256,
      }] });
      if (sql.includes("ST_Intersects")) return Promise.resolve({ rows: [{ intersects: true }] });
      if (sql.includes("INSERT INTO rockdev.dgt_catalog_snapshots")) {
        return Promise.resolve({ rows: [{ id: parameters![0] }] });
      }
      if (sql.includes("INSERT INTO rockdev.dgt_collection_snapshots")) {
        expect(parameters?.[6]).toBe("DOWNLOADABLE");
        expect(parameters?.[7]).toBe(policyId);
        return Promise.resolve({ rows: [] });
      }
      throw new Error(`unexpected query: ${sql}`);
    });
    const client = { query, release: vi.fn() };
    const pool = { connect: vi.fn().mockResolvedValue(client) };
    await expect(new RockdevDgtAcquisitionService(pool as never).submitCatalogSnapshot({
      schemaVersion: 1,
      contract: "topomare.rockdev.dgt-cdd-agent.v1",
      mutationId,
      observedAt: checkedAt,
      agentImageDigest: `sha256:${"d".repeat(64)}`,
      catalogSha256,
      collections: [collection],
    })).resolves.toMatchObject({ replayed: false });
    expect(query.mock.calls.some(([sql]) => String(sql).includes("ST_Covers"))).toBe(false);
  });
});

describe("DGT acquisition queue", () => {
  it("materializes acquisition eligibility before reading preview and network queues", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const service = new RockdevDgtAcquisitionService({ query } as never);

    await expect(service.nextPreviewRequest()).resolves.toBeUndefined();
    await expect(service.networkWorkPending()).resolves.toBe(false);
    const eligibilityQueries=query.mock.calls.filter(([sql])=>String(sql).includes("eligible_ids AS MATERIALIZED"));
    expect(eligibilityQueries).toHaveLength(2);
    for (const [sql] of eligibilityQueries) {
      expect(String(sql)).toContain("automatic_frontier AS MATERIALIZED");
      expect(String(sql)).toContain("eligible_ids AS MATERIALIZED");
      expect(String(sql)).not.toContain("NOT rockdev.scanning_acquisition_allowed");
    }
  });

  it("reads an empty queue without mixing text progress values with integer fallbacks", async () => {
    const query = vi.fn().mockImplementation((sql: string) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql.includes("pg_advisory_xact_lock") || sql === 'SELECT singleton FROM rockdev.scanning_control FOR UPDATE') {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("WHERE latest.state IN") || sql.includes("WITH batches AS MATERIALIZED") || sql.includes("dgt_claim_live(id)")) return Promise.resolve({ rows: [], rowCount: 0 });
      if (sql.includes("WHERE job.id=ANY")) {
        expect(sql).toContain("progress.completed_item_count");
        expect(sql).toContain("progress.actual_bytes");
        expect(sql).not.toMatch(/coalesce\(progress\.(?:completed_item_count|actual_bytes),\s*0\)/iu);
        return Promise.resolve({ rows: [] });
      }
      throw new Error(`unexpected query: ${sql}`);
    });
    const client = { query, release: vi.fn() };
    const pool = { connect: vi.fn().mockResolvedValue(client) };

    await expect(new RockdevDgtAcquisitionService(pool as never)
      .nextAcquisitionJob("018fd3dd-7f55-7c33-b2c7-66c6f7f14d06"))
      .resolves.toBeUndefined();
    expect(client.release).toHaveBeenCalledOnce();
  });
});

describe("DGT immutable evidence locking", () => {
  it("serializes confirmation without requesting mutation privileges", async () => {
    const previewId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d07";
    const mutationId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d08";
    const inventorySha256 = "1".repeat(64);
    const policySetSha256 = "2".repeat(64);
    const query = vi.fn().mockImplementation((sql: string, parameters?: unknown[]) => {
      if (sql === "BEGIN" || sql === "COMMIT") return Promise.resolve({ rows: [] });
      if (sql.includes("pg_advisory_xact_lock")) {
        expect(parameters).toEqual([`rockdev:dgt:preview:${previewId}`]);
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("SELECT actor_user_id")) {
        return Promise.resolve({ rows: [{ actor_user_id: actorId }] });
      }
      if (sql.includes("SELECT id, request_sha256 FROM rockdev.dgt_acquisition_jobs")) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("SELECT DISTINCT policy.agent_image_digest")) {
        return Promise.resolve({ rows: [{ agent_image_digest: `sha256:${"3".repeat(64)}` }] });
      }
      if (sql.includes("INSERT INTO rockdev.dgt_acquisition_")) {
        return Promise.resolve({ rows: [] });
      }
      throw new Error(`unexpected query: ${sql}`);
    });
    const client = { query, release: vi.fn() };
    const service = new RockdevDgtAcquisitionService({
      connect: vi.fn().mockResolvedValue(client),
    } as never);
    Object.defineProperty(service, "loadPreview", { value: vi.fn().mockResolvedValue({
      expiresAt: "2099-01-01T00:00:00.000Z",
      inventory: [{ ordinal: 0 }],
      inventorySha256,
      policySetSha256,
    }) });
    Object.defineProperty(service, "readJob", { value: vi.fn().mockResolvedValue({
      jobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d09",
    }) });

    await expect(service.confirm(actorId, previewId, {
      mutationId,
      inventorySha256,
    })).resolves.toMatchObject({ replayed: false });
    expect(query.mock.calls.map(([sql]) => String(sql)).join("\n"))
      .not.toMatch(/\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b|\bFOR\s+(?:KEY\s+)?SHARE\b/iu);
  });

  it("contains no row lock that would require UPDATE on immutable DGT tables", async () => {
    const source = await readFile(
      new URL("../src/rockdev/dgt-acquisition-service.ts", import.meta.url),
      "utf8",
    );
    expect(source.replaceAll('SELECT singleton FROM rockdev.scanning_control FOR UPDATE', ''))
      .not.toMatch(/\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b|\bFOR\s+(?:KEY\s+)?SHARE\b/iu);
  });
});

describe("DGT preview queue and agent image policies", () => {
  const current = `sha256:${"a".repeat(64)}`, older = `sha256:${"b".repeat(64)}`;
  const request = (id: string, minute: number) => ({
    id, collection_keys: ["MDT_50CM"], requested_at: new Date(`2026-10-17T03:0${minute}:00.000Z`),
    geometry: JSON.stringify({ type: "Polygon", coordinates: [[[-9.5, 38.7], [-9.49, 38.7], [-9.49, 38.71], [-9.5, 38.7]]] }),
    polygon_area_square_metres: 1000, envelope_area_square_metres: 2000,
  });
  const policy = (digestValue: string) => ({
    id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d10", collection_key: "MDT_50CM", provider_collection_id: "MDT-50cm",
    provider_catalog_sha256: "c".repeat(64), allowed_asset_keys: ["data"], allowed_origins: ["https://cdd.dgterritorio.gov.pt"],
    allowed_path_prefixes: ["/dgt-be/v1/download/"], gdal_profile: "DGT_MDT_50CM_GEOTIFF_V1", license_sha256: "d".repeat(64),
    attribution: "© Direção-Geral do Território · CC BY 4.0", agent_image_digest: digestValue, policy_sha256: "e".repeat(64),
    approved_at: new Date("2026-10-10T17:44:44.000Z"), approved_by: actorId, approval_evidence: null,
  });
  const first = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d11", second = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d12";
  function pool(policyDigests: string[]) {
    let policyReads = 0;
    return { query: vi.fn().mockImplementation((sql: string) => {
      if (sql.includes("FROM rockdev.dgt_acquisition_preview_requests request")) {
        expect(sql).toContain("LIMIT 32");
        return Promise.resolve({ rows: [request(first, 1), request(second, 2)] });
      }
      if (sql.includes("FROM rockdev.dgt_catalog_snapshots")) {
        return Promise.resolve({ rows: [{ id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d13", catalog_sha256: "f".repeat(64) }] });
      }
      if (sql.includes("JOIN rockdev.dgt_collection_policies policy")) {
        return Promise.resolve({ rows: [policy(policyDigests[policyReads++]!)] });
      }
      throw new Error(`unexpected query: ${sql}`);
    }) };
  }

  it("skips a request whose matched policies target another agent image instead of blocking the queue", async () => {
    // The oldest request's snapshot was matched before the agent image changed.
    const work = await new RockdevDgtAcquisitionService(pool([older, current]) as never, current).nextPreviewRequest();
    expect(work?.previewId).toBe(second);
    expect(work?.policies.map((item) => item.agentImageDigest)).toEqual([current]);
  });

  it("offers nothing when every pending request needs another agent image", async () => {
    await expect(new RockdevDgtAcquisitionService(pool([older, older]) as never, current).nextPreviewRequest())
      .resolves.toBeUndefined();
  });

  it("keeps offering the oldest request when no agent image is configured", async () => {
    const work = await new RockdevDgtAcquisitionService(pool([older]) as never).nextPreviewRequest();
    expect(work?.previewId).toBe(first);
  });
});
