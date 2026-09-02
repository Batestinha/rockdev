import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  ROCKDEV_ARRABIDA_DETECTOR_SOURCE,
  ROCKDEV_DETECTOR_FEATURE_BATCH_CONTRACT,
  ROCKDEV_DETECTOR_JOB_EVENT_CONTRACT,
  ROCKDEV_DETECTOR_RUN_V2_CONTRACT,
  ROCKDEV_DETECTOR_SOURCE_CONTRACT,
  ROCKDEV_DETECTOR_TRAINING_RECEIPT_CONTRACT,
  RockdevDetectorModelPublicationSchema,
  RockdevDetectorRunImportV2Schema,
  type RockdevDetectorCandidateKind,
  type RockdevTerrainChannels,
} from "@topomare/rockdev-contracts";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { RockdevDetectorService } from "../src/rockdev/detector-service.js";
import {
  detectorSpatialPartition,
  RockdevOperationalDetectorService,
} from "../src/rockdev/operational-detector-service.js";
import type { RockdevMediaGateway } from "../src/rockdev/photo-service.js";

const databaseUrl = process.env.ROCKDEV_DETECTOR_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;
const detectorUserId = "10000000-0000-4000-8000-000000000001";
const reviewerId = "10000000-0000-4000-8000-000000000002";
const unsureReviewerId = "10000000-0000-4000-8000-000000000003";
const laterReviewerId = "10000000-0000-4000-8000-000000000004";
const administratorId = "10000000-0000-4000-8000-000000000005";
const runId = "10000000-0000-4000-8000-000000000010";
const jobId = "10000000-0000-4000-8000-000000000011";
const boulderCandidateId = "10000000-0000-4000-8000-000000000020";
const negativeCandidateId = "10000000-0000-4000-8000-000000000021";
const cliffCandidateId = "10000000-0000-4000-8000-000000000022";
const jobSha256 = "8".repeat(64);

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function detectorCandidate(
  candidateId: string,
  kind: RockdevDetectorCandidateKind,
  coordinates: [number, number],
  stableKey: string,
) {
  const [longitude, latitude] = coordinates;
  const offset = 0.00005;
  return {
    candidateId,
    stableKey,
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
    candidateKind: kind,
    heuristicScore: 0.8,
    ensembleScore: 0.8,
    reasonCodes: [kind === "BOULDER_CLUSTER" ? "rough-local-relief" : "terrain-context"],
  };
}

function featureChannels(offset: number): RockdevTerrainChannels {
  return {
    slope: Array<number>(256).fill(offset),
    roughness: Array<number>(256).fill(offset + 0.1),
    localRelief: Array<number>(256).fill(offset + 0.2),
    curvature: Array<number>(256).fill(offset - 0.1),
  };
}

function nearbySpatialBlocks(
  partition: "TRAIN" | "HOLDOUT",
  count: number,
): string[] {
  const blocks: string[] = [];
  for (let y = 2_316; y <= 2_334 && blocks.length < count; y += 1) {
    for (let x = -506; x <= -490 && blocks.length < count; x += 1) {
      const block = `${x}:${y}`;
      if (detectorSpatialPartition(block) === partition) blocks.push(block);
    }
  }
  if (blocks.length !== count) throw new Error(`insufficient ${partition} fixture blocks`);
  return blocks;
}

function coordinatesInSpatialBlock(block: string, position: number): [number, number] {
  const [blockX, blockY] = block.split(":").map(Number) as [number, number];
  const offsetX = ((position % 8) - 3.5) * 120;
  const offsetY = ((Math.floor(position / 8) % 8) - 3.5) * 120;
  const webMercatorX = (blockX + 0.5) * 2_000 + offsetX;
  const webMercatorY = (blockY + 0.5) * 2_000 + offsetY;
  const radius = 6_378_137;
  const longitude = webMercatorX / radius * 180 / Math.PI;
  const latitude = (2 * Math.atan(Math.exp(webMercatorY / radius)) - Math.PI / 2) *
    180 / Math.PI;
  return [longitude, latitude];
}

