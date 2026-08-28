import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { DrawpileExportPublicationClaim } from "./database.js";

export class DrawpileExportPublicationUnavailableError extends Error {}
export class DrawpileExportPublicationConflictError extends Error {}

export class DrawpileExportPublisher {
  readonly #authorization: string;

  constructor(
    private readonly origin: string,
    producerToken: string,
    private readonly artifactRoot: string,
    private readonly maximumBytes: number,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#authorization = `Bearer ${producerToken}`;
  }

  async publish(claim: DrawpileExportPublicationClaim): Promise<void> {
    if (claim.object_key !== `sha256/${claim.sha256.slice(0, 2)}/${claim.sha256}`) {
      throw new DrawpileExportPublicationConflictError();
    }
    const path = join(this.artifactRoot, claim.object_key);
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      .catch(() => { throw new DrawpileExportPublicationConflictError(); });
    let bytes: Buffer;
    try {
      const stat = await handle.stat();
      if (
        !stat.isFile() || stat.size !== claim.byte_size ||
        stat.size < 1 || stat.size > this.maximumBytes
      ) throw new DrawpileExportPublicationConflictError();
      bytes = await handle.readFile();
    } finally {
      await handle.close().catch(() => undefined);
    }
    try {
      if (createHash("sha256").update(bytes).digest("hex") !== claim.sha256) {
        throw new DrawpileExportPublicationConflictError();
      }
      let response: Response;
      try {
        response = await this.fetchImplementation(
          `${this.origin}/internal/v1/drawpile-export-source/${encodeURIComponent(claim.export_artifact_id)}`,
          {
            method: "PUT",
            redirect: "error",
            headers: {
              authorization: this.#authorization,
              "content-type": "image/png",
              "content-length": String(bytes.length),
              accept: "application/json",
            },
            body: bytes,
            signal: AbortSignal.timeout(this.timeoutMs),
          },
        );
      } catch {
        throw new DrawpileExportPublicationUnavailableError();
      }
      if (response.status === 409 || response.status === 404 || response.status === 422) {
        await response.body?.cancel().catch(() => undefined);
        throw new DrawpileExportPublicationConflictError();
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        throw new DrawpileExportPublicationUnavailableError();
      }
      const responseBytes = Buffer.from(await response.arrayBuffer());
      if (
        responseBytes.length < 2 || responseBytes.length > 65_536 ||
        response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json"
      ) throw new DrawpileExportPublicationUnavailableError();
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(responseBytes));
    } finally {
      bytes.fill(0);
    }
  }
}
