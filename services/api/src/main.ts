import { AccessService } from "./access-service.js";
import { loadConfig, readPlatformClientSecret } from "./config.js";
import { createDatabasePool } from "./database.js";
import { DrawpileExternalAuthService, DrawpileTokenSigner } from "./drawpile-auth-service.js";
import { HttpPlatformRockdevAuthorizationProvider } from "./platform-rockdev-authorization-provider.js";
import { PlatformClientCredentialsTokenProvider } from "./platform-service-token-provider.js";
import { HttpRockdbCatalogProposalBoundary } from "./rockdev/catalog-proposal-boundary.js";
import { HttpRockdevMediaGateway } from "./rockdev/media-gateway.js";
import { createServer } from "./server.js";

const config = await loadConfig();
const pool = createDatabasePool(config.databaseUrl);
const platformServiceToken = new PlatformClientCredentialsTokenProvider({
  issuer: config.platformAuthorization.issuer,
  tokenEndpoint: config.platformAuthorization.tokenEndpoint,
  clientId: config.platformAuthorization.clientId,
  readClientSecret: () => readPlatformClientSecret(
    config.platformAuthorization.clientSecretFile,
  ),
  timeoutMs: config.platformAuthorization.timeoutMs,
});
const platformAuthorization = new HttpPlatformRockdevAuthorizationProvider(
  config.platformAuthorization.origin,
  () => platformServiceToken.token(),
  config.platformAuthorization.timeoutMs,
);
const access = new AccessService(platformAuthorization);
const catalogProposals = new HttpRockdbCatalogProposalBoundary(
  config.rockdb.origin,
  config.rockdb.timeoutMs,
);
const mediaGateway = config.mediaGateway
  ? new HttpRockdevMediaGateway(
      config.mediaGateway.controlOrigin,
      config.mediaGateway.publicOrigin,
      config.mediaGateway.token,
      config.mediaGateway.timeoutMs,
    )
  : undefined;
const drawpileExternalAuth = config.drawpileExternalAuth
  ? new DrawpileExternalAuthService(
      pool,
      new DrawpileTokenSigner(
        config.drawpileExternalAuth.privateKey,
        config.drawpileExternalAuth.keyId,
      ),
      {
        group: config.drawpileExternalAuth.group,
        origin: config.drawpileExternalAuth.origin,
      },
    )
  : undefined;
const server = createServer({
  pool,
  access,
  catalogProposals,
  catalogEvidenceToken: config.catalogEvidence.token,
  catalogEvidenceTtlMs: config.catalogEvidence.ttlMs,
  ...(mediaGateway ? { rockdevMediaGateway: mediaGateway } : {}),
  ...(drawpileExternalAuth ? { drawpileExternalAuth } : {}),
});

const shutdown = async (): Promise<void> => {
  await server.close();
  await pool.end();
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await server.listen({ host: config.httpHost, port: config.httpPort });
