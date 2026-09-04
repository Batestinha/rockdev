import pg from "pg";
import { describe, expect, it } from "vitest";
import { RockdevDetectorService } from "../src/rockdev/detector-service.js";
import { MerginOfflinePublisherService } from
  "../src/rockdev/mergin-offline-publisher.js";
import { RockdevOperationalDetectorService } from
  "../src/rockdev/operational-detector-service.js";

const databaseUrl = process.env.ROCKDEV_PHASE37_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("ROCKDEV_PHASE37_TEST_DATABASE_URL is required");

const detectorUserId = "20000000-0000-4000-8000-000000000001";

describe("migration 37 reader compatibility", () => {
  it("keeps legacy readers independent of future release schema", async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    const workerDatabaseUrl = new URL(databaseUrl);
    workerDatabaseUrl.searchParams.set("options", "-c role=rockdev_mergin_worker");
    const workerPool = new pg.Pool({ connectionString: workerDatabaseUrl.toString(), max: 1 });
    const operational = new RockdevOperationalDetectorService(
      pool,
      detectorUserId,
      undefined,
      undefined,
      false,
      false,
    );
    const historical = new RockdevDetectorService(pool, detectorUserId, false);
    const offlinePublisher = new MerginOfflinePublisherService(
      workerPool,
      {
        lease: async () => {
          throw new Error("phase-37 idle publisher unexpectedly requested a credential lease");
        },
      },
      {
        publish: async () => {
          throw new Error("phase-37 idle publisher unexpectedly attempted publication");
        },
      },
    );
    try {
      const schema = await pool.query<{
        detector_area_bindings: string | null;
        detector_training_receipts_v2: string | null;
        detector_candidates_v4: string | null;
        lneg_shadow_experiments: string | null;
        offline_submission_attempt_evidence: string | null;
        offline_sync_receipts_v2: string | null;
      }>(
        `SELECT
           to_regclass('rockdev.detector_area_bindings')::text AS detector_area_bindings,
           to_regclass('rockdev.detector_training_receipts_v2')::text
             AS detector_training_receipts_v2,
           to_regclass('rockdev.detector_candidates_v4')::text AS detector_candidates_v4,
           to_regclass('rockdev.lneg_shadow_experiments')::text AS lneg_shadow_experiments,
           to_regclass('rockdev.offline_submission_attempt_evidence')::text
             AS offline_submission_attempt_evidence,
           to_regclass('rockdev.offline_sync_receipts_v2')::text
             AS offline_sync_receipts_v2`,
      );
      expect(schema.rows[0]).toEqual({
        detector_area_bindings: null,
        detector_training_receipts_v2: null,
        detector_candidates_v4: null,
        lneg_shadow_experiments: null,
        offline_submission_attempt_evidence: null,
        offline_sync_receipts_v2: null,
      });

      await expect(operational.nextPublishedJob()).resolves.toBeUndefined();
      await expect(operational.candidates({
        west: -180,
        south: -90,
        east: 180,
        north: 90,
        limit: 10,
        offset: 0,
      })).resolves.toEqual({ candidates: [] });
      await expect(operational.status()).resolves.toMatchObject({ state: "UNSEEDED" });
      await expect(operational.rolloutEvidence()).resolves.toMatchObject({
        sourceRegistered: false,
        sourceArtifactsExact: false,
        sourceApproved: false,
      });
      await expect(offlinePublisher.runOnce()).resolves.toEqual({ status: "IDLE" });

      const client = await pool.connect();
      try {
        const modelCurrent = historical as unknown as {
          requireModelCurrent(database: pg.PoolClient, version: string): Promise<void>;
        };
        await expect(modelCurrent.requireModelCurrent(
          client,
          "phase37-nonexistent-model",
        )).resolves.toBeUndefined();
      } finally {
        client.release();
      }
    } finally {
      await workerPool.end();
      await pool.end();
    }
  });
});
