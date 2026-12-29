import {listenForWork} from './durable-pass.js';
import {sourceMapBytes} from "./rockdev/source-map-bytes.js";
import {GeographyClient,GeographyProviderError} from '@topomare/geography-client';
import {bindScannerGrid} from './rockdev/regional-grid.js';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingCache,startClimbingCache} from './rockdev/climbing-cache.js';
import {LeadProjection,startLeadProjection} from './rockdev/lead-projection.js';
import {DetectionSchedule,startDetectionSchedule} from './rockdev/detection-schedule.js';
import {RegionalLearning,startRegionalLearning} from './rockdev/regional-learning.js';
import {BUILT_IN_RUNNERS} from './rockdev/detectors/runners.js';
import {proxyArchiveCatalog} from './rockdev/shared-geography.js';
import {activateGeographyProfile,loadGeographyProfile} from './rockdev/geography-profile.js';
import {CatalogSourceImporter,startCatalogSourceImports} from './rockdev/catalog-source-importer.js';
import {SourceTopoFeed,SourceTopoImporter,sourceImportAccess,startSourceTopoImports} from './rockdev/source-topo-importer.js';
import {RockdevPhotoReplacementService} from './rockdev/photo-replacement-service.js';
import {RockdevPhotoService} from './rockdev/photo-service.js';
import {RockdevTopoWorkflowService} from './rockdev/topo-workflow-service.js';
import {ClimbingNative} from './rockdev/climbing-native.js';
import {ClimbingRenderSync,startClimbingRenderSync} from './rockdev/climbing-render-sync.js';
import {SOURCE_IMPORT_ACTOR} from './rockdev/source-topo-importer.js';
import {CatalogProjectionProducer,startCatalogProjection} from './rockdev/catalog-projection.js';
import {HttpPlatformOsm} from './platform-osm.js';
import {osmOrigin} from './rockdev/osm-client.js';
import {startPublicScoutingContextCache} from './rockdev/catalog-scouting-cache.js';
import {IMAGERY_WARM_CHECK_MS,claimImageryWarm,placeExtents,startImageryWarm} from './rockdev/imagery-warm.js';
import {CatalogScoutingContextService} from './rockdev/catalog-scouting-context.js';
import {HttpReviewedFactBoundary} from './rockdev/reviewed-fact-boundary.js';
import {ReviewedFactsService,startReviewedFactsWorker} from './rockdev/reviewed-facts-service.js';
import { startActivityProvider } from "./activity-provider-runtime.js";
import { readRockdevActivity } from "./activity-provider.js";
import {startScanningMaintenance} from './rockdev/scanning-maintenance.js';
import {startScanningSourceMaintenance} from './rockdev/scanning-source-maintenance.js';
import { AccessService } from "./access-service.js";
import { loadConfig, readPlatformClientSecret } from "./config.js";
import { createDatabasePool } from "./database.js";
import { DrawpileExternalAuthService, DrawpileTokenSigner } from "./drawpile-auth-service.js";
import { HttpPlatformRockdevAuthorizationProvider } from "./platform-rockdev-authorization-provider.js";
import {HttpPlatformActorLabels} from './platform-actor-labels.js';
import { PlatformClientCredentialsTokenProvider } from "./platform-service-token-provider.js";
import {HttpPlatformProviderAccounts} from './platform-provider-accounts.js';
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
import { loadRockdevMapCatalog } from "./rockdev/map-catalog-service.js";
import { createServer } from "./server.js";

