import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  canonicalJson, CLIFF_TOE_APRON_V1_PARAMETERS, RockdevCliffToeApronConfigurationSchema, RockdevTuningImageDigestSchema,
  RockdevTuningCoverageReceiptSchema, RockdevTuningSourceWorkSchema,
  RockdevTuningClaimRequestSchema, RockdevTuningWorkSchema, RockdevTuningTrainingItemSchema,
  RockdevTuningTrainingPageSchema, RockdevTuningTrainingPageRequestSchema,
  RockdevTuningHeartbeatRequestSchema, RockdevTuningHeartbeatResponseSchema,
  RockdevTuningReceiptImportRequestSchema, RockdevTuningReceiptImportResponseSchema,
  RockdevDetectorRunV4Schema, RockdevTerrainDetectorJobV4Schema,
  RockdevTuningPolicyRequestSchema, RockdevTuningPolicySchema, RockdevTuningStatusSchema, UuidSchema,
  RockdevTuningPolicyResponseSchema, RockdevTuningCycleSummarySchema, RockdevTuningHistorySchema, RockdevTuningHistoryQuerySchema,
  type RockdevTuningPolicyResponse, type RockdevTuningCycleSummary, type RockdevTuningHistory, type RockdevTuningHistoryQuery,
  type RockdevTuningPolicy, type RockdevTuningPolicyRequest, type RockdevTuningStatus, type RockdevTuningSourceWork,
  type RockdevTuningClaimRequest, type RockdevTuningWork, type RockdevTuningTrainingItem,
  type RockdevTuningTrainingPageRequest, type RockdevTuningTrainingPage, type RockdevTuningHeartbeatRequest,
  type RockdevTuningHeartbeatResponse, type RockdevCliffToeApronConfiguration,
  type RockdevTuningReceiptImportRequest, type RockdevTuningReceiptImportResponse,
} from "@topomare/rockdev-contracts";
import { prepareTuningEvidence, tuningDigest, TuningEvidenceSchema, TuningHierarchyNodeSchema, validateTuningSearchReceipt,
  validateTuningHoldout, type TuningPrediction } from "@topomare/rockdev-detector-tuning";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import { RockdevDetectorGenerationService } from "./detector-generation-service.js";

