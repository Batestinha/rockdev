import { createHash } from "node:crypto";
import type { DrawpileTopoContributionAgentRequest } from "@topomare/rockdev-contracts";

export class RecordingUnavailableError extends Error {
  constructor() {
    super("offline Drawpile recording is unavailable");
  }
}

export class RecordingRejectedError extends Error {
  constructor(readonly code: "recording_digest_mismatch" | "recording_contract_mismatch") {
    super("offline Drawpile recording failed immutable verification");
  }
}

export interface RecordingReader {
  read(request: DrawpileTopoContributionAgentRequest): Promise<Buffer>;
}

export interface ProtectedRecordingReaderOptions {
  recordingOrigin: string;
  maximumBytes: number;
  minimumAuthorizationLifetimeMs: number;
  fetchTimeoutMs: number;
  fetchImplementation?: typeof fetch;
  now?: () => number;
}

export class ProtectedRecordingReader implements RecordingReader {
  readonly #fetch: typeof fetch;
  readonly #now: () => number;

  constructor(private readonly options: ProtectedRecordingReaderOptions) {
    this.#fetch = options.fetchImplementation ?? fetch;
    this.#now = options.now ?? Date.now;
  }

  async read(request: DrawpileTopoContributionAgentRequest): Promise<Buffer> {
    const authorization = request.recordingReadAuthorization;
    const expiresAt = Date.parse(authorization.expiresAt);
    const lifetime = expiresAt - this.#now();
    const url = new URL(authorization.url);
    if (
      !Number.isFinite(expiresAt) ||
      lifetime < this.options.minimumAuthorizationLifetimeMs ||
      lifetime > 120_000 ||
      url.origin !== this.options.recordingOrigin ||
      authorization.contributionId !== request.contributionId ||
      authorization.sha256 !== request.recordingSha256 ||
      authorization.byteSize !== request.recordingByteSize
    ) {
      throw new RecordingUnavailableError();
    }
    let response: Response;
    try {
      response = await this.#fetch(authorization.url, {
        method: "GET",
        redirect: "error",
        headers: { accept: "application/x-drawpile-recording" },
        signal: AbortSignal.timeout(this.options.fetchTimeoutMs),
      });
    } catch {
      throw new RecordingUnavailableError();
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      throw new RecordingRejectedError("recording_contract_mismatch");
    }
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new RecordingUnavailableError();
    }
    if (response.headers.get("content-type")?.split(";", 1)[0]?.trim() !==
        "application/x-drawpile-recording") {
      await response.body.cancel().catch(() => undefined);
      throw new RecordingRejectedError("recording_contract_mismatch");
    }
    const declaredLength = Number(response.headers.get("content-length"));
    if (declaredLength !== request.recordingByteSize ||
        declaredLength > this.options.maximumBytes) {
      await response.body.cancel().catch(() => undefined);
      throw new RecordingRejectedError("recording_contract_mismatch");
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > request.recordingByteSize || total > this.options.maximumBytes) {
          throw new RecordingRejectedError("recording_contract_mismatch");
        }
        chunks.push(Buffer.from(value));
      }
      const recording = Buffer.concat(chunks, total);
      for (const chunk of chunks) chunk.fill(0);
      if (recording.length !== request.recordingByteSize) {
        recording.fill(0);
        throw new RecordingRejectedError("recording_contract_mismatch");
      }
      if (createHash("sha256").update(recording).digest("hex") !== request.recordingSha256) {
        recording.fill(0);
        throw new RecordingRejectedError("recording_digest_mismatch");
      }
      return recording;
    } finally {
      for (const chunk of chunks) chunk.fill(0);
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}