const config = await loadConfig();
const pool = createDatabasePool(config.databaseUrl);
if(config.sharedClimbing)await pool.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=false WHERE singleton');
// Progressive exploration: a find inside an area lead is recorded and the area stays open (ops notes, "Progressive
// exploration"). Leads carry the reopening and the outcome in force, so it needs the lead projection.
const progressiveAreas=process.env.ROCKDEV_PROGRESSIVE_AREAS==='enabled';
if(progressiveAreas&&process.env.ROCKDEV_LEAD_PROJECTION!=='enabled')throw new Error('ROCKDEV_PROGRESSIVE_AREAS=enabled needs ROCKDEV_LEAD_PROJECTION=enabled');
const climbingCache=config.sharedClimbing?new ClimbingCache(pool,new ClimbingClient(config.sharedClimbing.origin,config.sharedClimbing.cacheToken),undefined,progressiveAreas):undefined;
const sharedClimbing=config.sharedClimbing?new ClimbingClient(config.sharedClimbing.origin,config.sharedClimbing.token):undefined;
if(climbingCache)while(await climbingCache.poll()){ /* Finish owner bootstrap before specialist jobs start. */ }
if(config.geographyProfileFile)await activateGeographyProfile(pool,await loadGeographyProfile(config.geographyProfileFile));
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
const sharedGeography=config.sharedGeography?new GeographyClient(config.sharedGeography.origin,config.sharedGeography.token):undefined;
if(process.env.ROCKDEV_DEPLOYMENT_MODE!=='development'&&!sharedGeography)throw Error('Production geography requires the Rockexplorer service');
// The scanner's grid comes from the installed regional configuration. An older Geography service, or one without the
// catalogue, leaves whatever grid is already bound; the API starts either way.
const bindRegionalGrid=async()=>{
  if(!sharedGeography)return;
  try{const outcome=await bindScannerGrid(pool,sharedGeography);if(outcome.state!=='UNCHANGED')console.info(JSON.stringify({event:'rockdev.scanner_grid',...outcome}));}
  catch(error){console.warn(JSON.stringify({event:'rockdev.scanner_grid',state:'UNAVAILABLE',code:error instanceof GeographyProviderError?error.code:'failed'}));}
};
void bindRegionalGrid();
const mapCatalog = sharedGeography?proxyArchiveCatalog(await sharedGeography.json('/v1/catalog'),process.env.ROCKDEV_PUBLIC_ORIGIN??(()=>{throw Error('ROCKDEV_PUBLIC_ORIGIN is required for same-origin geographic archives');})()):config.mapCatalogFile
  ? await loadRockdevMapCatalog(config.mapCatalogFile)
  : undefined;
const reviewedFactBoundary=config.reviewedDeliveryToken?new HttpReviewedFactBoundary(config.rockdb.origin,config.platformAuthorization.origin,config.reviewedDeliveryToken,()=>platformServiceToken.token(),config.rockdb.timeoutMs):undefined;
const catalogSourceImports=!config.sharedClimbing&&config.projectionToken?new CatalogSourceImporter(pool,config.rockdb.origin,config.projectionToken):undefined;
const leadProjection=new LeadProjection(pool,{progressiveAreas});
const detectionSchedule=new DetectionSchedule(pool,sharedGeography,BUILT_IN_RUNNERS,'rockdev-api:'+process.pid);
// Learning from findings is switched on per installation, after its detectors run (rollout step 9).
const regionalLearning=new RegionalLearning(pool,{enabled:process.env.ROCKDEV_REGIONAL_LEARNING==='enabled'});
const server = createServer({
  leadProjection,
  detectionSchedule,
  regionalLearning,
  regionalGridChanged:bindRegionalGrid,
  ...(sharedClimbing?{sharedClimbing,climbingCache}:{}),
  ...(config.projectionToken?{sourceMapBytes:sourceMapBytes(config.rockdb.origin,config.projectionToken)}:{}),
  ...(sharedGeography?{sharedGeography}:{}),
  ...(catalogSourceImports?{catalogSourceImports}:{}),
  platformOsm:new HttpPlatformOsm(config.platformAuthorization.origin,()=>platformServiceToken.token()),
  osm:{origin:osmOrigin(process.env.ROCKDEV_OSM_ORIGIN??'https://www.openstreetmap.org'),publishingEnabled:process.env.ROCKDEV_OSM_PUBLISH_ENABLED==='true'},
  catalogScoutingContext:new CatalogScoutingContextService(config.rockdb.origin,config.rockdb.timeoutMs),
  ...(reviewedFactBoundary?{reviewedFactBoundary}:{}),
  pool,
  access,
  actorLabels,
  providerAccounts:new HttpPlatformProviderAccounts(config.platformAuthorization.origin,
    ()=>platformServiceToken.token(),config.platformAuthorization.timeoutMs),
  catalogProposals,
  managedCatalog,
  catalogEvidenceToken: config.catalogEvidence.token,
  catalogEvidenceTtlMs: config.catalogEvidence.ttlMs,
  featureFlags: config.featureFlags,
  ...(mediaGateway ? { rockdevMediaGateway: mediaGateway } : {}),
  ...(drawpileExternalAuth ? { drawpileExternalAuth } : {}),
  ...(config.drawpileExternalAuth ? { drawpileEditorOrigin: config.drawpileExternalAuth.origin } : {}),
  ...(config.drawpileActivityToken ? { drawpileActivityToken: config.drawpileActivityToken } : {}),
  ...(drawpileExportSource && config.drawpileExportSource ? {
    drawpileExportSource: {
      producer: drawpileExportSource,
      serviceToken: config.drawpileExportSource.producerToken,
      maximumPngBytes: config.drawpileExportSource.maximumPngBytes,
    },
  } : {}),
  ...(mapCatalog ? { mapCatalog } : {}),
  outdoorMapEnabled:config.outdoorMapEnabled,
  offlineNavigationEnabled:config.offlineNavigationEnabled,
  ...(config.navigationOrigin?{navigationOrigin:config.navigationOrigin}:{}),
  ...(config.mapCacheRoot ? {nationalMap:{cacheRoot:config.mapCacheRoot,archiveRoot:"/map-data"}} : {}),
  ...(config.discoveryWorker ? { discoveryWorker: config.discoveryWorker } : {}),
  ...(config.dgtAgentImageDigest ? { dgtAgentImageDigest: config.dgtAgentImageDigest } : {}),
});

