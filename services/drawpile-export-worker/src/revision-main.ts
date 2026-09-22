import { join } from "node:path";
import { DrawpileExportCommandClient } from "./command-agent.js";
import { loadDrawingRevisionProducerConfig } from "./revision-config.js";
import {
  DrawingRevisionProducerService,
  ProtectedRevisionMediaPublisher,
} from "./revision-producer.js";
import { SqliteDrawingRevisionReceiptStore } from "./revision-receipt-store.js";
import { createDrawingRevisionProducerServer } from "./revision-server.js";
import { NativeDrawpileExportVerifier } from "./verifier.js";

process.umask(0o077);
const config = await loadDrawingRevisionProducerConfig();
const commands = new DrawpileExportCommandClient(
  config.commandAgentOrigin,
  config.commandAgentToken,
  config.requestTimeoutMs,
);
const verifier = new NativeDrawpileExportVerifier(config);
const receipts = new SqliteDrawingRevisionReceiptStore(
  join(config.artifactRoot, "drawing-revision-receipts.sqlite"),
);
const producer = new DrawingRevisionProducerService(
  commands,
  verifier,
  new ProtectedRevisionMediaPublisher(
    config.mediaControlOrigin,
    config.mediaPublicOrigin,
    config.rockdevOrigin,
    config.mediaToken,
    config.requestTimeoutMs,
  ),
  receipts,
  config.artifactRoot,
);
const server = createDrawingRevisionProducerServer({
  serviceToken: config.serviceToken,
  producer,
  requestTimeoutMs: config.requestTimeoutMs,
});

await Promise.all([commands.assertContract(), verifier.assertRuntime()]);

let closing: Promise<void> | undefined;
const close = (): Promise<void> => {
  closing ??= (async () => {
    await server.close().catch(() => undefined);
    receipts.close();
    config.signingKey.fill(0);
  })();
  return closing;
};
const closeForSignal = (): void => {
  void close().then(() => process.exit(0), () => process.exit(1));
};
process.once("SIGINT", closeForSignal);
process.once("SIGTERM", closeForSignal);

try {
  await server.listen({ host: config.httpHost, port: config.httpPort });
  process.stdout.write("topomare-drawing-revision-producer listening\n");
} catch (error) {
  await close();
  throw error;
}
