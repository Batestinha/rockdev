import { createHash } from "node:crypto";
import {
  canonicalJson,
  ROCKDEV_DETECTOR_RUN_CONTRACT,
  type RockdevDetectorRunImportV1,
} from "@topomare/rockdev-contracts";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { AccessService } from "../src/access-service.js";
import { RockdevDetectorService } from "../src/rockdev/detector-service.js";
import { RockdevSiteService } from "../src/rockdev/site-service.js";

const databaseUrl = process.env.ROCKDEV_DETECTOR_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;
const actorUserId = "00000000-0000-4000-8000-000000000090";
const detectorUserId = "00000000-0000-4000-8000-000000000099";

function manifest(input: Omit<RockdevDetectorRunImportV1, "manifestSha256">) {
  return {
    ...input,
    manifestSha256: createHash("sha256").update(canonicalJson(input)).digest("hex"),
  };
}

function candidate(
  candidateId: string,
  coordinates: [number, number],
  score: number,
) {
  const [longitude, latitude] = coordinates;
  const offset = 0.0001;
  return {
    candidateId,
    location: { type: "Point" as const, coordinates },
    footprint: {
      type: "Polygon" as const,
      coordinates: [[
        [longitude - offset, latitude - offset] as [number, number],
        [longitude + offset, latitude - offset] as [number, number],
        [longitude + offset, latitude + offset] as [number, number],
        [longitude - offset, latitude + offset] as [number, number],
        [longitude - offset, latitude - offset] as [number, number],
      ]],
    },
    candidateKind: "BOULDER_CLUSTER" as const,
    heuristicScore: score,
    modelScore: score,
    ensembleScore: score,
    reasonCodes: ["high-roughness", "compact-cnn"],
  };
}