const stopImageryWarm=sharedGeography?startImageryWarm({extents:()=>placeExtents(pool),geography:sharedGeography,
  onError:error=>server.log.warn({err:error},'Imagery warm request retained for the next daily run'),
  onRequested:summary=>server.log.info(summary,'Requested shared imagery warming'),intervalMs:IMAGERY_WARM_CHECK_MS,claim:()=>claimImageryWarm(pool)}):async()=>{};
// Leads follow the discovery tables in the background once the installation switches it on (see ops notes).
const stopLeadProjection=process.env.ROCKDEV_LEAD_PROJECTION==='enabled'?startLeadProjection(leadProjection,error=>server.log.error({err:error},'Lead projection step retained for retry')):async()=>{};
// Detection on catalogue datasets runs in the background only where the installation switches it on; plans, coverage
// and priorities are readable either way. Provider datasets stay with the national scanner.
const stopDetectionSchedule=process.env.ROCKDEV_DETECTION_SCHEDULER==='enabled'&&sharedGeography
  ?startDetectionSchedule(detectionSchedule,error=>server.log.error({err:error},'Detection schedule step retained for retry')):async()=>{};
const stopRegionalLearning=process.env.ROCKDEV_REGIONAL_LEARNING==='enabled'
  ?startRegionalLearning(regionalLearning,error=>server.log.error({err:error},'Regional learning round retained for retry')):async()=>{};
const stopClimbingCache=climbingCache?startClimbingCache(climbingCache,error=>server.log.error({err:error},'Climbing specialist cache retained for retry')):async()=>{};
const stopClimbingRenders=sharedClimbing?startClimbingRenderSync(new ClimbingRenderSync(pool),error=>server.log.error({err:error,event:'climbing-render-retained-for-retry'})):async()=>{};
const stopPublicScoutingContext=startPublicScoutingContextCache(pool,new CatalogScoutingContextService(config.rockdb.origin,config.rockdb.timeoutMs),error=>server.log.warn({err:error},'Public scouting context unavailable; scanning continues'));
const sourceTopoPhotos=mediaGateway?new RockdevPhotoService(pool,sourceImportAccess(access) as unknown as AccessService,mediaGateway,undefined,
  sharedClimbing?new ClimbingNative(pool,sharedClimbing,climbingCache,SOURCE_IMPORT_ACTOR):undefined):undefined;