describeDatabase("operational boulder detector lifecycle", () => {
  it("binds source evidence, retains failed uploads, and resolves field labels transactionally", async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    let currentNow = new Date("2030-01-01T12:00:00.000Z");
    const uploadAuthorizations = new Map<string, Parameters<RockdevMediaGateway["authorizeUpload"]>[0]>();
    const finalizedUploadIds: string[] = [];
    const gateway: RockdevMediaGateway = {
      async authorizeUpload(input) {
        uploadAuthorizations.set(input.uploadId, input);
        return {
          uploadUrl: `https://media.example.test/v1/uploads/${input.uploadId}/content`,
          uploadMethod: "PUT",
          requiredHeaders: { "content-type": input.expectedMimeType },
        };
      },
      async finalizeUpload(input) {
        const authorization = uploadAuthorizations.get(input.uploadId);
        if (!authorization || authorization.stagedObjectKey !== input.stagedObjectKey) {
          throw new Error("missing upload authorization");
        }
        finalizedUploadIds.push(input.uploadId);
        return {
          objectKey: `sha256/${authorization.expectedSha256.slice(0, 2)}/${authorization.expectedSha256}`,
          sha256: authorization.expectedSha256,
          byteSize: authorization.expectedByteSize,
          mimeType: authorization.expectedMimeType,
          width: authorization.expectedWidth,
          height: authorization.expectedHeight,
          canonicalPixelSha256: sha256(`pixels:${authorization.expectedSha256}`),
          pixelDecoderSha256: "f".repeat(64),
          verifiedAt: currentNow.toISOString(),
        };
      },
      async authorizeRead(input) {
        return {
          url: `https://media.example.test/v1/objects/${input.sha256}`,
          expiresAt: new Date(currentNow.getTime() + 60_000).toISOString(),
        };
      },
    };
    const historicalDetector = new RockdevDetectorService(pool, detectorUserId);
    const detector = new RockdevOperationalDetectorService(
      pool,
      detectorUserId,
      gateway,
      () => currentNow,
    );
    try {
      const source = {
        schemaVersion: 1 as const,
        contract: ROCKDEV_DETECTOR_SOURCE_CONTRACT,
        sourceReleaseId: ROCKDEV_ARRABIDA_DETECTOR_SOURCE.sourceReleaseId,
        regionId: "arrabida",
        provider: "DGT reviewed LiDAR",
        dataset: "Arrabida terrestrial analysis source",
        mapCatalogVersion: "arrabida-ortofotos-2025-v1",
        firstObservedAt: "2026-09-01T00:00:00.000Z",
        sourceManifest: {
          ...ROCKDEV_ARRABIDA_DETECTOR_SOURCE.sourceManifest,
          byteSize: 1_024,
        },
        lidarCog: ROCKDEV_ARRABIDA_DETECTOR_SOURCE.lidarCog,
        landAoi: ROCKDEV_ARRABIDA_DETECTOR_SOURCE.landAoi,
      };
      await expect(detector.registerSource(source)).resolves.toMatchObject({
        replayed: false,
        approved: false,
      });
      await expect(detector.registerSource(source)).resolves.toMatchObject({
        replayed: true,
        approved: false,
      });
      await expect(detector.registerSource({
        ...source,
        firstObservedAt: "2026-09-01T00:00:01.000Z",
      })).rejects.toMatchObject({ code: "source_registration_conflict" });

      const candidates = [
        detectorCandidate(boulderCandidateId, "BOULDER_CLUSTER", [-8.98, 38.5], "1".repeat(64)),
        detectorCandidate(negativeCandidateId, "BOULDER_CLUSTER", [-8.96, 38.51], "2".repeat(64)),
        detectorCandidate(cliffCandidateId, "CLIFF_OUTCROP", [-8.94, 38.52], "3".repeat(64)),
      ];
      const runPayload = {
        schemaVersion: 2 as const,
        contract: ROCKDEV_DETECTOR_RUN_V2_CONTRACT,
        runId,
        jobId,
        mode: "SHADOW" as const,
        detectorKind: "HEURISTIC_BOOTSTRAP" as const,
        regionId: source.regionId,
        sourceReleaseId: source.sourceReleaseId,
        sourceProvider: source.provider,
        sourceDataset: source.dataset,
        sourceManifestSha256: source.sourceManifest.sha256,
        mapCatalogVersion: source.mapCatalogVersion,
        generatedAt: "2026-09-01T00:10:00.000Z",
        thresholds: { heuristic: 0.35 as const, model: 0.5 as const, ensemble: 0.55 as const },
        validation: { predictedPositives: 0, truePositives: 0, precision: 0 },
        candidates,
      };
      const run = RockdevDetectorRunImportV2Schema.parse({
        ...runPayload,
        manifestSha256: sha256(canonicalJson(runPayload)),
      });
      await expect(historicalDetector.importRun(run)).rejects.toMatchObject({
        code: "source_approval_required",
      });
      await expect(detector.approveRegisteredSource(administratorId, {
        schemaVersion: 2,
        sourceReleaseId: source.sourceReleaseId,
        manifestSha256: source.sourceManifest.sha256,
        reason: "Exact protected source artifacts reviewed",
      }, {
        credentialKind: "MACHINE_DELEGATION",
        providerDecisionId: "90000000-0000-4000-8000-000000000001",
        providerDecisionSha256: "9".repeat(64),
      })).resolves.toMatchObject({ replayed: false });
      const approvalAudit = await pool.query<{ detail: Record<string, unknown> }>(
        `SELECT detail FROM rockdev.audit_events
         WHERE action = 'rockdev.detector.source_approved' AND target_id = $1`,
        [source.sourceReleaseId],
      );
      expect(approvalAudit.rows[0]?.detail).toMatchObject({
        authorizationCredentialKind: "MACHINE_DELEGATION",
        providerDecisionId: "90000000-0000-4000-8000-000000000001",
        providerDecisionSha256: "9".repeat(64),
      });
      await expect(detector.registerSource(source)).resolves.toMatchObject({
        replayed: true,
        approved: true,
      });
      await expect(detector.listSources()).resolves.toMatchObject({
        sources: [expect.objectContaining({
          sourceReleaseId: source.sourceReleaseId,
          manifestSha256: source.sourceManifest.sha256,
          approvedAt: expect.any(String),
          artifacts: expect.arrayContaining([
            expect.objectContaining({ kind: "LIDAR_COG", byteSize: 4_613_384_025 }),
            expect.objectContaining({ kind: "LAND_AOI", byteSize: 377_445 }),
          ]),
        })],
      });
      await detector.recordJobEvent({
        schemaVersion: 1,
        contract: ROCKDEV_DETECTOR_JOB_EVENT_CONTRACT,
        eventId: "10000000-0000-4000-8000-000000000012",
        jobId,
        jobSha256,
        state: "SOURCE_VERIFIED",
        occurredAt: "2026-09-01T00:05:00.000Z",
        detail: { sourceReleaseId: source.sourceReleaseId },
      });
      await expect(detector.recordJobEvent({
        schemaVersion: 1,
        contract: ROCKDEV_DETECTOR_JOB_EVENT_CONTRACT,
        eventId: "10000000-0000-4000-8000-000000000014",
        jobId,
        jobSha256: "9".repeat(64),
        state: "STARTED",
        occurredAt: "2026-09-01T00:06:00.000Z",
        detail: {},
      })).rejects.toMatchObject({ code: "job_event_conflict" });
      await expect(historicalDetector.importRun(run)).resolves.toMatchObject({
        shadowed: 2,
        promoted: 0,
      });
      const contextDecisions = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM rockdev.detector_candidate_events
         WHERE decision = 'CONTEXT_ONLY' AND candidate_id = $1`,
        [cliffCandidateId],
      );
      expect(contextDecisions.rows[0]?.count).toBe("1");

      const featureItems = candidates.map((candidate, index) => {
        const channels = featureChannels(index * 0.1);
        return {
          candidateId: candidate.candidateId,
          channels,
          featureSha256: sha256(canonicalJson(channels)),
        };
      });
      const featurePayload = {
        schemaVersion: 1 as const,
        contract: ROCKDEV_DETECTOR_FEATURE_BATCH_CONTRACT,
        batchId: "10000000-0000-4000-8000-000000000030",
        runId,
        batchIndex: 0,
        items: featureItems,
      };
      await expect(detector.importFeatureBatch({
        ...featurePayload,
        payloadSha256: sha256(canonicalJson(featurePayload)),
      })).resolves.toMatchObject({ imported: 3, replayed: false });
      await detector.recordJobEvent({
        schemaVersion: 1,
        contract: ROCKDEV_DETECTOR_JOB_EVENT_CONTRACT,
        eventId: "10000000-0000-4000-8000-000000000013",
        jobId,
        jobSha256,
        state: "SUCCEEDED",
        occurredAt: "2026-09-01T00:15:00.000Z",
        detail: { candidateCount: 3, featureCount: 3 },
      });
      await expect(detector.rolloutEvidence()).resolves.toMatchObject({
        sourceReleaseId: source.sourceReleaseId,
        sourceRegistered: true,
        sourceArtifactsExact: true,
        sourceApproved: true,
        bootstrap: {
          runId,
          jobId,
          jobSha256,
          succeeded: true,
          candidateCount: 3,
          boulderCandidateCount: 2,
          featureCount: 3,
          featureComplete: true,
        },
      });

      const expiredIntent = await detector.createEvidenceIntent(reviewerId, boulderCandidateId, {
        mutationId: "10000000-0000-4000-8000-000000000040",
        fileName: "expired.jpg",
        sha256: "4".repeat(64),
        byteSize: 4_096,
        mimeType: "image/jpeg",
        width: 640,
        height: 480,
        capturedAt: "2030-01-01T11:55:00.000Z",
      });
      expect(expiredIntent.stagedObjectKey).toBe(
        `staged/rockdev/${expiredIntent.evidenceUploadId}`,
      );
      currentNow = new Date("2030-01-01T12:16:00.000Z");
      await expect(detector.completeEvidence(
        reviewerId,
        expiredIntent.evidenceUploadId,
        {},
      )).rejects.toMatchObject({ code: "evidence_expired" });
      expect(finalizedUploadIds).not.toContain(expiredIntent.evidenceUploadId);
      const retained = await pool.query<{
        staged_object_key: string;
        expected_mime_type: string;
        terminal_kind: string;
        requested_at: Date;
        not_before: Date;
      }>(
        `SELECT staged_object_key, expected_mime_type, terminal_kind,
                requested_at, not_before
         FROM rockdev.detector_evidence_retention_ledger
         WHERE upload_intent_id = $1`,
        [expiredIntent.evidenceUploadId],
      );
      expect(retained.rows[0]).toMatchObject({
        staged_object_key: expiredIntent.stagedObjectKey,
        expected_mime_type: "image/jpeg",
        terminal_kind: "EXPIRED",
      });
      expect(
        retained.rows[0]!.not_before.getTime() - retained.rows[0]!.requested_at.getTime(),
      ).toBe(7 * 24 * 60 * 60 * 1_000);
      await expect(pool.query(
        "DELETE FROM rockdev.detector_evidence_retention_ledger WHERE upload_intent_id = $1",
        [expiredIntent.evidenceUploadId],
      )).rejects.toThrow(/immutable/u);

      currentNow = new Date("2030-01-01T13:00:00.000Z");
      const positiveIntent = await detector.createEvidenceIntent(reviewerId, boulderCandidateId, {
        mutationId: "10000000-0000-4000-8000-000000000041",
        fileName: "positive.jpg",
        sha256: "5".repeat(64),
        byteSize: 5_120,
        mimeType: "image/jpeg",
        width: 800,
        height: 600,
        capturedAt: "2030-01-01T12:55:00.000Z",
      });
      const positiveEvidence = await detector.completeEvidence(
        reviewerId,
        positiveIntent.evidenceUploadId,
        {},
      );
      await expect(detector.reviewCandidate(unsureReviewerId, {
        schemaVersion: 2,
        candidateId: boulderCandidateId,
        label: "UNSURE",
      })).resolves.toMatchObject({ resolved: false, label: "UNSURE" });
      const positive = await detector.reviewCandidate(reviewerId, {
        schemaVersion: 2,
        candidateId: boulderCandidateId,
        label: "POSITIVE",
        evidenceId: positiveEvidence.evidenceId,
        observation: {
          location: { type: "Point", coordinates: [-8.98, 38.5] },
          accuracyMetres: 30,
          observedAt: "2030-01-01T12:59:00.000Z",
        },
        potential: 2,
        note: "Field-confirmed boulder cluster",
      });
      expect(positive).toMatchObject({ resolved: true, label: "POSITIVE" });
      expect(positive.siteId).toBeDefined();
      await expect(detector.reviewCandidate(laterReviewerId, {
        schemaVersion: 2,
        candidateId: boulderCandidateId,
        label: "UNSURE",
      })).rejects.toMatchObject({ code: "candidate_resolved" });
      const siteLifecycle = await pool.query<{
        current_state: string;
        current_potential: number;
        visits: string;
        boulders: string;
        protected_photos: string;
        confirmations: string;
      }>(
        `SELECT site.current_state, site.current_potential,
                (SELECT count(*)::text FROM rockdev.scouting_visits WHERE site_id = site.id) AS visits,
                (SELECT count(*)::text FROM rockdev.boulders WHERE site_id = site.id) AS boulders,
                (SELECT count(*)::text FROM rockdev.protected_photos AS photo
                   JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
                   JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
                  WHERE boulder.site_id = site.id) AS protected_photos,
                (SELECT count(*)::text FROM rockdev.detector_field_confirmations
                  WHERE site_id = site.id) AS confirmations
         FROM rockdev.development_sites AS site WHERE site.id = $1`,
        [positive.siteId],
      );
      expect(siteLifecycle.rows[0]).toMatchObject({
        current_state: "SCOUTED",
        current_potential: 2,
        visits: "1",
        boulders: "1",
        protected_photos: "1",
        confirmations: "1",
      });

      const negativeIntent = await detector.createEvidenceIntent(reviewerId, negativeCandidateId, {
        mutationId: "10000000-0000-4000-8000-000000000042",
        fileName: "negative.png",
        sha256: "6".repeat(64),
        byteSize: 6_144,
        mimeType: "image/png",
        width: 512,
        height: 512,
        capturedAt: "2030-01-01T12:56:00.000Z",
      });
      const negativeEvidence = await detector.completeEvidence(
        reviewerId,
        negativeIntent.evidenceUploadId,
        {},
      );
      await expect(detector.reviewCandidate(reviewerId, {
        schemaVersion: 2,
        candidateId: negativeCandidateId,
        label: "NEGATIVE",
        evidenceId: negativeEvidence.evidenceId,
        observation: {
          location: { type: "Point", coordinates: [-8.90, 38.60] },
          accuracyMetres: 10,
          observedAt: "2030-01-01T12:59:00.000Z",
        },
        note: "No detached boulders at the terrain response",
      })).rejects.toMatchObject({ code: "gps_too_far" });
      await expect(detector.reviewCandidate(reviewerId, {
        schemaVersion: 2,
        candidateId: negativeCandidateId,
        label: "NEGATIVE",
        evidenceId: negativeEvidence.evidenceId,
        observation: {
          location: { type: "Point", coordinates: [-8.96, 38.51] },
          accuracyMetres: 10,
          observedAt: "2030-01-01T12:59:00.000Z",
        },
        note: "No detached boulders at the terrain response",
      })).resolves.toMatchObject({ resolved: true, label: "NEGATIVE" });
      const suppression = await pool.query<{ radius_metres: number; site_id: string | null }>(
        `SELECT suppression.radius_metres, resolved.site_id
         FROM rockdev.detector_field_negative_suppressions AS suppression
         JOIN rockdev.detector_resolved_labels AS resolved
           ON resolved.id = suppression.resolved_label_id
         WHERE suppression.candidate_id = $1`,
        [negativeCandidateId],
      );
      expect(suppression.rows[0]).toEqual({ radius_metres: 250, site_id: null });

      const correction = await detector.correctLabel(administratorId, {
        candidateId: negativeCandidateId,
        correctedLabel: "POSITIVE",
        reason: "Administrator reviewed the retained field evidence",
      });
      expect(correction).toMatchObject({
        previousLabel: "NEGATIVE",
        correctedLabel: "POSITIVE",
        staleModelVersions: [],
        replayed: false,
      });
      const immutableTruth = await pool.query<{ original: string; corrected: string }>(
        `SELECT resolved.label AS original, correction.corrected_label AS corrected
         FROM rockdev.detector_resolved_labels AS resolved
         JOIN rockdev.detector_label_corrections AS correction
           ON correction.resolved_label_id = resolved.id
         WHERE resolved.candidate_id = $1`,
        [negativeCandidateId],
      );
      expect(immutableTruth.rows[0]).toEqual({ original: "NEGATIVE", corrected: "POSITIVE" });

      await expect(detector.createEvidenceIntent(reviewerId, cliffCandidateId, {
        mutationId: "10000000-0000-4000-8000-000000000043",
        fileName: "cliff.jpg",
        sha256: "7".repeat(64),
        byteSize: 1_024,
        mimeType: "image/jpeg",
        width: 100,
        height: 100,
        capturedAt: "2030-01-01T12:58:00.000Z",
      })).rejects.toMatchObject({ code: "candidate_not_reviewable" });

      const holdoutBlocks = nearbySpatialBlocks("HOLDOUT", 4);
      const trainingBlocks = nearbySpatialBlocks("TRAIN", 8);
      const fixtureShape = [
        ...Array.from({ length: 80 }, (_, index) => ({
          block: holdoutBlocks[index % holdoutBlocks.length]!,
          position: Math.floor(index / holdoutBlocks.length),
          desiredPositive: true,
        })),
        ...Array.from({ length: 25 }, (_, index) => ({
          block: holdoutBlocks[index % holdoutBlocks.length]!,
          position: 20 + Math.floor(index / holdoutBlocks.length),
          desiredPositive: false,
        })),
        ...Array.from({ length: 40 }, (_, index) => ({
          block: trainingBlocks[index % trainingBlocks.length]!,
          position: Math.floor(index / trainingBlocks.length),
          desiredPositive: true,
        })),
        ...Array.from({ length: 153 }, (_, index) => ({
          block: trainingBlocks[index % trainingBlocks.length]!,
          position: 5 + Math.floor(index / trainingBlocks.length),
          desiredPositive: false,
        })),
      ];
      const snapshotFixtures = fixtureShape.map((shape, index) => {
        const [longitude, latitude] = coordinatesInSpatialBlock(shape.block, shape.position);
        const candidateId = randomUUID();
        return {
          candidate_id: candidateId,
          stable_key: sha256(`snapshot-candidate:${index}`),
          longitude,
          latitude,
          upload_intent_id: randomUUID(),
          mutation_id: randomUUID(),
          evidence_id: randomUUID(),
          resolved_label_id: randomUUID(),
          correction_id: randomUUID(),
          desired_positive: shape.desiredPositive,
        };
      });
      expect(snapshotFixtures).toHaveLength(298);
      expect(snapshotFixtures.filter((fixture) => fixture.desired_positive)).toHaveLength(120);

      await pool.query(
        `WITH fixture AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(
             candidate_id uuid, stable_key text,
             longitude double precision, latitude double precision
           )
         )
         INSERT INTO rockdev.detector_candidates (
           id, run_id, location, footprint, candidate_kind,
           heuristic_score, model_score, ensemble_score, reason_codes, stable_key
         )
         SELECT candidate_id, $2,
                ST_SetSRID(ST_Point(longitude, latitude), 4326),
                ST_MakeEnvelope(
                  longitude - 0.00001, latitude - 0.00001,
                  longitude + 0.00001, latitude + 0.00001, 4326
                ),
                'BOULDER_CLUSTER', 0.8, NULL, 0.8,
                ARRAY['snapshot-fixture']::text[], stable_key
         FROM fixture`,
        [JSON.stringify(snapshotFixtures), runId],
      );
      await pool.query(
        `WITH fixture AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(candidate_id uuid)
         )
         INSERT INTO rockdev.detector_candidate_events (candidate_id, decision, detail)
         SELECT candidate_id, 'SHADOWED', '{"fixture":"snapshot-threshold"}'::jsonb
         FROM fixture`,
        [JSON.stringify(snapshotFixtures)],
      );

      const featureBatchIds = [randomUUID(), randomUUID()] as const;
      await pool.query(
        `INSERT INTO rockdev.detector_feature_batches (
           id, run_id, batch_index, item_count, payload_sha256
         ) VALUES ($1, $3, 1, 250, $4), ($2, $3, 2, 48, $5)`,
        [
          featureBatchIds[0],
          featureBatchIds[1],
          runId,
          sha256("snapshot-feature-batch:1"),
          sha256("snapshot-feature-batch:2"),
        ],
      );
      const featureFixture = snapshotFixtures.map((fixture, index) => ({
        candidate_id: fixture.candidate_id,
        batch_id: featureBatchIds[index < 250 ? 0 : 1],
        batch_position: index < 250 ? index : index - 250,
      }));
      const fixtureFeatureSha256 = sha256(canonicalJson(featureChannels(0)));
      await pool.query(
        `WITH fixture AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(
             candidate_id uuid, batch_id uuid, batch_position smallint
           )
         )
         INSERT INTO rockdev.detector_candidate_features (
           candidate_id, batch_id, batch_position, slope, roughness,
           local_relief, curvature, feature_sha256
         )
         SELECT candidate_id, batch_id, batch_position,
                array_fill(0::double precision, ARRAY[256]),
                array_fill(0.1::double precision, ARRAY[256]),
                array_fill(0.2::double precision, ARRAY[256]),
                array_fill(-0.1::double precision, ARRAY[256]), $2
         FROM fixture`,
        [JSON.stringify(featureFixture), fixtureFeatureSha256],
      );

      const fixtureBlobId = randomUUID();
      const fixtureBlobSha256 = sha256("snapshot-field-photo");
      await pool.query(
        `INSERT INTO rockdev.media_blobs (
           id, object_key, sha256, byte_size, mime_type, width, height, verified_at
         ) VALUES ($1, $2, $3, 4096, 'image/jpeg', 640, 480, $4)`,
        [
          fixtureBlobId,
          `sha256/${fixtureBlobSha256.slice(0, 2)}/${fixtureBlobSha256}`,
          fixtureBlobSha256,
          "2026-09-01T00:00:00.000Z",
        ],
      );
      await pool.query(
        `WITH fixture AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(
             candidate_id uuid, upload_intent_id uuid, mutation_id uuid
           )
         )
         INSERT INTO rockdev.detector_evidence_upload_intents (
           id, candidate_id, actor_user_id, mutation_id, request_sha256,
           original_file_name, staged_object_key, expected_sha256,
           expected_byte_size, expected_mime_type, expected_width,
           expected_height, captured_at, created_at, expires_at
         )
         SELECT upload_intent_id, candidate_id, $2, mutation_id,
                encode(digest('snapshot-request:' || upload_intent_id::text, 'sha256'), 'hex'),
                'snapshot-fixture.jpg', 'staged/rockdev/' || upload_intent_id::text,
                $3, 4096, 'image/jpeg', 640, 480,
                $4::timestamptz, $4::timestamptz, $4::timestamptz + interval '15 minutes'
         FROM fixture`,
        [
          JSON.stringify(snapshotFixtures),
          reviewerId,
          fixtureBlobSha256,
          "2026-09-01T00:00:00.000Z",
        ],
      );
      await pool.query(
        `WITH fixture AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(upload_intent_id uuid)
         )
         INSERT INTO rockdev.detector_evidence_upload_events (
           upload_intent_id, event_kind, detail, recorded_at
         )
         SELECT upload_intent_id, 'COMPLETED', '{}', $2::timestamptz FROM fixture`,
        [JSON.stringify(snapshotFixtures), "2026-09-01T00:00:01.000Z"],
      );
      await pool.query(
        `WITH fixture AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(
             candidate_id uuid, upload_intent_id uuid, evidence_id uuid
           )
         )
         INSERT INTO rockdev.detector_evidence_photos (
           id, upload_intent_id, candidate_id, blob_id, uploader_user_id,
           captured_at, canonical_pixel_sha256, pixel_decoder_sha256, verified_at
         )
         SELECT evidence_id, upload_intent_id, candidate_id, $2, $3,
                $4::timestamptz, $5, $6, $4::timestamptz
         FROM fixture`,
        [
          JSON.stringify(snapshotFixtures),
          fixtureBlobId,
          reviewerId,
          "2026-09-01T00:00:00.000Z",
          sha256("snapshot-canonical-pixels"),
          sha256("snapshot-pixel-decoder"),
        ],
      );
      await pool.query(
        `WITH fixture AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(
             candidate_id uuid, evidence_id uuid,
             longitude double precision, latitude double precision
           )
         )
         INSERT INTO rockdev.detector_candidate_reviews (
           candidate_id, actor_user_id, label, note, review_version,
           evidence_photo_id, observation_location,
           observation_accuracy_metres, observed_at, reviewed_at
         )
         SELECT candidate_id, $2, 'NEGATIVE', 'Snapshot threshold fixture', 2,
                evidence_id, ST_SetSRID(ST_Point(longitude, latitude), 4326),
                5, $3::timestamptz, $3::timestamptz
         FROM fixture`,
        [JSON.stringify(snapshotFixtures), reviewerId, "2026-09-01T00:00:02.000Z"],
      );
      await pool.query(
        `WITH fixture AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(
             candidate_id uuid, evidence_id uuid, resolved_label_id uuid,
             longitude double precision, latitude double precision
           )
         )
         INSERT INTO rockdev.detector_resolved_labels (
           id, candidate_id, review_id, label, evidence_photo_id, potential,
           note, observation_location, observation_accuracy_metres,
           observed_at, site_id, resolved_at
         )
         SELECT fixture.resolved_label_id, fixture.candidate_id, review.id,
                'NEGATIVE', fixture.evidence_id, NULL, 'Snapshot threshold fixture',
                ST_SetSRID(ST_Point(fixture.longitude, fixture.latitude), 4326),
                5, $2::timestamptz, NULL, $2::timestamptz
         FROM fixture
         JOIN rockdev.detector_candidate_reviews AS review
           ON review.candidate_id = fixture.candidate_id AND review.actor_user_id = $3`,
        [
          JSON.stringify(snapshotFixtures),
          "2026-09-01T00:00:02.000Z",
          reviewerId,
        ],
      );

      const positiveFixtures = snapshotFixtures.filter((fixture) => fixture.desired_positive);
      const finalPositiveFixture = positiveFixtures.at(-1)!;
      await pool.query(
        `WITH fixture AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(
             candidate_id uuid, resolved_label_id uuid, correction_id uuid
           )
         )
         INSERT INTO rockdev.detector_label_corrections (
           id, candidate_id, resolved_label_id, previous_label,
           corrected_label, actor_user_id, reason, corrected_at
         )
         SELECT correction_id, candidate_id, resolved_label_id,
                'NEGATIVE', 'POSITIVE', $2,
                'Snapshot fixture adjudication', $3::timestamptz
         FROM fixture`,
        [
          JSON.stringify(positiveFixtures.slice(0, -1)),
          administratorId,
          "2026-09-01T00:00:03.000Z",
        ],
      );
      await expect(detector.latestTrainingSnapshot()).resolves.toBeUndefined();
      await expect(detector.correctLabel(administratorId, {
        candidateId: finalPositiveFixture.candidate_id,
        correctedLabel: "POSITIVE",
        reason: "Complete the genuine-evidence snapshot threshold fixture",
      })).resolves.toMatchObject({ staleModelVersions: [] });

      const latestSnapshot = await detector.latestTrainingSnapshot();
      expect(latestSnapshot).toMatchObject({ labelCount: 300 });
      const snapshotPages = [];
      let snapshotCursor = 0;
      do {
        const page = await detector.trainingSnapshot(latestSnapshot!.snapshotId, snapshotCursor);
        snapshotPages.push(page);
        snapshotCursor = page.nextCursor ?? page.labelCount;
      } while (snapshotCursor < latestSnapshot!.labelCount);
      expect(snapshotPages.map((page) => page.items.length)).toEqual([100, 100, 100]);
      const snapshotItems = snapshotPages.flatMap((page) => page.items);
      expect(snapshotItems).toHaveLength(300);
      expect(snapshotItems.every((item) =>
        detectorSpatialPartition(item.spatialBlock) === item.partition)).toBe(true);
      const snapshotPositiveCount = snapshotItems.filter((item) => item.truth).length;
      const snapshotNegativeCount = snapshotItems.length - snapshotPositiveCount;
      expect(snapshotPages[0]).toMatchObject({
        sequence: 1,
        labelCount: 300,
        positiveCount: snapshotPositiveCount,
        negativeCount: snapshotNegativeCount,
        sourceReleaseIds: [source.sourceReleaseId],
      });
      expect(snapshotPositiveCount).toBeGreaterThanOrEqual(120);
      expect(snapshotNegativeCount).toBeGreaterThanOrEqual(60);

      const exportedTrainingBlocks = [...new Set(snapshotItems
        .filter((item) => item.partition === "TRAIN")
        .map((item) => item.spatialBlock))].sort();
      const exportedHoldoutBlocks = [...new Set(snapshotItems
        .filter((item) => item.partition === "HOLDOUT")
        .map((item) => item.spatialBlock))].sort();
      const holdoutItems = snapshotItems.filter((item) => item.partition === "HOLDOUT");
      const holdoutPositiveCount = holdoutItems.filter((item) => item.truth).length;
      const holdoutNegativeCount = holdoutItems.length - holdoutPositiveCount;
      expect(exportedTrainingBlocks.length).toBeGreaterThan(0);
      expect(exportedHoldoutBlocks.length).toBeGreaterThan(0);
      expect(holdoutPositiveCount).toBeGreaterThanOrEqual(80);
      expect(holdoutNegativeCount).toBeGreaterThanOrEqual(25);

      const modelVersion = "arrabida-compact-cnn-integration-v1";
      const zeroKernel = Array<number>(9).fill(0);
      const model = {
        schemaVersion: 1 as const,
        contract: "topomare.rockdev.terrain-cnn.v1" as const,
        modelVersion,
        inputSize: 16 as const,
        channelOrder: ["slope", "roughness", "localRelief", "curvature"] as const,
        filters: Array.from({ length: 8 }, () => ({
          bias: 0,
          kernels: {
            slope: zeroKernel,
            roughness: zeroKernel,
            localRelief: zeroKernel,
            curvature: zeroKernel,
          },
        })),
        denseWeights: Array<number>(8).fill(0),
        denseBias: 0,
      };
      const modelSha256 = sha256(canonicalJson(model));
      const trainedAt = new Date().toISOString();
      const validHoldout = {
        truePositive: 75,
        falsePositive: 25,
        trueNegative: holdoutNegativeCount - 25,
        falseNegative: holdoutPositiveCount - 75,
        predictedPositives: 100,
        precision: 0.75,
      };
      const receipt = {
        schemaVersion: 1 as const,
        contract: ROCKDEV_DETECTOR_TRAINING_RECEIPT_CONTRACT,
        modelVersion,
        sourceReleaseIds: [source.sourceReleaseId],
        snapshotId: latestSnapshot!.snapshotId,
        snapshotSha256: latestSnapshot!.snapshotSha256,
        split: {
          algorithm: "sha256-block-mod3-v1" as const,
          blockSizeMetres: 2_000 as const,
          trainingBlocks: exportedTrainingBlocks,
          holdoutBlocks: exportedHoldoutBlocks,
        },
        code: {
          treeSha256: sha256("integration-tree"),
          trainerSha256: sha256("integration-trainer"),
        },
        trainerImageDigest: `sha256:${sha256("integration-trainer-image")}`,
        hyperparameters: {
          filters: 8 as const,
          kernelSize: 3 as const,
          epochs: 200 as const,
          batchSize: 32 as const,
          learningRate: 0.001 as const,
          l2: 0.0001 as const,
          loss: "class-balanced-binary-cross-entropy" as const,
          optimizer: "adam" as const,
        },
        thresholds: { heuristic: 0.35 as const, model: 0.5 as const, ensemble: 0.55 as const },
        holdout: validHoldout,
        seed: Number.parseInt(latestSnapshot!.snapshotSha256.slice(0, 8), 16),
        modelSha256,
        trainedAt,
      };
      const mismatchedClassReceipt = {
        ...receipt,
        holdout: {
          ...validHoldout,
          trueNegative: validHoldout.trueNegative + 1,
          falseNegative: validHoldout.falseNegative - 1,
        },
      };
      const mismatchedPublication = RockdevDetectorModelPublicationSchema.parse({
        model,
        receipt: mismatchedClassReceipt,
        receiptSha256: sha256(canonicalJson(mismatchedClassReceipt)),
      });
      await expect(detector.publishModel(mismatchedPublication)).rejects.toMatchObject({
        code: "model_integrity_mismatch",
      });

      const publication = RockdevDetectorModelPublicationSchema.parse({
        model,
        receipt,
        receiptSha256: sha256(canonicalJson(receipt)),
      });
      await expect(detector.publishModel(publication)).resolves.toMatchObject({
        modelVersion,
        modelSha256,
        receiptSha256: publication.receiptSha256,
        replayed: false,
      });
      await expect(detector.publishModel(publication)).resolves.toMatchObject({ replayed: true });
      await expect(detector.latestTrainingSnapshot()).resolves.toBeUndefined();

      const shadowRunId = randomUUID();
      const shadowJobId = randomUUID();
      const shadowCandidate = {
        ...detectorCandidate(randomUUID(), "BOULDER_CLUSTER", [-7.2, 40.2], sha256("cnn-shadow")),
        modelScore: 0.9,
      };
      const shadowPayload = {
        schemaVersion: 2 as const,
        contract: ROCKDEV_DETECTOR_RUN_V2_CONTRACT,
        runId: shadowRunId,
        jobId: shadowJobId,
        mode: "SHADOW" as const,
        detectorKind: "COMPACT_CNN" as const,
        regionId: source.regionId,
        sourceReleaseId: source.sourceReleaseId,
        sourceProvider: source.provider,
        sourceDataset: source.dataset,
        sourceManifestSha256: source.sourceManifest.sha256,
        mapCatalogVersion: source.mapCatalogVersion,
        modelVersion,
        modelSha256,
        snapshotSha256: latestSnapshot!.snapshotSha256,
        trainingReceiptSha256: publication.receiptSha256,
        generatedAt: trainedAt,
        thresholds: { heuristic: 0.35 as const, model: 0.5 as const, ensemble: 0.55 as const },
        validation: { predictedPositives: 100, truePositives: 75, precision: 0.75 },
        candidates: [shadowCandidate],
      };
      const shadowRun = RockdevDetectorRunImportV2Schema.parse({
        ...shadowPayload,
        manifestSha256: sha256(canonicalJson(shadowPayload)),
      });
      await expect(historicalDetector.importRun(shadowRun)).resolves.toMatchObject({
        shadowed: 1,
        promoted: 0,
      });
      const shadowJobSha256 = sha256("cnn-shadow-job");
      await detector.recordJobEvent({
        schemaVersion: 1,
        contract: ROCKDEV_DETECTOR_JOB_EVENT_CONTRACT,
        eventId: randomUUID(),
        jobId: shadowJobId,
        jobSha256: shadowJobSha256,
        state: "SUCCEEDED",
        occurredAt: new Date().toISOString(),
        detail: { runId: shadowRunId, predictedPositives: 100, precision: 0.75 },
      });

      const automaticJob = await detector.nextPublishedJob();
      expect(automaticJob).toMatchObject({
        job: {
          detectorKind: "COMPACT_CNN",
          mode: "AUTO_CREATE",
          modelFile: `model-${modelSha256}.json`,
          trainingReceiptFile: `training-${publication.receiptSha256}.json`,
          snapshotSha256: latestSnapshot!.snapshotSha256,
          dependsOnActivationId: expect.any(String),
        },
      });
      const automaticRunId = randomUUID();
      const automaticCandidate = {
        ...detectorCandidate(
          randomUUID(),
          "BOULDER_CLUSTER",
          [-6.5, 41.2],
          sha256("cnn-automatic"),
        ),
        modelScore: 0.9,
      };
      const automaticPayload = {
        schemaVersion: 2 as const,
        contract: ROCKDEV_DETECTOR_RUN_V2_CONTRACT,
        runId: automaticRunId,
        jobId: automaticJob!.job.jobId,
        mode: "AUTO_CREATE" as const,
        detectorKind: "COMPACT_CNN" as const,
        regionId: source.regionId,
        sourceReleaseId: source.sourceReleaseId,
        sourceProvider: source.provider,
        sourceDataset: source.dataset,
        sourceManifestSha256: source.sourceManifest.sha256,
        mapCatalogVersion: source.mapCatalogVersion,
        modelVersion,
        modelSha256,
        snapshotSha256: latestSnapshot!.snapshotSha256,
        trainingReceiptSha256: publication.receiptSha256,
        generatedAt: automaticJob!.job.generatedAt,
        thresholds: automaticJob!.job.thresholds,
        validation: { predictedPositives: 100, truePositives: 75, precision: 0.75 },
        candidates: [automaticCandidate],
      };
      const automaticRun = RockdevDetectorRunImportV2Schema.parse({
        ...automaticPayload,
        manifestSha256: sha256(canonicalJson(automaticPayload)),
      });
      await expect(historicalDetector.importRun(automaticRun)).resolves.toMatchObject({
        promoted: 1,
        held: 0,
      });
      await detector.recordJobEvent({
        schemaVersion: 1,
        contract: ROCKDEV_DETECTOR_JOB_EVENT_CONTRACT,
        eventId: randomUUID(),
        jobId: automaticJob!.job.jobId,
        jobSha256: automaticJob!.jobSha256,
        state: "SUCCEEDED",
        occurredAt: new Date().toISOString(),
        detail: { runId: automaticRunId, promoted: 1 },
      });
      await expect(detector.status()).resolves.toMatchObject({
        state: "ACTIVE",
        activeModelVersion: modelVersion,
        trainingGate: { nextSnapshotAt: 400 },
        activationGate: { predictedPositives: 100, precision: 0.75, ready: true },
      });
      await expect(detector.rolloutEvidence()).resolves.toMatchObject({
        active: {
          modelVersion,
          trainingReceiptPresent: true,
          shadowEligible: true,
          shadow: {
            runId: shadowRunId,
            jobId: shadowJobId,
            jobSha256: shadowJobSha256,
            succeeded: true,
          },
          automatic: {
            runId: automaticRunId,
            jobId: automaticJob!.job.jobId,
            jobSha256: automaticJob!.jobSha256,
            succeeded: true,
          },
        },
      });

      await expect(detector.correctLabel(administratorId, {
        candidateId: finalPositiveFixture.candidate_id,
        correctedLabel: "NEGATIVE",
        reason: "Post-training adjudication invalidates future use",
      })).resolves.toMatchObject({
        previousLabel: "POSITIVE",
        correctedLabel: "NEGATIVE",
        staleModelVersions: [modelVersion],
      });
      await expect(historicalDetector.continueRun(administratorId, automaticRunId, {
        reason: "This continuation must reject stale model evidence",
      })).rejects.toMatchObject({ code: "model_stale" });
      const modelStates = await pool.query<{ state: string }>(
        `SELECT state FROM rockdev.detector_model_status_events
         WHERE model_version = $1 ORDER BY occurred_at, id`,
        [modelVersion],
      );
      expect(modelStates.rows.map((row) => row.state)).toEqual(["PUBLISHED", "ACTIVE", "STALE"]);
      await expect(detector.rolloutEvidence()).resolves.not.toHaveProperty("active");
    } finally {
      await pool.end();
    }
  });
});
