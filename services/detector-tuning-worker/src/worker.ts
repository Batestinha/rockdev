import { canonicalJson, RockdevTuningCoverageReceiptSchema, RockdevTuningSourceWorkSchema,
  RockdevTuningCoverageImportResponseSchema } from "@topomare/rockdev-contracts";
import { tuningDigest } from "@topomare/rockdev-detector-tuning";
import type { DetectorTuningWorkerConfig } from "./config.js";
import { DetectorTuningNative } from "./native.js";

export class DetectorTuningWorker {
  constructor(private readonly config: DetectorTuningWorkerConfig, private readonly native = new DetectorTuningNative(config), private readonly transport: typeof fetch = fetch) {}
  async runOnce(): Promise<boolean> {
    if (!this.config.enabled) return false;
    const source = await this.request("source-work");
    if (source === null) return false;
    const work = RockdevTuningSourceWorkSchema.parse(source);
    await this.native.verifySources(work);
    await this.native.workspace(async directory => {
      const coverage = await this.native.index(work, directory);
      // Keep the source bytes bound across native execution as well as intake.
      await this.native.verifySources(work);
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
  private async request(path: string, body?: unknown): Promise<unknown | null> {
    const abort = new AbortController(), timeout = setTimeout(() => abort.abort(), 30_000);
    try {
      const response = await this.transport(`${this.config.apiOrigin}/internal/v1/rockdev/detector-tuning/${path}`, {
        method: body === undefined ? "GET" : "POST", redirect: "error", signal: abort.signal,
        headers: { authorization: `Bearer ${this.config.token}`, "cache-control": "no-store", ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: canonicalJson(body) }),
      });
      if (!response.ok) { await response.body?.cancel(); throw new Error(`tuning_http_${response.status}`); }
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