const stopSourceTopoImports=sourceTopoPhotos&&config.mediaGateway?startSourceTopoImports(new SourceTopoImporter(pool,sourceTopoPhotos,
  new RockdevTopoWorkflowService(pool,sourceTopoPhotos,mediaGateway),{controlOrigin:config.mediaGateway.controlOrigin,rockdevOrigin:process.env.ROCKDEV_PUBLIC_ORIGIN??'https://rockdev.topomare.de'},
  new RockdevPhotoReplacementService(pool,sourceImportAccess(access) as unknown as AccessService,sourceTopoPhotos)),
  config.projectionToken?new SourceTopoFeed(pool,config.rockdb.origin,config.projectionToken):undefined,
  error=>server.log.error({err:error},'Source topo import retained for the next pass')):async()=>{};
const stopCatalogSourceImports=catalogSourceImports?startCatalogSourceImports(catalogSourceImports,error=>server.log.error({err:error},'Catalog source import retained for retry')):async()=>undefined;
const stopCatalogProjection=!config.sharedClimbing&&config.projectionToken?startCatalogProjection(new CatalogProjectionProducer(pool,config.rockdb.origin,config.projectionToken),error=>server.log.error({err:error},'Automatic RockDB projection retained for retry')):async()=>undefined;
const stopReviewedFactsWorker=startReviewedFactsWorker(new ReviewedFactsService(pool,reviewedFactBoundary),error=>server.log.error({err:error},'Reviewed fact delivery retained for retry'));
const stopScanningMaintenance=startScanningMaintenance(pool,error=>server.log.error({err:error},'Scanning maintenance failed; pending work retained'));
const stopScanningSourceMaintenance=startScanningSourceMaintenance(pool,error=>server.log.error({err:error},'Scanning source refresh scheduling failed; active snapshot retained'));
const stopManagedCatalogWorker=config.sharedClimbing?async()=>{}:startManagedCatalogWorker(
  new RockdevManagedCatalogService(pool,managedCatalog),
  error=>server.log.error({err:error},'Managed RockDB publication failed; pending work retained'),
);
const stopDrawingRevisionWorker = drawingRevisionProducer && config.drawingRevisionProducer
  ? startDrawingRevisionWorker(
      new DrawingRevisionWorker(pool, drawingRevisionProducer),
      error => server.log.error({ err: error }, "Drawing revision reconciliation failed; pending work retained"),
      config.drawingRevisionProducer.pollMs,
    )
  : async () => undefined;
let catalogPoll:ReturnType<typeof setInterval>|undefined,shuttingDown=false;
const shutdown = async (): Promise<void> => {
  if(shuttingDown)return;shuttingDown=true;if(catalogPoll)clearInterval(catalogPoll);
  await stopPublicScoutingContext();
  await stopImageryWarm();
  await stopClimbingCache();
  await stopLeadProjection();
  await stopDetectionSchedule();
  await stopRegionalLearning();
  await stopCatalogProjection();
  await stopCatalogSourceImports();
  await stopSourceTopoImports();
  await stopReviewedFactsWorker();
  await stopScanningMaintenance();
  await stopScanningSourceMaintenance();
  await stopManagedCatalogWorker();
  await stopClimbingRenders();
  await stopDrawingRevisionWorker();
  await server.close();
  await pool.end();
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

const activityProvider = await startActivityProvider(query => readRockdevActivity(pool, query));
server.addHook("onClose", async () => { await activityProvider?.close(); });
listenForWork();
await server.listen({ host: config.httpHost, port: config.httpPort });

// Recreate services holding a frozen catalog after a verified publication.
// A provider outage keeps the existing catalog and does not stop this app.
if(sharedGeography&&mapCatalog&&'catalogVersion' in mapCatalog){
  let checking=false;
  catalogPoll=setInterval(()=>{if(checking||shuttingDown)return;checking=true;
    void sharedGeography.json<{catalogVersion:string}>('/v1/catalog').then(async current=>{
      if(typeof current.catalogVersion==='string'&&current.catalogVersion!==mapCatalog.catalogVersion){
        await shutdown();process.exitCode=75;
      }
    }).catch(()=>{}).finally(()=>{checking=false;});
  },60000);catalogPoll.unref();
}