interface PolicyRow {
  id: string; area_place_id: string; revision: string; enabled: boolean; reason: string;
  actor_user_id: string | null; actor_service: string | null; created_at: Date; manual_activation_id: string | null;
  request_sha256: string;
}
interface SourceRow {
  area_binding_id: string; source_registration_id: string; area_geometry_revision: string;
  source_release_id: string; source_manifest_sha256: string; profile_id: string; profile_digest: string;
  configuration: unknown; activation_id: string; activation_revision: string;
  coverage_receipt_sha256: string | null; coverage_artifacts: unknown; reader_image_digest: string | null;
}
interface FrozenSnapshot {
  schemaVersion: 1; contract: string; basis: Record<string, unknown>; basisSha256: string; cutoffAt: string;
  evidence: ReturnType<typeof prepareTuningEvidence>; optimizerVersion: string; imageDigest: string;
  sourceWork: RockdevTuningSourceWork; incumbent: RockdevCliffToeApronConfiguration;
  priorConfigurations: RockdevCliffToeApronConfiguration[]; trainingItemCount: number; trainingSha256: string;
}
interface JobRow {
  job_id: string; area_place_id: string; snapshot_id: string; snapshot_sha256: string; snapshot: FrozenSnapshot;
  event_id: string; revision: string; claim_id: string; state: string; lease_until: Date;
  live: boolean; policy_current: boolean; detail: { completedTrials?: number; requestSha256?: string };
}
interface ShadowObservation {
  summary: { jobId: string; jobSha256: string; state: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
    runId: string | null; receiptSha256: string | null; candidatesSha256: string | null; candidateCount: number | null };
  predictions: TuningPrediction[]; integrity: boolean;
}
export class RockdevDetectorTuningError extends Error {
  constructor(readonly code: string) { super(code); }
}
export class RockdevDetectorTuningService {
  readonly imageDigest: string;
  private readonly cursorKey: Buffer | undefined;
  private readonly leaseSeconds: number;
  // Scheduling hint only: every candidate is rechecked in the database. Keep
  // bounded polls moving past paused/unready Areas without persisting read work.
  private admissionAfterAreaId: string | null = null;
  private validationAfterJobId: string | null = null;
  constructor(private readonly pool: DatabasePool, options: { imageDigest: string; token?: string; leaseSeconds?: number }) {
    this.imageDigest = RockdevTuningImageDigestSchema.parse(options.imageDigest);
    this.leaseSeconds = z.number().int().min(1).max(300).parse(options.leaseSeconds ?? 300);
    if (options.token !== undefined) this.cursorKey = createHash("sha256").update("rockdev.detector-tuning.cursor.v1\0")
      .update(z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u).parse(options.token)).digest();
  }

  async claim(input: RockdevTuningClaimRequest): Promise<RockdevTuningWork | null> {
    const request = RockdevTuningClaimRequestSchema.parse(input);
    if (!this.cursorKey) throw new RockdevDetectorTuningError("tuning_worker_boundary_unconfigured");
    if (request.imageDigest !== this.imageDigest) throw new RockdevDetectorTuningError("tuning_image_mismatch");
    await this.processPendingValidation();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN"); await this.lockClaim(client, request.claimId);
      const replay = (await client.query<{ job_id: string }>("SELECT job_id FROM rockdev.detector_tuning_job_events WHERE claim_id=$1 LIMIT 1", [request.claimId])).rows[0];
      if (replay) {
        const job = await this.lockedJob(client, replay.job_id);
        await this.requireLiveClaim(client, job, request.claimId);
        const work = this.presentWork(job); await client.query("COMMIT"); return work;
      }
      if (!(await this.cutoffComplete(client))) { await client.query("COMMIT"); return null; }
      const candidateQuery = `
        SELECT policy.area_place_id,active.claim_id FROM rockdev.current_detector_tuning_policy policy
        LEFT JOIN LATERAL (SELECT state.claim_id,state.state,state.lease_until,j.created_at
          FROM rockdev.detector_tuning_jobs j JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id
          JOIN rockdev.current_detector_tuning_job_state state ON state.job_id=j.id
          WHERE s.area_place_id=policy.area_place_id ORDER BY j.created_at DESC,j.id DESC LIMIT 1) active ON true
        WHERE ($1::uuid IS NULL OR policy.area_place_id>$1) AND
          (policy.enabled OR (active.state='RUNNING' AND active.lease_until<=clock_timestamp()))
          AND (active.state IS NULL OR active.state NOT IN ('RUNNING','VALIDATING')
          OR (active.state='RUNNING' AND active.lease_until<=clock_timestamp()))
        ORDER BY policy.area_place_id LIMIT 32`;
      let candidates = (await client.query<{ area_place_id: string; claim_id: string | null }>(candidateQuery, [this.admissionAfterAreaId])).rows;
      if (candidates.length === 0 && this.admissionAfterAreaId !== null) {
        this.admissionAfterAreaId = null;
        candidates = (await client.query<{ area_place_id: string; claim_id: string | null }>(candidateQuery, [null])).rows;
      }
      for (const candidate of candidates) {
        this.admissionAfterAreaId = candidate.area_place_id;
        await client.query("SAVEPOINT tuning_candidate");
        try {
          if (candidate.claim_id && candidate.claim_id !== request.claimId) {
            const locked = (await client.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtextextended($1::text,0)) AS locked",
              [`rockdev:detector-tuning-claim:${candidate.claim_id}`])).rows[0]!.locked;
            if (!locked) throw new RockdevDetectorTuningError("CANDIDATE_BUSY");
          }
          const locked = (await client.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtextextended($1::text,0)) AS locked",
            [`rockdev:detector-generation-activation:${candidate.area_place_id}`])).rows[0]!.locked;
          if (!locked) throw new RockdevDetectorTuningError("CANDIDATE_BUSY");
          if (!await this.tryLockBasis(client)) throw new RockdevDetectorTuningError("CANDIDATE_BUSY");
          const policy = await this.currentPolicy(client, candidate.area_place_id);
          if (!policy) throw new RockdevDetectorTuningError("POLICY_PAUSED");
          const current = (await client.query<{ job_id: string }>(`SELECT j.id AS job_id FROM rockdev.detector_tuning_jobs j
            JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id JOIN rockdev.current_detector_tuning_job_state state ON state.job_id=j.id
            WHERE s.area_place_id=$1 AND state.state IN ('RUNNING','VALIDATING') ORDER BY j.created_at DESC,j.id DESC LIMIT 1`, [candidate.area_place_id])).rows[0];
          if (current) {
            const job = await this.lockedJob(client, current.job_id);
            if (job.live || job.state !== "RUNNING" || job.claim_id !== candidate.claim_id) throw new RockdevDetectorTuningError("CANDIDATE_BUSY");
            let fresh = false;
            try {
              const assessment = await this.assess(client, candidate.area_place_id, job.snapshot.cutoffAt);
              fresh = job.snapshot.imageDigest === this.imageDigest && job.policy_current &&
                tuningDigest(this.basis(assessment, policy)) === job.snapshot.basisSha256 &&
                assessment.evidence.evidenceSha256 === job.snapshot.evidence.evidenceSha256;
            } catch (error) { if (!(error instanceof RockdevDetectorTuningError) || !/^[A-Z_]+$/u.test(error.code)) throw error; }
            if (!fresh) {
              await this.staleJob(client, job, "FROZEN_BASIS_CHANGED");
              await client.query("RELEASE SAVEPOINT tuning_candidate"); continue;
            }
            await this.appendEvent(client, job.job_id, request.claimId, job, { kind: "RECLAIM", completedTrials: 0 });
            const work = this.presentWork(await this.lockedJob(client, job.job_id));
            await client.query("COMMIT"); return work;
          }
          if (!policy.enabled) throw new RockdevDetectorTuningError("POLICY_PAUSED");
          const assessment = await this.assess(client, candidate.area_place_id);
          if (!assessment.evidence.readiness.ready) throw new RockdevDetectorTuningError("EVIDENCE_NOT_READY");
          const work = await this.freezeAndClaim(client, policy, assessment, request.claimId);
          await client.query("COMMIT"); return work;
        } catch (error) {
          await client.query("ROLLBACK TO SAVEPOINT tuning_candidate"); await client.query("RELEASE SAVEPOINT tuning_candidate");
          if (!(error instanceof RockdevDetectorTuningError) || !/^[A-Z_]+$/u.test(error.code)) throw error;
        }
      }
      await client.query("COMMIT"); return null;
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async trainingPage(jobId: string, input: RockdevTuningTrainingPageRequest): Promise<RockdevTuningTrainingPage> {
    UuidSchema.parse(jobId); const request = RockdevTuningTrainingPageRequestSchema.parse(input);
    const offset = request.cursor ? this.decodeCursor(request.cursor, jobId, request.claimId) : 0;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN"); await this.lockClaim(client, request.claimId);
      const job = await this.lockedJob(client, jobId); await this.requireLiveClaim(client, job, request.claimId);
      const rows = (await client.query<{ ordinal: number; item: unknown; window_json: unknown }>(`
        SELECT ordinal,item,window_json FROM rockdev.detector_tuning_snapshot_items
        WHERE snapshot_id=$1 AND partition='TRAIN' AND ordinal>=$2 ORDER BY ordinal LIMIT 51`, [job.snapshot_id, offset])).rows;
      const items: RockdevTuningTrainingItem[] = []; let bytes = 0;
      for (const row of rows) {
        const entry = this.trainingItem(row.ordinal, row.item, row.window_json), size = Buffer.byteLength(canonicalJson(entry));
        if (items.length === 50 || bytes + size > 1_048_576) break;
        if (entry.ordinal !== offset + items.length) throw new RockdevDetectorTuningError("tuning_training_integrity");
        items.push(entry); bytes += size;
      }
      if (items.length === 0) throw new RockdevDetectorTuningError("tuning_training_page_unavailable");
      const next = offset + items.length;
      const result = RockdevTuningTrainingPageSchema.parse({ jobId, claimId: request.claimId, snapshotSha256: job.snapshot_sha256, items,
        nextCursor: next < job.snapshot.trainingItemCount ? this.encodeCursor(jobId, request.claimId, next) : null });
      await client.query("COMMIT"); return result;
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async heartbeat(jobId: string, input: RockdevTuningHeartbeatRequest): Promise<RockdevTuningHeartbeatResponse> {
    UuidSchema.parse(jobId); const request = RockdevTuningHeartbeatRequestSchema.parse(input);
    const requestSha256 = tuningDigest({ jobId, request }), client = await this.pool.connect();
    try {
      await client.query("BEGIN"); await this.lockClaim(client, request.claimId);
      const job = await this.lockedJob(client, jobId); await this.requireLiveClaim(client, job, request.claimId);
      const previous = (await client.query<{ job_id: string; claim_id: string; revision: string; lease_until: Date; detail: { requestSha256?: string } }>(
        "SELECT job_id,claim_id,revision,lease_until,detail FROM rockdev.detector_tuning_job_events WHERE id=$1", [request.eventId])).rows[0];
      if (previous) {
        if (previous.job_id !== jobId || previous.claim_id !== request.claimId || previous.detail.requestSha256 !== requestSha256) throw new RockdevDetectorTuningError("tuning_event_conflict");
        await client.query("COMMIT"); return RockdevTuningHeartbeatResponseSchema.parse({ jobId, claimId: request.claimId,
          lease: { eventId: request.eventId, revision: Number(previous.revision), expiresAt: previous.lease_until.toISOString() }, replayed: true });
      }
      if (job.event_id !== request.expectedEventId || Number(job.revision) !== request.expectedRevision ||
          request.completedTrials < (job.detail.completedTrials ?? 0)) throw new RockdevDetectorTuningError("tuning_event_conflict");
      await this.appendEvent(client, jobId, request.claimId, job, { kind: "HEARTBEAT", requestSha256,
        phase: request.phase, completedTrials: request.completedTrials }, request.eventId);
      const current = await this.lockedJob(client, jobId);
      await client.query("COMMIT"); return RockdevTuningHeartbeatResponseSchema.parse({ jobId, claimId: request.claimId,
        lease: this.lease(current), replayed: false });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async importReceipt(jobId: string, input: RockdevTuningReceiptImportRequest): Promise<RockdevTuningReceiptImportResponse> {
    UuidSchema.parse(jobId); const request = RockdevTuningReceiptImportRequestSchema.parse(input);
    if (Buffer.byteLength(request.canonicalReceipt) > 16 * 1_048_576) throw new RockdevDetectorTuningError("tuning_receipt_too_large");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN"); await this.lockClaim(client, request.claimId);
      const job = await this.lockedJob(client, jobId);
      const issued = (await client.query(`SELECT 1 FROM rockdev.detector_tuning_job_events WHERE job_id=$1 AND claim_id=$2 LIMIT 1`,
        [jobId, request.claimId])).rowCount;
      if (!issued) throw new RockdevDetectorTuningError("tuning_claim_conflict");
      let receipt: ReturnType<typeof validateTuningSearchReceipt>;
      try {
        receipt = validateTuningSearchReceipt(request.canonicalReceipt, { snapshotSha256: job.snapshot_sha256,
          imageDigest: job.snapshot.imageDigest, incumbent: job.snapshot.incumbent, priorConfigurations: job.snapshot.priorConfigurations,
          training: job.snapshot.evidence.items.filter(item => item.partition === "TRAIN").map(({ id, label, point, localeId, block }) =>
            ({ id, label, point, localeId, block })) });
      } catch { throw new RockdevDetectorTuningError("tuning_receipt_invalid"); }
      const existing = (await client.query<{ canonical_receipt: string }>(`SELECT canonical_receipt FROM rockdev.detector_tuning_receipt_attempts
        WHERE job_id=$1 AND claim_id=$2`, [jobId, request.claimId])).rows[0];
      if (existing && existing.canonical_receipt !== request.canonicalReceipt) throw new RockdevDetectorTuningError("tuning_receipt_conflict");
      const accepted = (await client.query<{ claim_id: string }>("SELECT claim_id FROM rockdev.detector_tuning_search_receipts WHERE job_id=$1", [jobId])).rows[0];
      if (existing) {
        await client.query("COMMIT"); return RockdevTuningReceiptImportResponseSchema.parse({ jobId, receiptSha256: receipt.receiptSha256,
          accepted: accepted?.claim_id === request.claimId, replayed: true, state: job.state });
      }
      await client.query(`INSERT INTO rockdev.detector_tuning_receipt_attempts(job_id,claim_id,outcome,canonical_receipt,receipt_sha256)
        VALUES($1,$2,$3,$4,$5)`, [jobId, request.claimId, receipt.outcome, request.canonicalReceipt, receipt.receiptSha256]);
      // Late results remain immutable attempts. They cannot replace a newer
      // claim's accepted search or start shadow work after a terminal decision.
      const mayAccept = !accepted && job.claim_id === request.claimId &&
        ((job.state === "RUNNING" && job.live) || ["STALE", "FAILED", "REJECTED"].includes(job.state));
      await this.workAudit(client, jobId, "detector.tuning.receipt_recorded", { claimId: request.claimId,
        receiptSha256: receipt.receiptSha256, outcome: receipt.outcome, accepted: mayAccept });
      if (mayAccept) {
        if (job.state === "RUNNING" && !await this.tryLockBasis(client)) throw new RockdevDetectorTuningError("tuning_basis_busy");
        await client.query(`INSERT INTO rockdev.detector_tuning_search_receipts(job_id,claim_id,outcome,receipt_sha256)
          VALUES($1,$2,$3,$4)`, [jobId, request.claimId, receipt.outcome, receipt.receiptSha256]);
        await client.query(`INSERT INTO rockdev.detector_tuning_trial_receipts(job_id,trial_index,configuration_sha256,trial)
          SELECT $1,(trial->>'index')::integer,trial->>'configurationSha256',trial FROM jsonb_array_elements($2::jsonb) trial`,
        [jobId, canonicalJson(receipt.trials)]);
        if (receipt.outcome !== "FAILED") await client.query(`INSERT INTO rockdev.detector_tuning_selected_configurations(job_id,trial_index,configuration_sha256)
          VALUES($1,$2,$3)`, [jobId, receipt.selectedIndex, receipt.trials[receipt.selectedIndex]!.configurationSha256]);
        if (job.state === "RUNNING") {
          if (!await this.frozenBasisCurrent(client, job)) await this.staleJob(client, job, "FROZEN_BASIS_CHANGED");
          else if (receipt.outcome !== "CHALLENGER") await this.finishSearch(client, job, receipt.outcome, {
            receiptSha256: receipt.receiptSha256, completedTrials: receipt.trials.length,
            ...(receipt.outcome === "FAILED" ? { failureCode: receipt.failure.code } : {}) });
          else {
            const pair = await new RockdevDetectorGenerationService(this.pool).queueTuningShadows(client, jobId), pairId = randomUUID();
            await client.query(`INSERT INTO rockdev.detector_tuning_profile_associations(job_id,profile_id,reused) VALUES($1,$2,$3)`,
              [jobId, pair.profileId, pair.reused]);
            await client.query(`INSERT INTO rockdev.detector_tuning_paired_validations(id,job_id,incumbent_job_id,challenger_job_id)
              VALUES($1,$2,$3,$4)`, [pairId, jobId, pair.incumbentJobId, pair.challengerJobId]);
            await this.appendEvent(client, jobId, job.claim_id, job, { kind: "SHADOWS_QUEUED", pairedValidationId: pairId,
              completedTrials: 64 }, randomUUID(), "VALIDATING");
            await this.workAudit(client, jobId, "detector.tuning.shadows_queued", { pairedValidationId: pairId, ...pair });
          }
        }
      }
      const current = await this.lockedJob(client, jobId);
      await client.query("COMMIT"); return RockdevTuningReceiptImportResponseSchema.parse({ jobId, receiptSha256: receipt.receiptSha256,
        accepted: mayAccept, replayed: false, state: current.state });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  /** Called by the enabled worker's ordinary claim poll; no holdout leaves the API. */
  async processPendingValidation(): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const query = `SELECT j.id,s.area_place_id,state.claim_id FROM rockdev.detector_tuning_jobs j
        JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id
        JOIN rockdev.current_detector_tuning_job_state state ON state.job_id=j.id
        WHERE state.state='VALIDATING' AND ($1::uuid IS NULL OR j.id>$1::uuid) ORDER BY j.id LIMIT 16`;
      let candidates = (await client.query<{ id: string; area_place_id: string; claim_id: string }>(query, [this.validationAfterJobId])).rows;
      if (!candidates.length && this.validationAfterJobId) {
        this.validationAfterJobId = null; candidates = (await client.query<{ id: string; area_place_id: string; claim_id: string }>(query, [null])).rows;
      }
      for (const candidate of candidates) {
        this.validationAfterJobId = candidate.id;
        await client.query("SAVEPOINT tuning_validation_candidate");
        const claimLocked = (await client.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked",
          [`rockdev:detector-tuning-claim:${candidate.claim_id}`])).rows[0]!.locked;
        if (!claimLocked) { await client.query("ROLLBACK TO SAVEPOINT tuning_validation_candidate"); continue; }
        const areaLocked = (await client.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked",
          [`rockdev:detector-generation-activation:${candidate.area_place_id}`])).rows[0]!.locked;
        if (!areaLocked) { await client.query("ROLLBACK TO SAVEPOINT tuning_validation_candidate"); continue; }
        const job = await this.lockedJob(client, candidate.id);
        if (job.state !== "VALIDATING" || !await this.tryLockBasis(client)) {
          await client.query("ROLLBACK TO SAVEPOINT tuning_validation_candidate"); continue;
        }
        const pair = (await client.query<{ id: string; incumbent_job_id: string; challenger_job_id: string; profile_id: string }>(`
          SELECT p.id,p.incumbent_job_id,p.challenger_job_id,a.profile_id FROM rockdev.detector_tuning_paired_validations p
          JOIN rockdev.detector_tuning_profile_associations a ON a.job_id=p.job_id WHERE p.job_id=$1`, [job.job_id])).rows[0];
        if (!pair) throw new RockdevDetectorTuningError("tuning_pair_integrity");
        const fresh = await this.frozenBasisCurrent(client, job);
        const incumbent = await this.shadowObservation(client, pair.incumbent_job_id), challenger = await this.shadowObservation(client, pair.challenger_job_id);
        const failed = [incumbent, challenger].some(item => ["FAILED", "CANCELLED"].includes(item.summary.state));
        const completed = [incumbent, challenger].every(item => item.summary.state === "COMPLETED");
        if (fresh && !failed && !completed) { await client.query("ROLLBACK TO SAVEPOINT tuning_validation_candidate"); continue; }
        let result: ReturnType<typeof validateTuningHoldout>;
        if (!fresh || failed || !incumbent.integrity || !challenger.integrity) result = { passed: false, metrics: null,
          reasons: [!fresh ? "STALE_BASIS" : failed ? "SHADOW_FAILED" : "SHADOW_INTEGRITY_FAILED"] };
        else {
          try {
            result = validateTuningHoldout({ snapshotSha256: job.snapshot_sha256, expectedBasisSha256: job.snapshot.basisSha256,
              currentBasisSha256: job.snapshot.basisSha256,
              holdout: job.snapshot.evidence.items.filter(item => item.partition === "HOLDOUT").map(({ id, label, point, localeId, block }) => ({ id, label, point, localeId, block })),
              incumbent: { state: "COMPLETED", predictions: incumbent.predictions }, challenger: { state: "COMPLETED", predictions: challenger.predictions } });
          } catch (error) {
            if (!(error instanceof z.ZodError) && !(error instanceof Error && /^tuning_[a-z_]{1,100}$/u.test(error.message))) throw error;
            // Deterministic input/capacity failures must close the cycle, rather
            // than making every later claim repeat the same failed evaluation.
            result = { passed: false, metrics: null, reasons: ["HOLDOUT_EVALUATION_FAILED",
              error instanceof z.ZodError ? "tuning_holdout_input_invalid" : error.message] };
          }
        }
        let comparisonId: string | null = null;
        if (result.metrics) {
          const metrics = result.metrics.challenger.overall;
          comparisonId = (await new RockdevDetectorGenerationService(this.pool).createPairedTuningComparison(client, pair.id,
            { precision: metrics.precision, recall: metrics.tp / (metrics.tp + metrics.fn), sampleSize: metrics.tp + metrics.fp + metrics.tn + metrics.fn })).comparisonId;
        }
        const validation = { schemaVersion: 1, contract: "topomare.rockdev.detector-tuning-validation.v1",
          snapshotSha256: job.snapshot_sha256, basisSha256: job.snapshot.basisSha256, fresh,
          incumbent: incumbent.summary, challenger: challenger.summary, comparisonId, ...result };
        await client.query(`INSERT INTO rockdev.detector_tuning_validation_receipts(paired_validation_id,incumbent_run_id,
          challenger_run_id,comparison_id,passed,validation,validation_sha256) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`,
        [pair.id, incumbent.summary.runId, challenger.summary.runId, comparisonId, result.passed, canonicalJson(validation), tuningDigest(validation)]);
        const outcome = !fresh ? "STALE" : result.metrics === null ? "FAILED" : result.passed ? "ACTIVATED" : "REJECTED";
        const decisionId = randomUUID(), activationId = result.passed ? randomUUID() : null;
        const detail = { snapshotSha256: job.snapshot_sha256, validationSha256: tuningDigest(validation), reasons: result.reasons };
        await client.query(`INSERT INTO rockdev.detector_tuning_decisions(id,job_id,outcome,paired_validation_id,activation_id,detail,actor_service)
          VALUES($1,$2,$3,$4,$5,$6::jsonb,'rockdev.detector-tuning')`, [decisionId, job.job_id, outcome, pair.id, activationId, canonicalJson(detail)]);
        if (activationId) {
          await new RockdevDetectorGenerationService(this.pool).activateTuningProfile(client, decisionId, activationId);
        }
        await this.appendEvent(client, job.job_id, job.claim_id, job, { kind: outcome, decisionId, pairedValidationId: pair.id, completedTrials: 64 }, randomUUID(), outcome);
        await this.workAudit(client, job.job_id, "detector.tuning.decided", { decisionId, outcome, activationId, ...detail });
        await client.query("COMMIT"); return true;
      }
      await client.query("COMMIT"); return false;
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  private async shadowObservation(client: PoolClient, jobId: string): Promise<ShadowObservation> {
    const row = (await client.query<{ job: unknown; job_sha256: string; state: ShadowObservation["summary"]["state"];
      run_id: string | null; receipt_sha256: string | null; candidates_sha256: string | null; candidate_count: number | null; header: Record<string, unknown> | null }>(`
      SELECT j.job,j.job_sha256,state.state,r.id AS run_id,r.receipt_sha256,r.candidates_sha256,r.candidate_count,r.receipt-'candidates' AS header
      FROM rockdev.detector_jobs_v4 j JOIN LATERAL (SELECT state FROM rockdev.detector_job_status_events_v4 WHERE job_id=j.id
        ORDER BY occurred_at DESC,id DESC LIMIT 1) state ON true LEFT JOIN rockdev.detector_runs_v4 r ON r.job_id=j.id WHERE j.id=$1`, [jobId])).rows[0];
    if (!row) throw new RockdevDetectorTuningError("tuning_shadow_job_missing");
    const observation: ShadowObservation = { summary: { jobId, jobSha256: row.job_sha256, state: row.state,
      runId: row.run_id, receiptSha256: row.receipt_sha256, candidatesSha256: row.candidates_sha256, candidateCount: row.candidate_count }, predictions: [], integrity: false };
    if (row.state !== "COMPLETED") return observation;
    await client.query("SAVEPOINT tuning_shadow_integrity");
    try {
      const job = RockdevTerrainDetectorJobV4Schema.parse(row.job), run = RockdevDetectorRunV4Schema.parse({ ...row.header, candidates: [] });
      if (tuningDigest(job) !== row.job_sha256 || run.runId !== row.run_id || run.jobId !== jobId || run.mode !== "SHADOW" ||
        canonicalJson(run.binding) !== canonicalJson(job.binding) || run.receiptSha256 !== row.receipt_sha256 || run.candidatesSha256 !== row.candidates_sha256) {
        throw new RockdevDetectorTuningError("tuning_shadow_integrity");
      }
      const valid = (await client.query<{ valid: boolean }>("SELECT rockdev.detector_tuning_run_integrity($1) AS valid", [row.run_id])).rows[0]!.valid;
      if (!valid) throw new RockdevDetectorTuningError("tuning_shadow_integrity");
      observation.predictions = (await client.query<{ id: string; point: [number, number] }>(`SELECT id,
        jsonb_build_array(ST_X(ST_Transform(location,3763)),ST_Y(ST_Transform(location,3763))) AS point
        FROM rockdev.detector_candidates_v4 WHERE run_id=$1 ORDER BY id LIMIT 10001`, [row.run_id])).rows;
      if (observation.predictions.length !== row.candidate_count || observation.predictions.length > 10_000) throw new RockdevDetectorTuningError("tuning_shadow_integrity");
      observation.integrity = true; await client.query("RELEASE SAVEPOINT tuning_shadow_integrity");
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT tuning_shadow_integrity"); await client.query("RELEASE SAVEPOINT tuning_shadow_integrity");
      if (!(error instanceof RockdevDetectorTuningError) && !(error instanceof z.ZodError) && !/^22/u.test((error as { code?: string }).code ?? "")) throw error;
    }
    return observation;
  }

  private async frozenBasisCurrent(client: PoolClient, job: JobRow): Promise<boolean> {
    if (!job.policy_current || job.snapshot.imageDigest !== this.imageDigest) return false;
    const policy = await this.currentPolicy(client, job.area_place_id);
    if (!policy) return false;
    try {
      const assessment = await this.assess(client, job.area_place_id, job.snapshot.cutoffAt);
      return tuningDigest(this.basis(assessment, policy)) === job.snapshot.basisSha256 &&
        assessment.evidence.evidenceSha256 === job.snapshot.evidence.evidenceSha256;
    } catch (error) {
      if (error instanceof RockdevDetectorTuningError && /^[A-Z_]+$/u.test(error.code)) return false;
      throw error;
    }
  }

  async nextSourceWork(): Promise<RockdevTuningSourceWork | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      let work: RockdevTuningSourceWork | null = null;
      if (await this.cutoffComplete(client)) {
        const candidate = (await client.query<{ id: string }>(`
          SELECT r.id FROM rockdev.current_detector_tuning_policy policy
          JOIN LATERAL (SELECT a.profile_id FROM rockdev.detector_generation_activations a
            JOIN rockdev.detector_area_bindings b ON b.id=a.area_binding_id WHERE b.area_place_id=policy.area_place_id
            ORDER BY a.activation_revision DESC LIMIT 1) active ON true
          JOIN rockdev.detector_generation_profiles profile ON profile.id=active.profile_id
          JOIN rockdev.detector_source_registrations_v2 r ON r.id=profile.source_registration_id AND r.approved_at IS NOT NULL
          JOIN rockdev.detector_area_bindings binding ON binding.id=r.area_binding_id AND binding.id=profile.area_binding_id
          JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
            AND area.geometry_revision=binding.area_geometry_revision AND NOT rockdev.v2_place_has_blocked_ancestor(area.id)
          WHERE policy.enabled AND NOT EXISTS(SELECT 1 FROM rockdev.detector_tuning_source_coverage coverage WHERE coverage.source_registration_id=r.id)
          AND NOT EXISTS(SELECT 1 FROM rockdev.detector_source_registrations_v2 newer
            JOIN rockdev.detector_area_bindings nb ON nb.id=newer.area_binding_id
            WHERE nb.area_place_id=binding.area_place_id AND newer.approved_at IS NOT NULL
              AND (nb.bound_at,nb.id)>(binding.bound_at,binding.id))
          ORDER BY binding.bound_at,binding.id LIMIT 1`)).rows[0];
        if (candidate) work = await this.sourceWork(client, candidate.id);
      }
      await client.query("COMMIT"); return work;
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async importSourceCoverage(canonicalReceipt: string): Promise<{ sourceRegistrationId: string; receiptSha256: string; replayed: boolean }> {
    if (typeof canonicalReceipt !== "string" || Buffer.byteLength(canonicalReceipt) > 12 * 1_048_576) throw new RockdevDetectorTuningError("tuning_coverage_size_invalid");
    let input: unknown;
    try { input = JSON.parse(canonicalReceipt); } catch { throw new RockdevDetectorTuningError("tuning_coverage_json_invalid"); }
    if (canonicalJson(input) !== canonicalReceipt) throw new RockdevDetectorTuningError("tuning_coverage_not_canonical");
    const receipt = RockdevTuningCoverageReceiptSchema.parse(input), receiptSha256 = tuningDigest(receipt);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [`rockdev:detector-tuning-source:${receipt.sourceRegistrationId}`]);
      const existing = (await client.query<{ receipt_sha256: string }>("SELECT receipt_sha256 FROM rockdev.detector_tuning_source_coverage WHERE source_registration_id=$1", [receipt.sourceRegistrationId])).rows[0];
      if (existing) {
        if (existing.receipt_sha256 !== receiptSha256) throw new RockdevDetectorTuningError("tuning_coverage_conflict");
        await client.query("COMMIT"); return { sourceRegistrationId: receipt.sourceRegistrationId, receiptSha256, replayed: true };
      }
      const work = await this.sourceWork(client, receipt.sourceRegistrationId);
      if (work.sourceWorkSha256 !== receipt.sourceWorkSha256 || receipt.readerImageDigest !== this.imageDigest ||
          canonicalJson(receipt.sourceArtifactDigests) !== canonicalJson(Object.fromEntries(work.artifacts.map(artifact => [artifact.kind, artifact.sha256])))) {
        throw new RockdevDetectorTuningError("tuning_coverage_binding_mismatch");
      }
      await client.query(`INSERT INTO rockdev.detector_tuning_source_coverage(source_registration_id,source_artifact_digests,coverage_json,
        coverage,reader_image_digest,receipt,receipt_sha256,actor_service)
        VALUES($1,$2::jsonb,$3::jsonb,ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),3763)),$4,$5::jsonb,$6,'rockdev.detector-tuning')`,
      [receipt.sourceRegistrationId, canonicalJson(receipt.sourceArtifactDigests), canonicalJson(receipt.coverage), this.imageDigest, canonicalReceipt, receiptSha256]);
      const eventId = randomUUID(), detail = { sourceRegistrationId: receipt.sourceRegistrationId, receiptSha256, imageDigest: this.imageDigest };
      await client.query(`INSERT INTO rockdev.detector_tuning_audit(id,actor_service,action,target_id,detail)
        VALUES($1,'rockdev.detector-tuning','detector.tuning.source_indexed',$2,$3::jsonb)`, [eventId, receipt.sourceRegistrationId, canonicalJson(detail)]);
      await client.query(`INSERT INTO rockdev.detector_tuning_outbox(event_id,aggregate_id,event_kind,payload)
        VALUES($1,$2,'detector.tuning.source_indexed',$3::jsonb)`, [eventId, receipt.sourceRegistrationId, canonicalJson(detail)]);
      await client.query("COMMIT"); return { sourceRegistrationId: receipt.sourceRegistrationId, receiptSha256, replayed: false };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  private async sourceWork(client: PoolClient, sourceRegistrationId: string): Promise<RockdevTuningSourceWork> {
    const source = (await client.query<{ source_release_id: string }>(`SELECT b.source_release_id
      FROM rockdev.detector_source_registrations_v2 r JOIN rockdev.detector_area_bindings b ON b.id=r.area_binding_id
      WHERE r.id=$1 AND r.approved_at IS NOT NULL`, [sourceRegistrationId])).rows[0];
    if (!source) throw new RockdevDetectorTuningError("tuning_source_not_found");
    const artifacts = (await client.query<{ kind: string; file_name: string; object_key: string; sha256: string; byte_size: string }>(`
      SELECT kind::text,file_name,object_key,sha256,byte_size::text FROM rockdev.detector_source_artifacts_v2
      WHERE source_registration_id=$1 ORDER BY kind`, [sourceRegistrationId])).rows.map(row => ({
        kind: row.kind, fileName: row.file_name, objectKey: row.object_key, sha256: row.sha256, byteSize: Number(row.byte_size),
      }));
    const work = { sourceRegistrationId, sourceReleaseId: source.source_release_id, imageDigest: this.imageDigest, artifacts };
    return RockdevTuningSourceWorkSchema.parse({ ...work, sourceWorkSha256: tuningDigest(work) });
  }

  async setPolicy(actorUserId: string, profileId: string, input: RockdevTuningPolicyRequest): Promise<RockdevTuningPolicyResponse> {
    UuidSchema.parse(actorUserId); UuidSchema.parse(profileId);
    const request = RockdevTuningPolicyRequestSchema.parse(input), requestSha256 = tuningDigest({ profileId, request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      if (request.enabled && !(await this.cutoffComplete(client))) throw new RockdevDetectorTuningError("tuning_cutoff_required");
      const areaId = await this.profileArea(client, profileId);
      await this.lockArea(client, areaId);
      const replay = await client.query<PolicyRow>("SELECT * FROM rockdev.detector_tuning_policies WHERE actor_user_id=$1 AND mutation_id=$2", [actorUserId, request.mutationId]);
      if (replay.rows[0]) {
        if (replay.rows[0].request_sha256 !== requestSha256) throw new RockdevDetectorTuningError("tuning_policy_conflict");
        await client.query("COMMIT"); return RockdevTuningPolicyResponseSchema.parse({ profileId,
          activationRevision: request.expectedActivationRevision, policy: this.presentPolicy(replay.rows[0]), replayed: true });
      }
      const current = await this.currentPolicy(client, areaId);
      if (Number(current?.revision ?? 0) !== request.expectedRevision) throw new RockdevDetectorTuningError("tuning_policy_conflict");
      const active = await this.currentActivation(client, areaId);
      if (active.activationRevision !== request.expectedActivationRevision) throw new RockdevDetectorTuningError("tuning_activation_conflict");
      if (request.enabled && active.activeProfileId !== profileId) throw new RockdevDetectorTuningError("tuning_baseline_not_active");
      const area = await client.query<{ available: boolean }>(`SELECT NOT rockdev.v2_place_has_blocked_ancestor(id) AS available
        FROM rockdev.development_place_containers WHERE id=$1 AND kind='AREA'`, [areaId]);
      if (!area.rows[0]) throw new RockdevDetectorTuningError("tuning_area_not_found");
      if (request.enabled && !area.rows[0].available) throw new RockdevDetectorTuningError("tuning_area_unavailable");
      const row = await client.query<PolicyRow>(`INSERT INTO rockdev.detector_tuning_policies
        (id,area_place_id,revision,enabled,mutation_id,request_sha256,reason,actor_user_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [randomUUID(), areaId, request.expectedRevision + 1, request.enabled, request.mutationId, requestSha256, request.reason, actorUserId]);
      const policy = this.presentPolicy(row.rows[0]!);
      const detail = { policyId: policy.id, revision: policy.revision, enabled: policy.enabled, reason: policy.reason,
        profileId, activationRevision: request.expectedActivationRevision };
      const eventId = randomUUID();
      await client.query(`INSERT INTO rockdev.detector_tuning_audit(id,actor_user_id,action,target_id,detail)
        VALUES($1,$2,'detector.tuning.policy_changed',$3,$4::jsonb)`, [eventId, actorUserId, areaId, canonicalJson(detail)]);
      await client.query(`INSERT INTO rockdev.detector_tuning_outbox(event_id,aggregate_id,event_kind,payload)
        VALUES($1,$2,'detector.tuning.policy_changed',$3::jsonb)`, [eventId, areaId, canonicalJson(detail)]);
      await client.query("COMMIT"); return RockdevTuningPolicyResponseSchema.parse({ profileId,
        activationRevision: request.expectedActivationRevision, policy, replayed: false });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async status(profileId: string): Promise<RockdevTuningStatus> {
    UuidSchema.parse(profileId); const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const areaId = await this.profileArea(client, profileId), active = await this.currentActivation(client, areaId);
      const policy = await this.currentPolicy(client, areaId);
      const latest = (await this.cycleSummaries(client, areaId, null, 1))[0] ?? null;
      let readiness: ReturnType<typeof prepareTuningEvidence>["readiness"] | null = null;
      const blockedReasons: string[] = [];
      if (!policy?.enabled) blockedReasons.push("POLICY_PAUSED");
      if (active.activeProfileId !== profileId) blockedReasons.push("BASELINE_NOT_ACTIVE");
      try { readiness = (await this.assess(client, areaId)).evidence.readiness; }
      catch (error) {
        if (!(error instanceof RockdevDetectorTuningError) || !/^[A-Z][A-Z0-9_]+$/u.test(error.code)) throw error;
        blockedReasons.push(error.code);
      }
      if (latest && ["RUNNING", "VALIDATING"].includes(latest.state)) blockedReasons.push("CYCLE_IN_PROGRESS");
      await client.query("COMMIT");
      return RockdevTuningStatusSchema.parse({ schemaVersion: 1, contract: "topomare.rockdev.detector-tuning-status.v1",
        profileId, areaPlaceId: areaId, ...active, policy: policy ? this.presentPolicy(policy) : null, readiness, blockedReasons, currentCycle: latest });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async history(profileId: string, input: RockdevTuningHistoryQuery): Promise<RockdevTuningHistory> {
    UuidSchema.parse(profileId); const query = RockdevTuningHistoryQuerySchema.parse(input), client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const areaId = await this.profileArea(client, profileId);
      if (query.beforeJobId && !(await client.query(`SELECT 1 FROM rockdev.detector_tuning_jobs j
        JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id WHERE j.id=$1 AND s.area_place_id=$2`, [query.beforeJobId, areaId])).rowCount) {
        throw new RockdevDetectorTuningError("tuning_history_cursor_invalid");
      }
      const cycles = await this.cycleSummaries(client, areaId, query.beforeJobId ?? null, 21);
      const activations = (await client.query<{ activation: unknown }>(`SELECT jsonb_build_object(
        'activationId',a.id,'profileId',a.profile_id,'profileDigest',a.profile_digest,'previousProfileId',a.previous_profile_id,
        'activationRevision',a.activation_revision,'shadowComparisonId',a.shadow_comparison_id,'reason',a.reason,
        'activatedBy',CASE WHEN a.activated_by IS NULL THEN jsonb_build_object('kind','SERVICE','name',a.activated_by_service)
          ELSE jsonb_build_object('kind','PLATFORM_USER','subject',a.activated_by) END,
        'activatedAt',to_char(a.activated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'replayed',false) AS activation
        FROM rockdev.detector_generation_activations a JOIN rockdev.detector_area_bindings b ON b.id=a.area_binding_id
        WHERE b.area_place_id=$1 AND ($2::bigint IS NULL OR a.activation_revision<$2) ORDER BY a.activation_revision DESC LIMIT 26`,
      [areaId, query.beforeActivationRevision ?? null])).rows.map(row => row.activation);
      const page = RockdevTuningHistorySchema.parse({ schemaVersion: 1, contract: "topomare.rockdev.detector-tuning-history.v1",
        profileId, areaPlaceId: areaId, cycles: cycles.slice(0, 20), nextJobId: cycles.length > 20 ? cycles[19]!.jobId : null,
        activations: activations.slice(0, 25), nextActivationRevision: activations.length > 25 ?
          (activations[24] as { activationRevision: number }).activationRevision : null });
      await client.query("COMMIT"); return page;
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  private async profileArea(client: PoolClient, profileId: string): Promise<string> {
    const row = (await client.query<{ area_place_id: string }>(`SELECT b.area_place_id FROM rockdev.detector_generation_profiles p
      JOIN rockdev.detector_area_bindings b ON b.id=p.area_binding_id WHERE p.id=$1`, [profileId])).rows[0];
    if (!row) throw new RockdevDetectorTuningError("tuning_profile_not_found");
    return row.area_place_id;
  }
  private async currentActivation(client: PoolClient, areaId: string) {
    const row = (await client.query<{ profile_id: string; activation_revision: string }>(`SELECT a.profile_id,a.activation_revision
      FROM rockdev.detector_generation_activations a JOIN rockdev.detector_area_bindings b ON b.id=a.area_binding_id
      WHERE b.area_place_id=$1 ORDER BY a.activation_revision DESC LIMIT 1`, [areaId])).rows[0];
    return { activeProfileId: row?.profile_id ?? null, activationRevision: Number(row?.activation_revision ?? 0) };
  }

  private async cycleSummaries(client: PoolClient, areaId: string, beforeJobId: string | null, limit: number): Promise<RockdevTuningCycleSummary[]> {
    const rows = (await client.query<{ id: string; snapshot_sha256: string; state: string; created_at: Date; updated_at: Date;
      image_digest: string; actor_service: string; incumbent_profile_id: string; challenger_profile_id: string | null; completed_trials: number;
      incumbent_configuration: unknown; challenger_configuration: unknown; holdout: unknown;
      decision_id: string | null; outcome: string; decided_at: Date; decision_actor: string; activation_id: string | null;
      decision_detail: { reasons?: string[]; reason?: string; failureCode?: string } | null }>(`
      SELECT j.id,s.snapshot_sha256,state.state,j.created_at,state.recorded_at AS updated_at,s.image_digest,j.actor_service,
        s.incumbent_profile_id,association.profile_id AS challenger_profile_id,coalesce((state.detail->>'completedTrials')::integer,0) AS completed_trials,
        s.snapshot->'incumbent' AS incumbent_configuration,trial.trial->'configuration' AS challenger_configuration,
        CASE WHEN jsonb_typeof(v.validation->'metrics')='object' THEN jsonb_build_object(
          'incumbent',v.validation#>'{metrics,incumbent,overall}','challenger',v.validation#>'{metrics,challenger,overall}',
          'incumbentCandidateCount',v.validation#>'{metrics,incumbentCandidateCount}','challengerCandidateCount',v.validation#>'{metrics,challengerCandidateCount}',
          'candidateLimit',v.validation#>'{metrics,candidateLimit}','confidenceLowerBound95',v.validation#>'{metrics,confidence,lowerBound95}',
          'bootstrapSamples',v.validation#>'{metrics,confidence,samples}') ELSE NULL END AS holdout,
        d.id AS decision_id,d.outcome,d.decided_at,d.actor_service AS decision_actor,d.activation_id,d.detail AS decision_detail
      FROM rockdev.detector_tuning_jobs j JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id
      JOIN rockdev.current_detector_tuning_job_state state ON state.job_id=j.id
      LEFT JOIN rockdev.detector_tuning_selected_configurations selected ON selected.job_id=j.id
      LEFT JOIN rockdev.detector_tuning_trial_receipts trial ON trial.job_id=selected.job_id AND trial.trial_index=selected.trial_index
      LEFT JOIN rockdev.detector_tuning_profile_associations association ON association.job_id=j.id
      LEFT JOIN rockdev.detector_tuning_paired_validations pair ON pair.job_id=j.id
      LEFT JOIN rockdev.detector_tuning_validation_receipts v ON v.paired_validation_id=pair.id
      LEFT JOIN rockdev.detector_tuning_decisions d ON d.job_id=j.id
      WHERE s.area_place_id=$1 AND ($2::uuid IS NULL OR (j.created_at,j.id)<(SELECT created_at,id FROM rockdev.detector_tuning_jobs WHERE id=$2))
      ORDER BY j.created_at DESC,j.id DESC LIMIT $3`, [areaId, beforeJobId, limit])).rows;
    return rows.map(row => {
      const incumbent = RockdevCliffToeApronConfigurationSchema.parse(row.incumbent_configuration);
      const challenger = row.challenger_configuration ? RockdevCliffToeApronConfigurationSchema.parse(row.challenger_configuration) : null;
      const value = (configuration: unknown, path: string): unknown => path.split(".").reduce<unknown>((part, key) => (part as Record<string, unknown>)[key], configuration);
      const parameterChanges = challenger ? CLIFF_TOE_APRON_V1_PARAMETERS.flatMap(({ path }) => {
        const baseline = value(incumbent, path), changed = value(challenger, path);
        return baseline === changed ? [] : [{ path, baseline, challenger: changed }];
      }) : [];
      return RockdevTuningCycleSummarySchema.parse({ jobId: row.id, snapshotSha256: row.snapshot_sha256, state: row.state,
        createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), imageDigest: row.image_digest,
        actor: { kind: "SERVICE", name: row.actor_service }, incumbentProfileId: row.incumbent_profile_id,
        challengerProfileId: row.challenger_profile_id, completedTrials: row.completed_trials, parameterChanges, holdout: row.holdout,
        decision: row.decision_id ? { decisionId: row.decision_id, outcome: row.outcome, decidedAt: row.decided_at.toISOString(),
          actor: { kind: "SERVICE", name: row.decision_actor }, activationId: row.activation_id,
          reasons: row.decision_detail?.reasons ?? [row.decision_detail?.reason ?? row.decision_detail?.failureCode ?? row.outcome] } : null });
    });
  }

  /** This read is also used by claim/activation under the shared Area lock.
   * It does not create snapshots, jobs, drafts or cached readiness narratives. */
  private async assess(client: PoolClient, areaId: string, cutoffAt?: string) {
    if (!(await this.cutoffComplete(client))) throw new RockdevDetectorTuningError("CUTOFF_REQUIRED");
    const clock = (await client.query<{ now: Date }>("SELECT transaction_timestamp() AS now")).rows[0]!.now.toISOString();
    const cutoff = cutoffAt ?? clock;
    const source = (await client.query<SourceRow>(`
      SELECT b.id AS area_binding_id,r.id AS source_registration_id,b.area_geometry_revision,b.source_release_id,
        r.source_manifest_sha256,p.id AS profile_id,p.configuration_sha256 AS profile_digest,p.configuration,
        a.id AS activation_id,a.activation_revision,c.receipt_sha256 AS coverage_receipt_sha256,
        c.source_artifact_digests AS coverage_artifacts,c.reader_image_digest
      FROM rockdev.detector_generation_activations a
      JOIN rockdev.detector_area_bindings b ON b.id=a.area_binding_id
      JOIN rockdev.development_place_containers area ON area.id=b.area_place_id AND area.kind='AREA'
        AND area.geometry_revision=b.area_geometry_revision AND NOT rockdev.v2_place_has_blocked_ancestor(area.id)
      JOIN rockdev.detector_generation_profiles p ON p.id=a.profile_id AND p.configuration_sha256=a.profile_digest
        AND p.area_binding_id=b.id
      JOIN rockdev.detector_source_registrations_v2 r ON r.id=p.source_registration_id AND r.area_binding_id=b.id AND r.approved_at IS NOT NULL
      LEFT JOIN rockdev.detector_tuning_source_coverage c ON c.source_registration_id=r.id
      WHERE b.area_place_id=$1 AND a.id=(SELECT current.id FROM rockdev.detector_generation_activations current
        JOIN rockdev.detector_area_bindings cb ON cb.id=current.area_binding_id WHERE cb.area_place_id=$1
        ORDER BY current.activation_revision DESC LIMIT 1)
      AND NOT EXISTS(SELECT 1 FROM rockdev.detector_source_registrations_v2 newer
        JOIN rockdev.detector_area_bindings nb ON nb.id=newer.area_binding_id
        WHERE nb.area_place_id=$1 AND newer.approved_at IS NOT NULL AND (nb.bound_at,nb.id)>(b.bound_at,b.id))
      LIMIT 1`, [areaId])).rows[0];
    if (!source) throw new RockdevDetectorTuningError("CURRENT_PROFILE_SOURCE_REQUIRED");
    if (!source.coverage_receipt_sha256) throw new RockdevDetectorTuningError("SOURCE_COVERAGE_REQUIRED");
    const artifacts = (await client.query<{ kind: string; sha256: string; file_name: string; object_key: string; byte_size: string }>(`
      SELECT kind::text,sha256,file_name,object_key,byte_size::text FROM rockdev.detector_source_artifacts_v2
      WHERE source_registration_id=$1 ORDER BY kind`, [source.source_registration_id])).rows;
    const sourceArtifactDigests = Object.fromEntries(artifacts.map(artifact => [artifact.kind, artifact.sha256]));
    if (artifacts.length !== 4 || canonicalJson(sourceArtifactDigests) !== canonicalJson(source.coverage_artifacts)) throw new RockdevDetectorTuningError("SOURCE_COVERAGE_STALE");
    const configuration = RockdevCliffToeApronConfigurationSchema.parse(source.configuration);
    if (tuningDigest(configuration) !== source.profile_digest) throw new RockdevDetectorTuningError("PROFILE_INTEGRITY_FAILED");
    const hierarchyRows = (await client.query<{ node: unknown }>(`
      WITH RECURSIVE descendants AS (
        SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=$1
        UNION ALL SELECT child.id,child.parent_id FROM rockdev.development_place_containers child JOIN descendants parent ON child.parent_id=parent.id
      ), ancestors AS (
        SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=$1
        UNION ALL SELECT parent.id,parent.parent_id FROM rockdev.development_place_containers parent JOIN ancestors child ON parent.id=child.parent_id
      ) SELECT jsonb_build_object('id',p.id,'parentId',p.parent_id,'kind',p.kind,'depth',p.depth,
        'aggregateRevision',p.aggregate_revision,'geometryRevision',p.geometry_revision,'lifecycle',p.lifecycle,'tombstoned',p.tombstoned_at IS NOT NULL) AS node
      FROM rockdev.development_place_containers p WHERE p.id IN(SELECT id FROM descendants UNION SELECT id FROM ancestors)
      ORDER BY p.id LIMIT 10001`, [areaId])).rows;
    if (hierarchyRows.length > 10_000) throw new RockdevDetectorTuningError("HIERARCHY_CAPACITY");
    const hierarchy = hierarchyRows.map(row => TuningHierarchyNodeSchema.parse(row.node));
    const raw = (await client.query<{ document: Record<string, unknown> }>(`
      SELECT document FROM rockdev.detector_tuning_evidence_documents($1,$2,$3,$4,$5::jsonb)`,
    [areaId, cutoff, source.area_geometry_revision, source.source_registration_id, canonicalJson(sourceArtifactDigests)])).rows;
    if (raw.length > 10_000) throw new RockdevDetectorTuningError("EVIDENCE_CAPACITY");
    const records = raw.map(({ document }) => {
      const { identity: _identity, ...item } = document;
      return TuningEvidenceSchema.parse({ ...item, evidenceSha256: tuningDigest(document) });
    });
    const previous = (await client.query<{ decided_at: Date; snapshot: { evidence: { items: { id: string }[]; exclusions: { id: string }[] } } }>(`
      SELECT d.decided_at,s.snapshot FROM rockdev.detector_tuning_decisions d JOIN rockdev.detector_tuning_jobs j ON j.id=d.job_id
      JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id WHERE s.area_place_id=$1
      ORDER BY d.decided_at DESC,d.id DESC LIMIT 1`, [areaId])).rows[0];
    let evidence;
    try {
      evidence = prepareTuningEvidence({ areaId, cutoffAt: cutoff, now: clock, hierarchy, evidence: records,
        previous: previous ? { terminalAt: previous.decided_at.toISOString(), snapshotEvidenceIds: [...previous.snapshot.evidence.items, ...previous.snapshot.evidence.exclusions].map(item => item.id) } : null });
    } catch (error) {
      if (error instanceof Error && ["tuning_area_ancestry_stale", "tuning_conflict_edge_capacity"].includes(error.message)) throw new RockdevDetectorTuningError(error.message.toUpperCase());
      throw error;
    }
    return { source, artifacts, sourceArtifactDigests, configuration, cutoffAt: cutoff, evidence };
  }

  private basis(assessment: Awaited<ReturnType<RockdevDetectorTuningService["assess"]>>, policy: PolicyRow) {
    const source = assessment.source;
    return { areaId: policy.area_place_id, policyId: policy.id, areaBindingId: source.area_binding_id,
      areaGeometryRevision: Number(source.area_geometry_revision), sourceRegistrationId: source.source_registration_id,
      sourceReleaseId: source.source_release_id, sourceArtifactDigests: assessment.sourceArtifactDigests,
      coverageReceiptSha256: source.coverage_receipt_sha256, readerImageDigest: source.reader_image_digest,
      incumbentProfileId: source.profile_id, configurationSha256: source.profile_digest,
      activationId: source.activation_id, activationRevision: Number(source.activation_revision), hierarchy: assessment.evidence.hierarchy };
  }
  private async freezeAndClaim(client: PoolClient, policy: PolicyRow,
    assessment: Awaited<ReturnType<RockdevDetectorTuningService["assess"]>>, claimId: string): Promise<RockdevTuningWork> {
    const training = assessment.evidence.items.filter(item => item.partition === "TRAIN");
    const windows = (await client.query<{ id: string; window: unknown }>(`SELECT item->>'id' AS id,
      ST_AsGeoJSON(ST_Multi(ST_CollectionExtract(ST_Intersection(coverage.coverage,
        ST_MakeEnvelope((item->'point'->>0)::double precision-300,(item->'point'->>1)::double precision-300,
          (item->'point'->>0)::double precision+300,(item->'point'->>1)::double precision+300,3763)),3)),15,0)::jsonb AS window
      FROM jsonb_array_elements($1::jsonb) item CROSS JOIN rockdev.detector_tuning_source_coverage coverage
      WHERE coverage.source_registration_id=$2`, [canonicalJson(training), assessment.source.source_registration_id])).rows;
    const byId = new Map(windows.map(row => [row.id, row.window]));
    const disclosed = training.map((item, ordinal) => this.trainingItem(ordinal, item, byId.get(item.id)));
    if (disclosed.some(item => Buffer.byteLength(canonicalJson(item)) > 1_048_576)) throw new RockdevDetectorTuningError("TRAINING_WINDOW_CAPACITY");
    const previous = (await client.query<{ configuration: unknown }>(`SELECT configuration FROM (
      SELECT DISTINCT ON (p.configuration_sha256) p.configuration,p.configuration_sha256,v.recorded_at
      FROM rockdev.detector_tuning_profile_associations association
      JOIN rockdev.detector_generation_profiles p ON p.id=association.profile_id
      JOIN rockdev.detector_tuning_jobs j ON j.id=association.job_id JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id
      JOIN rockdev.detector_tuning_decisions d ON d.job_id=j.id AND d.outcome='ACTIVATED'
      JOIN rockdev.detector_tuning_validation_receipts v ON v.paired_validation_id=d.paired_validation_id AND v.passed
      WHERE s.area_place_id=$1 AND p.configuration_sha256<>$2 AND p.configuration->'reasonThresholds'=$3::jsonb
      ORDER BY p.configuration_sha256,v.recorded_at DESC) passed ORDER BY recorded_at DESC,configuration_sha256 LIMIT 15`,
    [policy.area_place_id, assessment.source.profile_digest, canonicalJson(assessment.configuration.reasonThresholds)])).rows;
    const basis = this.basis(assessment, policy), snapshotId = randomUUID(), jobId = randomUUID();
    const snapshot: FrozenSnapshot = { schemaVersion: 1, contract: "topomare.rockdev.detector-tuning-snapshot.v1", basis,
      basisSha256: tuningDigest(basis), cutoffAt: assessment.cutoffAt, evidence: assessment.evidence,
      optimizerVersion: "CLIFF_TOE_NSGA2_V1", imageDigest: this.imageDigest,
      sourceWork: await this.sourceWork(client, assessment.source.source_registration_id), incumbent: assessment.configuration,
      priorConfigurations: previous.map(row => RockdevCliffToeApronConfigurationSchema.parse(row.configuration)),
      trainingItemCount: disclosed.length, trainingSha256: tuningDigest(disclosed) };
    const snapshotSha256 = tuningDigest(snapshot);
    if (Buffer.byteLength(canonicalJson(snapshot)) > 16 * 1_048_576) throw new RockdevDetectorTuningError("SNAPSHOT_CAPACITY");
    await client.query(`INSERT INTO rockdev.detector_tuning_snapshots(id,area_place_id,policy_id,area_binding_id,
      source_registration_id,incumbent_profile_id,activation_id,cutoff_at,basis,basis_sha256,evidence_sha256,snapshot,
      snapshot_sha256,optimizer_version,image_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb,$13,$14,$15)`,
    [snapshotId, policy.area_place_id, policy.id, assessment.source.area_binding_id, assessment.source.source_registration_id,
      assessment.source.profile_id, assessment.source.activation_id, assessment.cutoffAt, canonicalJson(basis), snapshot.basisSha256,
      assessment.evidence.evidenceSha256, canonicalJson(snapshot), snapshotSha256, snapshot.optimizerVersion, this.imageDigest]);
    const items = [...training, ...assessment.evidence.items.filter(item => item.partition === "HOLDOUT")].map((item, ordinal) => ({
      ordinal, item, window: item.partition === "TRAIN" ? byId.get(item.id) : {} }));
    await client.query(`INSERT INTO rockdev.detector_tuning_snapshot_items(snapshot_id,evidence_id,ordinal,label,partition,
      point,spatial_block,locale_id,item,window_json)
      SELECT $1,entry->'item'->>'id',(entry->>'ordinal')::integer,entry->'item'->>'label',entry->'item'->>'partition',
        ST_SetSRID(ST_MakePoint((entry->'item'->'point'->>0)::double precision,(entry->'item'->'point'->>1)::double precision),3763),
        entry->'item'->>'block',(entry->'item'->>'localeId')::uuid,entry->'item',entry->'window'
      FROM jsonb_array_elements($2::jsonb) entry`, [snapshotId, canonicalJson(items)]);
    await client.query(`INSERT INTO rockdev.detector_tuning_exclusions(snapshot_id,evidence_id,exclusion)
      SELECT $1,entry->>'id',entry FROM jsonb_array_elements($2::jsonb) entry`, [snapshotId, canonicalJson(assessment.evidence.exclusions)]);
    await client.query(`INSERT INTO rockdev.detector_tuning_jobs(id,snapshot_id,claim_mutation_id,actor_service)
      VALUES($1,$2,$3,'rockdev.detector-tuning')`, [jobId, snapshotId, claimId]);
    await this.appendEvent(client, jobId, claimId, null, { kind: "CLAIM", completedTrials: 0 });
    await this.workAudit(client, jobId, "detector.tuning.claimed", { jobId, snapshotSha256, claimId });
    return this.presentWork(await this.lockedJob(client, jobId));
  }
  private trainingItem(ordinal: number, input: unknown, window: unknown): RockdevTuningTrainingItem {
    const item = z.object({ id: z.string(), label: z.string(), point: z.unknown(), localeId: z.string(), block: z.string() }).parse(input);
    return RockdevTuningTrainingItemSchema.parse({ ordinal, truth: item, window });
  }
  private async lockClaim(client: PoolClient, claimId: string): Promise<void> {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [`rockdev:detector-tuning-claim:${claimId}`]);
  }
  private async tryLockBasis(client: PoolClient): Promise<boolean> {
    return (await client.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtextextended('rockdev:detector-tuning-basis',0)) AS locked")).rows[0]!.locked;
  }
  private async lockedJob(client: PoolClient, jobId: string): Promise<JobRow> {
    const area = (await client.query<{ area_place_id: string }>(`SELECT s.area_place_id FROM rockdev.detector_tuning_jobs j
      JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id WHERE j.id=$1`, [jobId])).rows[0];
    if (!area) throw new RockdevDetectorTuningError("tuning_job_not_found");
    await this.lockArea(client, area.area_place_id);
    const job = (await client.query<JobRow>(`SELECT j.id AS job_id,s.id AS snapshot_id,s.area_place_id,s.snapshot_sha256,s.snapshot,
      state.id AS event_id,state.revision,state.claim_id,state.state,state.lease_until,state.detail,
      state.lease_until>clock_timestamp() AS live,coalesce(policy.enabled AND policy.id=s.policy_id,false) AS policy_current
      FROM rockdev.detector_tuning_jobs j JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id
      JOIN rockdev.current_detector_tuning_job_state state ON state.job_id=j.id
      LEFT JOIN rockdev.current_detector_tuning_policy policy ON policy.area_place_id=s.area_place_id WHERE j.id=$1`, [jobId])).rows[0];
    if (!job || tuningDigest(job.snapshot) !== job.snapshot_sha256) throw new RockdevDetectorTuningError("tuning_snapshot_integrity");
    return job;
  }
  private async requireLiveClaim(client: PoolClient, job: JobRow, claimId: string): Promise<void> {
    if (job.claim_id !== claimId || job.state !== "RUNNING" || !job.live) throw new RockdevDetectorTuningError("tuning_claim_conflict");
    if (!job.policy_current || job.snapshot.imageDigest !== this.imageDigest) {
      await this.staleJob(client, job, "POLICY_OR_IMAGE_CHANGED");
      // The rejected read/heartbeat must retain the terminal decision.
      await client.query("COMMIT"); throw new RockdevDetectorTuningError("tuning_cycle_stale");
    }
  }
  private lease(job: JobRow) { return { eventId: job.event_id, revision: Number(job.revision), expiresAt: job.lease_until.toISOString() }; }
  private presentWork(job: JobRow): RockdevTuningWork {
    const snapshot = job.snapshot;
    const body = { jobId: job.job_id, snapshotSha256: job.snapshot_sha256, imageDigest: snapshot.imageDigest,
      source: snapshot.sourceWork, incumbent: snapshot.incumbent, priorConfigurations: snapshot.priorConfigurations,
      trainingItemCount: snapshot.trainingItemCount, trainingSha256: snapshot.trainingSha256 };
    return RockdevTuningWorkSchema.parse({ ...body, workSha256: tuningDigest(body), claimId: job.claim_id, lease: this.lease(job) });
  }
  private async appendEvent(client: PoolClient, jobId: string, claimId: string, previous: JobRow | null,
    detail: Record<string, unknown>, eventId: string = randomUUID(), state: "RUNNING" | "STALE" | "FAILED" | "NO_CHANGE" | "VALIDATING" | "ACTIVATED" | "REJECTED" = "RUNNING") {
    await client.query(`INSERT INTO rockdev.detector_tuning_job_events(id,job_id,revision,previous_event_id,state,claim_id,
      lease_until,detail,actor_service) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+($7::integer*interval '1 second'),$8::jsonb,'rockdev.detector-tuning')`,
    [eventId, jobId, Number(previous?.revision ?? 0) + 1, previous?.event_id ?? null, state, claimId, this.leaseSeconds, canonicalJson(detail)]);
  }
  private async staleJob(client: PoolClient, job: JobRow, reason: string): Promise<void> {
    await this.finishSearch(client, job, "STALE", { reason, completedTrials: job.detail.completedTrials ?? 0 });
  }
  private async finishSearch(client: PoolClient, job: JobRow, outcome: "STALE" | "FAILED" | "NO_CHANGE", input: Record<string, unknown>): Promise<void> {
    const decisionId = randomUUID(), detail = { ...input, snapshotSha256: job.snapshot_sha256 };
    await client.query(`INSERT INTO rockdev.detector_tuning_decisions(id,job_id,outcome,detail,actor_service)
      VALUES($1,$2,$3,$4::jsonb,'rockdev.detector-tuning')`, [decisionId, job.job_id, outcome, canonicalJson(detail)]);
    await this.appendEvent(client, job.job_id, job.claim_id, job, { kind: outcome, decisionId, ...input }, randomUUID(), outcome);
    await this.workAudit(client, job.job_id, "detector.tuning.decided", { decisionId, outcome, ...detail });
  }
  private async workAudit(client: PoolClient, jobId: string, action: string, detail: Record<string, unknown>) {
    const eventId = randomUUID();
    await client.query(`INSERT INTO rockdev.detector_tuning_audit(id,actor_service,action,target_id,detail)
      VALUES($1,'rockdev.detector-tuning',$2,$3,$4::jsonb)`, [eventId, action, jobId, canonicalJson(detail)]);
    await client.query(`INSERT INTO rockdev.detector_tuning_outbox(event_id,aggregate_id,event_kind,payload)
      VALUES($1,$2,$3,$4::jsonb)`, [eventId, jobId, action, canonicalJson(detail)]);
  }
  private encodeCursor(jobId: string, claimId: string, ordinal: number): string {
    if (!this.cursorKey) throw new RockdevDetectorTuningError("tuning_worker_boundary_unconfigured");
    const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.cursorKey, nonce);
    const encrypted = Buffer.concat([cipher.update(canonicalJson([jobId, claimId, ordinal]), "utf8"), cipher.final()]);
    return Buffer.concat([nonce, encrypted, cipher.getAuthTag()]).toString("base64url");
  }
  private decodeCursor(value: string, jobId: string, claimId: string): number {
    try {
      if (!this.cursorKey) throw new Error("unconfigured cursor");
      const data = Buffer.from(value, "base64url");
      if (data.length < 29 || data.toString("base64url") !== value) throw new Error("invalid cursor encoding");
      const decipher = createDecipheriv("aes-256-gcm", this.cursorKey, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(-16));
      const body = z.tuple([UuidSchema, UuidSchema, z.number().int().min(1).max(9_999)]).parse(JSON.parse(
        new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]))));
      if (body[0] !== jobId || body[1] !== claimId) throw new Error("crossed cursor");
      return body[2];
    } catch { throw new RockdevDetectorTuningError("tuning_cursor_invalid"); }
  }
  private async cutoffComplete(client: PoolClient): Promise<boolean> {
    return (await client.query<{ complete: boolean }>("SELECT EXISTS(SELECT 1 FROM rockdev.active_client_retirements WHERE client_epoch=2) AS complete")).rows[0]!.complete;
  }
  private async lockArea(client: PoolClient, areaId: string): Promise<void> {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [`rockdev:detector-generation-activation:${areaId}`]);
  }
  private async currentPolicy(client: PoolClient, areaId: string): Promise<PolicyRow | undefined> {
    return (await client.query<PolicyRow>("SELECT * FROM rockdev.current_detector_tuning_policy WHERE area_place_id=$1", [areaId])).rows[0];
  }
  private presentPolicy(row: PolicyRow): RockdevTuningPolicy {
    return RockdevTuningPolicySchema.parse({ id: row.id, areaPlaceId: row.area_place_id, revision: Number(row.revision), enabled: row.enabled,
      reason: row.reason, actor: row.actor_user_id ? { kind: "PLATFORM_USER", subject: row.actor_user_id } : { kind: "SERVICE", name: row.actor_service },
      createdAt: row.created_at.toISOString(), manualActivationId: row.manual_activation_id });
  }
}
