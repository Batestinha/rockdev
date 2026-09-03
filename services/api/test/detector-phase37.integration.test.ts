import pg from "pg";
import { describe, expect, it } from "vitest";
import { RockdevDetectorService } from "../src/rockdev/detector-service.js";
import { RockdevOperationalDetectorService } from
  "../src/rockdev/operational-detector-service.js";

const databaseUrl = process.env.ROCKDEV_PHASE37_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("ROCKDEV_PHASE37_TEST_DATABASE_URL is required");

const detectorUserId = "20000000-0000-4000-8000-000000000001";

describe("migration 37 detector compatibility", () => {
  it("keeps legacy reads independent of detector-generation and LNEG schema", async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    const operational = new RockdevOperationalDetectorService(
      pool,
      detectorUserId,
      undefined,
      undefined,
      false,
      false,
    );
    const historical = new RockdevDetectorService(pool, detectorUserId, false);
    try {
      const schema = await pool.query<{
        detector_area_bindings: string | null;
        detector_training_receipts_v2: string | null;
        detector_candidates_v4: string | null;
        lneg_shadow_experiments: string | null;
      }>(
        `SELECT
           to_regclass('rockdev.detector_area_bindings')::text AS detector_area_bindings,
           to_regclass('rockdev.detector_training_receipts_v2')::text
             AS detector_training_receipts_v2,
           to_regclass('rockdev.detector_candidates_v4')::text AS detector_candidates_v4,
           to_regclass('rockdev.lneg_shadow_experiments')::text AS lneg_shadow_experiments`,
      );
      expect(schema.rows[0]).toEqual({
        detector_area_bindings: null,
        detector_training_receipts_v2: null,
        detector_candidates_v4: null,
        lneg_shadow_experiments: null,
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
      await pool.end();
    }
  });
});
