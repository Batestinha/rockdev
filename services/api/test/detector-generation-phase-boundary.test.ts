import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";

const token = "detector-import-phase-boundary-token-0001";
const profileId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31";
const snapshotId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d32";

describe("detector-generation migration-phase boundary", () => {
  it("idles work retrieval and rejects v4 reads and mutations while disabled", async () => {
    const query = vi.fn(() => {
      throw new Error("disabled detector-generation route reached the database");
    });
    const access = {
      runAuthorized: vi.fn(async (_request, operation) => operation({
        topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
        permissionKey: "rockdev.admin",
      })),
    };
    const server = createServer({
      pool: { query } as never,
      access: access as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
      detectorImport: {
        token,
        subjectUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02",
      },
      featureFlags: {
        spatialEpoch: false,
        dgtAcquisition: false,
        detectorGeneration: false,
        lnegExperiment: false,
      },
    });
    const authorization = { authorization: `Bearer ${token}` };

    try {
      for (const url of [
        "/internal/v1/rockdev/detector-generation-jobs/next",
        "/internal/v1/rockdev/manual-boulder-feature-work/next",
      ]) {
        const response = await server.inject({ method: "GET", url, headers: authorization });
        expect(response.statusCode).toBe(204);
      }

      for (const url of [
        "/internal/v1/rockdev/manual-boulder-feature-evidence",
        "/internal/v1/rockdev/detector-generation-job-events",
        "/internal/v1/rockdev/detector-generation-runs",
      ]) {
        const response = await server.inject({
          method: "POST",
          url,
          headers: authorization,
          payload: {},
        });
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ error: "detector_generation_disabled" });
      }

      for (const url of [
        "/internal/v2/rockdev/detector-training-snapshots/latest",
        `/internal/v2/rockdev/detector-training-snapshots/${snapshotId}`,
      ]) {
        const response = await server.inject({ method: "GET", url, headers: authorization });
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ error: "detector_generation_disabled" });
      }

      for (const url of [
        "/v2/rockdev/detector-generation-profiles",
        `/v2/rockdev/detector-generation-profiles/${profileId}`,
      ]) {
        const response = await server.inject({
          method: "GET",
          url,
          headers: { authorization: "Bearer opaque-platform-access-token" },
        });
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ error: "detector_generation_disabled" });
      }
      expect(query).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });
});