describeDatabase("terrain detector PostGIS workflow", () => {
  it("requires activation, suppresses historical BUSTED buffers, and exposes promotion provenance", async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    const provider = {
      authorize: async () => ({
        topomareUserId: actorUserId,
        displayName: "Detector integration actor",
        credentialKind: "BEARER" as const,
        providerDecisionId: crypto.randomUUID(),
        providerDecisionSha256: "a".repeat(64),
      }),
    };
    const access = new AccessService(provider);
    const sites = new RockdevSiteService(pool, access);
    const detector = new RockdevDetectorService(pool, detectorUserId);
    try {
      const created = await access.runAuthorized({
        credential: { kind: "BEARER", authorization: `Bearer ${"t".repeat(32)}` },
        method: "POST",
        path: "/v1/rockdev/sites",
        permissionKey: "rockdev.location.create",
      }, (actor) => sites.create(actor.topomareUserId, {
        mutationId: "00000000-0000-4000-8000-000000000091",
        name: "Historical busted terrain",
        location: { type: "Point", coordinates: [-8.98, 38.5] },
      }));
      await access.runAuthorized({
        credential: { kind: "BEARER", authorization: `Bearer ${"t".repeat(32)}` },
        method: "POST",
        path: `/v1/rockdev/sites/${created.site.id}/transitions`,
        permissionKey: "rockdev.location.transition",
      }, (actor) => sites.transition(actor.topomareUserId, created.site.id, {
        mutationId: "00000000-0000-4000-8000-000000000092",
        expectedStateVersion: 1,
        state: "BUSTED",
        reason: "integration evidence",
        observedAt: "2026-08-27T12:00:00.000Z",
      }));

      const common = {
        schemaVersion: 1 as const,
        contract: ROCKDEV_DETECTOR_RUN_CONTRACT,
        regionId: "arrabida",
        sourceReleaseId: "00000000-0000-4000-8000-000000000093",
        sourceProvider: "Reviewed provider",
        sourceDataset: "Reviewed LiDAR release",
        sourceManifestSha256: "b".repeat(64),
        mapCatalogVersion: "arrabida-2026-08",
        modelVersion: "arrabida-compact-cnn-v1",
        modelSha256: "c".repeat(64),
        labelSetSha256: "d".repeat(64),
        generatedAt: "2026-08-27T13:00:00.000Z",
        validation: { sampleSize: 100, truePositives: 75, precision: 0.75 },
        thresholds: { heuristic: 0.7, model: 0.7, ensemble: 0.7 },
      };
      const shadow = manifest({
        ...common,
        runId: "00000000-0000-4000-8000-000000000094",
        mode: "SHADOW",
        candidates: [],
      });
      await expect(detector.approveSource(actorUserId, {
        sourceReleaseId: common.sourceReleaseId,
        regionId: common.regionId,
        provider: common.sourceProvider,
        dataset: common.sourceDataset,
        manifestSha256: common.sourceManifestSha256,
        firstObservedAt: common.generatedAt,
        reason: "DGT LiDAR source receipt and artifact digest reviewed",
      })).resolves.toMatchObject({ replayed: false });
      await expect(detector.importRun(shadow)).resolves.toMatchObject({ shadowed: 0, promoted: 0 });
      await expect(detector.activate(actorUserId, {
        shadowRunId: shadow.runId,
        reason: "100 reviewed candidates at 75% precision",
      })).resolves.toMatchObject({ replayed: true });

      const automatic = manifest({
        ...common,
        runId: "00000000-0000-4000-8000-000000000095",
        mode: "AUTO_CREATE",
        generatedAt: "2026-08-27T14:00:00.000Z",
        candidates: [
          candidate("00000000-0000-4000-8000-000000000096", [-8.9805, 38.5], 0.95),
          candidate("00000000-0000-4000-8000-000000000097", [-8.9, 38.55], 0.9),
          candidate("00000000-0000-4000-8000-000000000098", [-8.8995, 38.55], 0.8),
        ],
      });
      const result = await detector.importRun(automatic);
      expect(result).toMatchObject({ replayed: false, suppressed: 2, promoted: 1 });
      const decisions = await pool.query<{ decision: string }>(`
        SELECT event.decision
        FROM rockdev.detector_candidate_events AS event
        JOIN rockdev.detector_candidates AS candidate ON candidate.id = event.candidate_id
        WHERE candidate.run_id = $1
        ORDER BY event.decision
      `, [automatic.runId]);
      expect(decisions.rows.map((row) => row.decision).sort()).toEqual([
        "PROMOTED", "SUPPRESSED_BUSTED", "SUPPRESSED_EXISTING",
      ].sort());
      const promoted = await pool.query<{ site_id: string }>(`
        SELECT site_id FROM rockdev.detector_candidate_events
        WHERE candidate_id = $1 AND decision = 'PROMOTED'
      `, [automatic.candidates[1]!.candidateId]);
      const provenance = await detector.provenance([promoted.rows[0]!.site_id]);
      expect(provenance.detections[0]).toMatchObject({
        runId: automatic.runId,
        candidateId: automatic.candidates[1]!.candidateId,
        confidence: 0.9,
      });

      const batchCandidates = Array.from({ length: 101 }, (_, index) => candidate(
        crypto.randomUUID(),
        [-7.5 + (index % 11) * 0.004, 40 + Math.floor(index / 11) * 0.004],
        0.9,
      ));
      const boundedAutomatic = manifest({
        ...common,
        runId: "00000000-0000-4000-8000-000000000100",
        mode: "AUTO_CREATE",
        generatedAt: "2026-08-27T15:00:00.000Z",
        candidates: batchCandidates,
      });
      await expect(detector.importRun(boundedAutomatic)).resolves.toMatchObject({
        promoted: 100,
        suppressed: 0,
      });
      await expect(detector.continueRun(actorUserId, boundedAutomatic.runId, {
        reason: "Continue the audited bounded promotion batch",
      })).resolves.toMatchObject({
        promoted: 101,
        suppressed: 0,
      });
      const unprocessed = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM rockdev.detector_candidates AS candidate
         LEFT JOIN rockdev.detector_candidate_events AS event ON event.candidate_id = candidate.id
         WHERE candidate.run_id = $1 AND event.id IS NULL`,
        [boundedAutomatic.runId],
      );
      expect(unprocessed.rows[0]?.count).toBe("0");
    } finally {
      await pool.end();
    }
  });
});
