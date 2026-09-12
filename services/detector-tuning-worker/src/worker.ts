import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, RockdevTuningCoverageReceiptSchema, RockdevTuningSourceWorkSchema,
  RockdevTuningCoverageImportResponseSchema, RockdevTuningWorkSchema, RockdevTuningTrainingPageSchema,
  RockdevTuningHeartbeatResponseSchema, RockdevTuningReceiptImportResponseSchema,
  type RockdevTuningWork, type RockdevTuningTrainingItem, type RockdevTuningReceipt, type RockdevTuningFailureEvidence } from "@topomare/rockdev-contracts";
import { tuningDigest, runTuningSearch, tuningFailureReceipt, TuningSearchFailure } from "@topomare/rockdev-detector-tuning";
import type { DetectorTuningWorkerConfig } from "./config.js";
import { DetectorTuningNative, TuningNativeFailure } from "./native.js";

class TuningHttpError extends Error {
  constructor(readonly status: number) { super(`tuning_http_${status}`); }
}

export class DetectorTuningWorker {
  private readonly shutdown = new AbortController();
  private claimId: string | undefined;
  private pendingReceipt: { jobId: string; claimId: string; canonicalReceipt: string; receiptSha256: string } | undefined;
  constructor(private readonly config: DetectorTuningWorkerConfig, private readonly native = new DetectorTuningNative(config), private readonly transport: typeof fetch = fetch) {}
  stop(): void { this.shutdown.abort(new Error("tuning_worker_stopped")); }
  async runOnce(): Promise<boolean> {
    if (this.pendingReceipt) { await this.flushReceipt(); return true; }
    if (!this.config.enabled || this.shutdown.signal.aborted) return false;
    this.claimId ??= randomUUID();
    let claimed: unknown;
    try { claimed = await this.request("claims", { claimId: this.claimId, imageDigest: this.config.imageDigest }, this.shutdown.signal); }
    catch (error) {
      if (error instanceof TuningHttpError && [404,409].includes(error.status)) this.claimId = undefined;
      throw error;
    }
    if (claimed !== null) {
      const work = RockdevTuningWorkSchema.parse(claimed), { claimId, lease: _lease, workSha256, ...body } = work;
      if (claimId !== this.claimId || work.imageDigest !== this.config.imageDigest || tuningDigest(body) !== workSha256) throw new Error("tuning_work_integrity");
      this.claimId = undefined;
      await this.search(work); await this.flushReceipt(); return true;
    }
    this.claimId = undefined;
    const source = await this.request("source-work", undefined, this.shutdown.signal);
    if (source === null) return false;
    const work = RockdevTuningSourceWorkSchema.parse(source);
    await this.native.verifySources(work, this.shutdown.signal);
    await this.native.workspace(async directory => {
      const coverage = await this.native.index(work, directory, this.shutdown.signal);
      // Keep the source bytes bound across native execution as well as intake.
      await this.native.verifySources(work, this.shutdown.signal);
      const receipt = RockdevTuningCoverageReceiptSchema.parse({ schemaVersion: 1, contract: "topomare.rockdev.detector-tuning-coverage.v1",
        sourceRegistrationId: work.sourceRegistrationId, sourceArtifactDigests: Object.fromEntries(work.artifacts.map(item => [item.kind, item.sha256])),
        sourceWorkSha256: work.sourceWorkSha256, coverage, readerImageDigest: this.config.imageDigest });
      const acknowledgement = RockdevTuningCoverageImportResponseSchema.parse(await this.request("source-coverage", { canonicalReceipt: canonicalJson(receipt) }));
      if (acknowledgement.sourceRegistrationId !== receipt.sourceRegistrationId || acknowledgement.receiptSha256 !== tuningDigest(receipt)) {
        throw new Error("tuning_coverage_acknowledgement_mismatch");
      }
    });
    return true;
  }

