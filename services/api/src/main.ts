import {startScanningMaintenance} from './rockdev/scanning-maintenance.js';
import { AccessService } from "./access-service.js";
import { loadConfig, readPlatformClientSecret } from "./config.js";
import { createDatabasePool } from "./database.js";
import { DrawpileExternalAuthService, DrawpileTokenSigner } from "./drawpile-auth-service.js";
import { HttpPlatformRockdevAuthorizationProvider } from "./platform-rockdev-authorization-provider.js";
import {HttpPlatformActorLabels} from './platform-actor-labels.js';
import { PlatformClientCredentialsTokenProvider } from "./platform-service-token-provider.js";
import { HttpRockdbCatalogProposalBoundary } from "./rockdev/catalog-proposal-boundary.js";
import { HttpManagedCatalogBoundary } from "./rockdev/managed-catalog-boundary.js";
import { RockdevManagedCatalogService, startManagedCatalogWorker } from "./rockdev/managed-catalog-service.js";
import {
  DrawingRevisionWorker,
  HttpDrawingRevisionProducer,
  startDrawingRevisionWorker,
} from "./rockdev/drawing-revision-worker.js";
import {
  DrawpileExportSourceProducer,
  HttpDrawpileExportSourceGateway,
  PostgresDrawpileExportSourcePublicationDatabase,
} from "./rockdev/drawpile-export-source-producer.js";
import { HttpRockdevMediaGateway } from "./rockdev/media-gateway.js";
import { MerginBrowserSessionService } from "./rockdev/mergin-browser-session-service.js";
import { loadRockdevMapCatalog } from "./rockdev/map-catalog-service.js";
import { createServer } from "./server.js";

const config = await loadConfig();
const pool = createDatabasePool(config.databaseUrl);
const platformServiceToken = new PlatformClientCredentialsTokenProvider({
  issuer: config.platformAuthorization.issuer,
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
const actorLabels=new HttpPlatformActorLabels(config.platformAuthorization.origin,
  ()=>platformServiceToken.token(),config.platformAuthorization.timeoutMs);
const access = new AccessService(platformAuthorization);
const catalogProposals = new HttpRockdbCatalogProposalBoundary(
  config.rockdb.origin,
  config.rockdb.timeoutMs,
);
const managedCatalog = new HttpManagedCatalogBoundary(
  config.rockdb.origin,
  () => platformServiceToken.token(),
  config.rockdb.timeoutMs,
);
const drawingRevisionProducer = config.drawingRevisionProducer
  ? new HttpDrawingRevisionProducer(
      config.drawingRevisionProducer.origin,
      config.drawingRevisionProducer.token,
      config.drawingRevisionProducer.timeoutMs,
    )
  : undefined;
const mediaGateway = config.mediaGateway
  ? new HttpRockdevMediaGateway(
      config.mediaGateway.controlOrigin,
      config.mediaGateway.publicOrigin,
      config.mediaGateway.token,
      config.mediaGateway.timeoutMs,
    )
  : undefined;
const drawpileExportSource = config.drawpileExportSource && config.mediaGateway
  ? new DrawpileExportSourceProducer(
      new PostgresDrawpileExportSourcePublicationDatabase(pool),
      new HttpDrawpileExportSourceGateway(
        config.mediaGateway.controlOrigin,
        config.drawpileExportSource.writeToken,
        config.drawpileExportSource.timeoutMs,
      ),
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
const merginBrowserSession = config.merginBrowserSession
  ? new MerginBrowserSessionService(pool, {
      credential: config.merginBrowserSession.credential,
      internalOrigin: config.merginBrowserSession.internalOrigin,
      publicOrigin: config.merginBrowserSession.publicOrigin,
      projectId: config.merginBrowserSession.projectId,
      projectPath: config.merginBrowserSession.projectPath,
      handoffTtlMs: config.merginBrowserSession.handoffTtlMs,
      requestTimeoutMs: config.merginBrowserSession.timeoutMs,
    })
  : undefined;
const mapCatalog = config.mapCatalogFile
  ? await loadRockdevMapCatalog(config.mapCatalogFile)
  : undefined;
const server = createServer({
  pool,
  access,
  actorLabels,
  catalogProposals,
  managedCatalog,
  catalogEvidenceToken: config.catalogEvidence.token,
  catalogEvidenceTtlMs: config.catalogEvidence.ttlMs,
  featureFlags: config.featureFlags,
  ...(mediaGateway ? { rockdevMediaGateway: mediaGateway } : {}),
  ...(drawpileExternalAuth ? { drawpileExternalAuth } : {}),
  ...(config.drawpileExternalAuth ? { drawpileEditorOrigin: config.drawpileExternalAuth.origin } : {}),
  ...(config.drawpileActivityToken ? { drawpileActivityToken: config.drawpileActivityToken } : {}),
  ...(merginBrowserSession ? { merginBrowserSession } : {}),
  ...(drawpileExportSource && config.drawpileExportSource ? {
    drawpileExportSource: {
      producer: drawpileExportSource,
      serviceToken: config.drawpileExportSource.producerToken,
      maximumPngBytes: config.drawpileExportSource.maximumPngBytes,
    },
  } : {}),
  ...(mapCatalog ? { mapCatalog } : {}),
  ...(config.mapCacheRoot ? {nationalMap:{cacheRoot:config.mapCacheRoot,archiveRoot:"/map-data"}} : {}),
  ...(config.discoveryWorker ? { discoveryWorker: config.discoveryWorker } : {}),
  ...(config.dgtAgentImageDigest ? { dgtAgentImageDigest: config.dgtAgentImageDigest } : {}),
});

const stopScanningMaintenance=startScanningMaintenance(pool,error=>server.log.error({err:error},'Scanning maintenance failed; pending work retained'));
const stopManagedCatalogWorker=startManagedCatalogWorker(
  new RockdevManagedCatalogService(pool,managedCatalog),
  error=>server.log.error({err:error},'Managed Catalog publication failed; pending work retained'),
);
const stopDrawingRevisionWorker = drawingRevisionProducer && config.drawingRevisionProducer
  ? startDrawingRevisionWorker(
      new DrawingRevisionWorker(pool, drawingRevisionProducer),
      error => server.log.error({ err: error }, "Drawing revision reconciliation failed; pending work retained"),
      config.drawingRevisionProducer.pollMs,
    )
  : async () => undefined;
const shutdown = async (): Promise<void> => {
  await stopScanningMaintenance();
  await stopManagedCatalogWorker();
  await stopDrawingRevisionWorker();
  await server.close();
  await pool.end();
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await server.listen({ host: config.httpHost, port: config.httpPort });
