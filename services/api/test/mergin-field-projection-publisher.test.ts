import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "@topomare/rockdev-contracts";
import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { MerginFieldProjectionPublisherService } from
  "../src/rockdev/mergin-field-projection-publisher.js";
import {
  PublicationCommitUncertainError,
  type FieldProjectionSnapshot,
  type MerginFieldProjectionTransport,
} from "../src/rockdev/mergin-offline-publisher.js";
import type { MerginCredentialLeaseProvider } from
  "../src/platform-mergin-credential-lease-provider.js";

function fixture(completeFails = false) {
  const intentId = randomUUID();
  const featureId = randomUUID();
  const actorId = randomUUID();
  const snapshot: FieldProjectionSnapshot = {
    schemaVersion: 3,
    fieldSchemaVersion: "rockdev-field-v3",
    projectionIntentId: intentId,
    sourceFeatureId: featureId,
    kind: "REGION",
    parentFeatureId: null,
    name: "Praia da Califórnia",
    lifecycle: "DEVELOPMENT_STARTED",
    aggregateRevision: 1,
    geometryRevision: 1,
    notes: null,
    location: { type: "Point", coordinates: [-9.101, 38.443] },
    observedAt: "2026-09-07T08:00:00.000Z",
  };
  const queries: string[] = [];
  let beginCount = 0;
  const client = {
    query: vi.fn(async (sqlInput: string) => {
      const sql = sqlInput.replaceAll(/\s+/gu, " ").trim();
      queries.push(sql);
      if (sql === "BEGIN") {
        beginCount += 1;
        if (completeFails && beginCount === 2) throw new Error("database unavailable");
      }
      if (sql.includes("AS field_projection_v1") && !sql.includes("JOIN")) {
        return { rows: [{ field_projection_v1: true }], rowCount: 1 };
      }
      if (sql.includes("WITH candidate_parents AS")) return { rows: [], rowCount: 0 };
      if (sql.includes("JOIN rockdev.mergin_projects AS project") &&
          sql.includes("FOR UPDATE OF work SKIP LOCKED")) {
        return {
          rows: [{
            intent_id: intentId,
            intent_sha256: createHash("sha256").update(canonicalJson(snapshot)).digest("hex"),
            assigned_actor_user_id: actorId,
            target_project_id: "rockdev-field-v3",
            project_path: "topomare/rockdev-field-v3",
            upstream_project_id: randomUUID(),
            last_reconciled_version: "2",
            attempt_count: 0,
            place_snapshot: snapshot,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes("pg_try_advisory_lock")) {
        return { rows: [{ locked: true }], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE rockdev.field_projection_work") &&
          sql.includes("SET status = 'PUBLISHING'")) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }),
    release: vi.fn(),
  };
  const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
  const leaseProvider = {
    lease: vi.fn(async () => ({
      login: "field-scout",
      password: "secret",
      expiresAt: "2026-09-07T09:00:00.000Z",
    })),
  } as unknown as MerginCredentialLeaseProvider;
  return { intentId, snapshot, queries, client, pool, leaseProvider };
}

describe("Mergin field projection publication recovery", () => {
  it("idles without touching projection work before migration 047", async () => {
    const client = {
      query: vi.fn(async () => ({ rows: [{ field_projection_v1: false }], rowCount: 1 })),
      release: vi.fn(),
    };
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const leases = { lease: vi.fn() } as unknown as MerginCredentialLeaseProvider;
    const transport = { publishProjection: vi.fn() } as unknown as MerginFieldProjectionTransport;
    const publisher = new MerginFieldProjectionPublisherService(
      pool,
      leases,
      transport,
      { workerInstanceId: "publisher-test" },
    );

    await expect(publisher.runOnce()).resolves.toEqual({ status: "IDLE" });
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(leases.lease).not.toHaveBeenCalled();
    expect(transport.publishProjection).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("keeps an uncertain remote commit in PUBLISHING for marker-backed recovery", async () => {
    const value = fixture();
    const transport = {
      publishProjection: vi.fn(async () => {
        throw new PublicationCommitUncertainError("finish response was lost", new Error("timeout"));
      }),
    } as MerginFieldProjectionTransport;
    const publisher = new MerginFieldProjectionPublisherService(
      value.pool,
      value.leaseProvider,
      transport,
      { workerInstanceId: "publisher-test" },
    );

    await expect(publisher.runOnce()).resolves.toEqual({
      status: "RETRY",
      projectionId: value.intentId,
      failureCode: "projection_commit_uncertain",
    });
    expect(value.queries.some((sql) =>
      sql.includes("INSERT INTO rockdev.field_projection_receipts"))).toBe(false);
    expect(value.queries.some((sql) =>
      sql.includes("earlier_intent.place_aggregate_revision < intent.place_aggregate_revision") &&
      sql.includes("earlier_work.status NOT IN ('MERGIN_COMMITTED', 'APPLIED')"))).toBe(true);
    expect(value.queries.filter((sql) =>
      sql.startsWith("UPDATE rockdev.field_projection_work") &&
      sql.includes("SET status = 'PENDING', next_attempt_at"))).toHaveLength(0);
  });

  it("also preserves PUBLISHING when local completion fails after a confirmed push", async () => {
    const value = fixture(true);
    const transport = {
      publishProjection: vi.fn(async () => ({ projectVersion: 3, author: "field-scout" })),
    } as MerginFieldProjectionTransport;
    const publisher = new MerginFieldProjectionPublisherService(
      value.pool,
      value.leaseProvider,
      transport,
      { workerInstanceId: "publisher-test" },
    );

    await expect(publisher.runOnce()).resolves.toMatchObject({
      status: "RETRY",
      projectionId: value.intentId,
      failureCode: "projection_commit_uncertain",
    });
    expect(value.queries.filter((sql) =>
      sql.startsWith("UPDATE rockdev.field_projection_work") &&
      sql.includes("SET status = 'PENDING', next_attempt_at"))).toHaveLength(0);
  });
});
