import { createDatabasePool } from "../database.js";
import { loadRecordingProviderConfig } from "./recording-provider-config.js";
import { createRecordingProviderServer } from "./recording-provider-server.js";
import { assertRecordingProviderDatabaseContract } from "./recording-provider-database-contract.js";

process.umask(0o077);

const config = await loadRecordingProviderConfig();
const pool = createDatabasePool(config.databaseUrl);
await assertRecordingProviderDatabaseContract(pool);
const server = createRecordingProviderServer({ config, pool });
let closing: Promise<void> | undefined;
const close = (): Promise<void> => closing ??= Promise.allSettled([
  server.close(), pool.end(),
]).then(() => {
  config.capabilityHmac.fill(0);
  config.tlsKey.fill(0);
  config.tlsCertificate.fill(0);
});
process.once("SIGTERM", () => { void close(); });
process.once("SIGINT", () => { void close(); });
await server.listen({ host: config.host, port: config.port });
process.stdout.write("topomare-rockdev-recording-provider listening\n");
