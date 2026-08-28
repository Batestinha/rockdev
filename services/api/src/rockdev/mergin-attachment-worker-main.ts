import {
  MerginAttachmentDatabase,
  MerginAttachmentWorker,
  MerginSourceImageGatewayClient,
  loadMerginAttachmentWorkerConfig,
} from "@topomare/rockdev-mergin-attachment-worker";
import { verifyPixelDecoderKnownAnswer } from "@topomare/rockdev-pixel-decoder";
import { createDatabasePool } from "../database.js";
import { MerginCe2025_7_3HttpTransport } from "./mergin-ce-2025-7-3-http-transport.js";
import { rm, writeFile } from "node:fs/promises";

const READINESS_PATH = "/tmp/rockdev-mergin-attachment-ready";

const config = await loadMerginAttachmentWorkerConfig();
await verifyPixelDecoderKnownAnswer();
const pool = createDatabasePool(config.databaseUrl);
const database = new MerginAttachmentDatabase(pool);
const transport = new MerginCe2025_7_3HttpTransport({
  baseUrl: config.merginOrigin,
  providerNamespace: config.providerNamespace,
  readCredential: config.readCredential,
  extractGeoPackage: async () => {
    throw new Error("attachment worker cannot extract GeoPackages");
  },
  requestTimeoutMs: config.requestTimeoutMilliseconds,
  metadataMaxBytes: config.metadataMaxBytes,
  attachmentMaxBytes: config.attachmentMaxBytes,
});
const worker = new MerginAttachmentWorker(
  database,
  transport,
  new MerginSourceImageGatewayClient(
    config.gatewayOrigin,
    config.sourceGatewayToken,
    config.promotionGatewayToken,
    config.requestTimeoutMilliseconds,
  ),
  {
    workerInstanceId: config.workerInstanceId,
    leaseSeconds: config.leaseSeconds,
    maximumPixels: config.maximumPixels,
  },
);

let stopping = false;
let wake: (() => void) | undefined;
const requestStop = (): void => {
  stopping = true;
  wake?.();
};
process.once("SIGINT", requestStop);
process.once("SIGTERM", requestStop);

try {
  await database.assertAccessBoundary();
  while (!stopping) {
    try {
      const handled = await worker.runOnce();
      await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });
      if (handled) continue;
    } catch (error) {
      process.stderr.write(`${JSON.stringify({
        event: "topomare.mergin_attachment.cycle_failed",
        errorKind: error instanceof Error ? error.constructor.name : "UnexpectedError",
      })}\n`);
    }
    if (stopping) break;
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, config.pollMilliseconds);
      wake = () => {
        clearTimeout(timeout);
        resolve();
      };
    });
    wake = undefined;
  }
} finally {
  await rm(READINESS_PATH, { force: true }).catch(() => undefined);
  await pool.end();
}