  private async search(work: RockdevTuningWork): Promise<void> {
    const execution = new AbortController(), signal = AbortSignal.any([execution.signal, this.shutdown.signal]);
    let lease = work.lease, completedTrials = 0, phase: "TRAINING" | "SEARCH" | "RECEIPT" = "TRAINING";
    let renewal: Promise<void> | undefined, timer: ReturnType<typeof setTimeout> | undefined, renewing = true, leaseFailure: unknown;
    const renew = (): Promise<void> => {
      if (renewal) return renewal;
      const request = { claimId: work.claimId, eventId: randomUUID(), expectedEventId: lease.eventId,
        expectedRevision: lease.revision, completedTrials, phase };
      renewal = (async () => {
        for (let attempt = 0; ; attempt++) {
          try {
            const ack = RockdevTuningHeartbeatResponseSchema.parse(await this.request(`jobs/${work.jobId}/heartbeat`, request, signal));
            if (ack.jobId !== work.jobId || ack.claimId !== work.claimId || ack.lease.eventId !== request.eventId ||
                ack.lease.revision !== request.expectedRevision + 1) throw new Error("tuning_heartbeat_integrity");
            lease = ack.lease; return;
          } catch (error) {
            // Retry the identical CAS event after a lost response. A refused
            // claim or malformed acknowledgement is terminal for this worker.
            if (attempt === 2 || signal.aborted || error instanceof TuningHttpError && error.status < 500 ||
                error instanceof Error && error.message === "tuning_heartbeat_integrity") throw error;
          }
        }
      })().catch(error => { leaseFailure = error; execution.abort(error); }).finally(() => { renewal = undefined; });
      return renewal;
    };
    const schedule = () => {
      if (!renewing || signal.aborted) return;
      timer = setTimeout(() => { void renew().then(schedule); }, Math.max(100, Math.min(60_000, (Date.parse(lease.expiresAt) - Date.now()) / 3)));
    };
    let receipt: RockdevTuningReceipt | undefined;
    schedule();
    try {
      await this.native.workspace(async directory => {
        await this.native.verifySources(work.source, signal);
        const items = await this.training(work, signal), windows = items.map(item => item.window);
        phase = "SEARCH";
        receipt = await runTuningSearch({ ...work, training: items.map(item => item.truth),
          evaluate: async (configuration, index) => {
            signal.throwIfAborted(); return this.native.evaluate(work.source, configuration, windows, directory, index, signal);
          },
          onTrial: async trial => {
            completedTrials = trial.index + 1; signal.throwIfAborted();
            if (completedTrials === 64) {
              await this.native.verifySources(work.source, signal); phase = "RECEIPT";
              if (renewal) await renewal;
              signal.throwIfAborted(); await renew(); signal.throwIfAborted();
            }
          },
        });
      });
    } catch (error) {
      // Cleanup failure after the search also retains all completed trials.
      const failure = receipt && receipt.outcome !== "FAILED" ? new TuningSearchFailure(receipt.trials.at(-1)!.configuration,
        receipt.trials, { cause: error }, "REPORTING") : error;
      receipt = tuningFailureReceipt(work, failure, this.failureEvidence(leaseFailure ?? error));
    } finally {
      renewing = false; clearTimeout(timer); if (renewal) await renewal;
    }
    if (!receipt) throw new Error("tuning_search_receipt_missing");
    this.pendingReceipt = { jobId: work.jobId, claimId: work.claimId, canonicalReceipt: canonicalJson(receipt), receiptSha256: receipt.receiptSha256 };
  }

  private async training(work: RockdevTuningWork, signal: AbortSignal): Promise<RockdevTuningTrainingItem[]> {
    const items: RockdevTuningTrainingItem[] = []; let cursor: string | null = null, bytes = 0;
    do {
      const query = new URLSearchParams({ claimId: work.claimId, ...(cursor ? { cursor } : {}) });
      const page = RockdevTuningTrainingPageSchema.parse(await this.request(`jobs/${work.jobId}/training?${query}`, undefined, signal));
      if (page.jobId !== work.jobId || page.claimId !== work.claimId || page.snapshotSha256 !== work.snapshotSha256) throw new Error("tuning_training_binding_mismatch");
      for (const item of page.items) {
        bytes += Buffer.byteLength(canonicalJson(item));
        if (item.ordinal !== items.length || items.length >= work.trainingItemCount || bytes > 16 * 1_048_576) throw new Error("tuning_training_manifest_invalid");
        items.push(item);
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
    if (items.length !== work.trainingItemCount || tuningDigest(items) !== work.trainingSha256) throw new Error("tuning_training_manifest_invalid");
    return items;
  }

  private failureEvidence(error: unknown): RockdevTuningFailureEvidence {
    const cause = error instanceof TuningSearchFailure ? error.cause : error;
    const message = cause instanceof Error ? cause.message : "unknown_failure";
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    if (cause instanceof TuningNativeFailure) return { ...cause.evidence, errorSha256: hash(message) };
    return { code: /^[a-z][a-z0-9_]{0,99}$/u.test(message) ? message : "tuning_worker_failure", errorSha256: hash(message),
      exitCode: null, signal: null, stdoutSha256: hash(""), stderrSha256: hash(""), stderrExcerpt: "" };
  }

  private async flushReceipt(): Promise<void> {
    const pending = this.pendingReceipt!;
    // This bounded request remains available during graceful shutdown, and
    // retries keep the original bytes even after the claim has expired.
    const ack = RockdevTuningReceiptImportResponseSchema.parse(await this.request(`jobs/${pending.jobId}/receipts`,
      { claimId: pending.claimId, canonicalReceipt: pending.canonicalReceipt }));
    if (ack.jobId !== pending.jobId || ack.receiptSha256 !== pending.receiptSha256) throw new Error("tuning_receipt_acknowledgement_mismatch");
    this.pendingReceipt = undefined;
  }

  private async request(path: string, body?: unknown, signal?: AbortSignal): Promise<unknown | null> {
    const abort = new AbortController(), timeout = setTimeout(() => abort.abort(), 30_000);
    try {
      const response = await this.transport(`${this.config.apiOrigin}/internal/v1/rockdev/detector-tuning/${path}`, {
        method: body === undefined ? "GET" : "POST", redirect: "error", signal: signal ? AbortSignal.any([abort.signal, signal]) : abort.signal,
        headers: { authorization: `Bearer ${this.config.token}`, "cache-control": "no-store", ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: canonicalJson(body) }),
      });
      if (!response.ok) { await response.body?.cancel(); throw new TuningHttpError(response.status); }
      if (response.status === 204) return null;
      if (!response.body) throw new Error("tuning_empty_response");
      const reader = response.body.getReader(), chunks: Uint8Array[] = []; let bytes = 0;
      try {
        while (true) {
          const chunk = await reader.read(); if (chunk.done) break;
          bytes += chunk.value.length;
          if (bytes > 2 * 1_048_576) { await reader.cancel(); throw new Error("tuning_response_too_large"); }
          chunks.push(chunk.value);
        }
      } finally { reader.releaseLock(); }
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    } finally { clearTimeout(timeout); }
  }
}
