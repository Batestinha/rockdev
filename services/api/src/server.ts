import {withProblemVariants} from "./rockdev/problem-variants.js";
import {SourceMapUnavailableError} from "./rockdev/source-map-bytes.js";
import {RockdevMapNodeViewportQuerySchema,RockdevPlaceInventoryQuerySchema} from '@topomare/rockdev-contracts';
import {GeographyClient,GeographyProviderError} from '@topomare/geography-client';
import {registerGeographicSearchRoute} from './rockdev/geographic-search-route.js';
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {registerClimbingEditorRoutes} from './rockdev/climbing-routes.js';
import {registerClimbingMediaReader} from './rockdev/climbing-media-reader.js';
import {ClimbingBrowse} from './rockdev/climbing-browse.js';
import {ClimbingPlaces} from './rockdev/climbing-places.js';
import {RecordIdSchema as ClimbingRecordIdSchema} from '@topomare/rockexplorer/climbing/model';
import {GroupingPreviewRequestSchema,GroupingApplySchema} from '@topomare/rockexplorer/climbing/grouping';
import {sharedAppearance,sharedNavigation,sharedNationalTiles} from './rockdev/shared-geography.js';
import {geographyProfile} from './rockdev/geography-profile.js';
import {publicGeography} from '@topomare/rockdev-contracts';
import {CatalogImportConflictError,type CatalogSourceImporter} from './rockdev/catalog-source-importer.js';
import {sourceTopoImportStatus} from './rockdev/source-topo-importer.js';
import {ownerUndrawnProblems,undrawnProblems} from './rockdev/undrawn-problems.js';
import {osmPublicPayload} from './rockdev/osm-public-payload.js';
import {registerExplorerProvider} from './rockdev/explorer-provider.js';
import {legacyPathTransport,needsPathEditorUpgrade,sharedPathTransportNeedsUpgrade,olderPathWrite,pathUpgradeResponse} from './rockdev/path-protocol.js';
import {OsmContributionService} from './rockdev/osm-contribution-service.js';
import {PathNetworkService} from './rockdev/path-network-service.js';
import {OsmPathBundleService} from './rockdev/osm-path-bundle-service.js';
import {OsmObjectEditService} from './rockdev/osm-object-edit-service.js';
import {listOsmContributions} from './rockdev/osm-contribution-list.js';
import {OsmClient} from './rockdev/osm-client.js';
import {parseSharedOsmLease,parseSharedOsmStatus,osmAuthorization,type PlatformOsm} from './platform-osm.js';
import {OsmFeatureSchema,OsmEditRequestSchema,OsmSubjectSchema} from '@topomare/rockdev-contracts';
import {ScannerDetectorService} from './rockdev/scanner-detector-service.js';
import {CatalogScoutingContextService} from './rockdev/catalog-scouting-context.js';
import {ReviewedFactsService,ReviewedFactsError} from './rockdev/reviewed-facts-service.js';
import {PlacePublicationService,PublicationError} from './rockdev/publication-service.js';
import type {ReviewedFactBoundary} from './rockdev/reviewed-fact-boundary.js';
import {RockdevTrailService} from './rockdev/trail-service.js';
import {RockdevOfflineTrailSync} from './rockdev/offline-trail-sync.js';
import {RockdevTrailError,OfflineTrailSelectionSchema} from '@topomare/rockdev-contracts';
import {checkpointAcquisition,withAcquisitionMutation} from './rockdev/scanning-work-lifecycle.js';
import {NavigationService,NavigationError} from './rockdev/navigation-service.js';
import {mapCatalogV4,mapCatalogV5,RockdevMapCatalogV6Schema,type RockdevNationalMapCatalog} from '@topomare/rockdev-contracts';
import {MapPreferencesService,MapPreferencesConflict} from './rockdev/map-preferences-service.js';
import { registerMapLayerRoutes } from "./rockdev/map-layer-routes.js";
import {localizeContainerNames} from './rockdev/container-names.js';
import { RockdevOfflineSyncV9Error, RockdevOfflineSyncV9Service } from "./rockdev/offline-sync-v9-service.js";
import {RockdevOfflineSyncV10Error,RockdevOfflineSyncV10Service} from './rockdev/offline-sync-v10-service.js';
import {RockdevOfflineSyncV11Error,RockdevOfflineSyncV11Service} from './rockdev/offline-sync-v11-service.js';
import {RockdevOfflineApproachSyncV10} from './rockdev/offline-approach-sync-v10.js';
import {RockdevOfflineApproachSyncV11} from './rockdev/offline-approach-sync-v11.js';
import {RockdevOfflinePhotoSyncV9} from "./rockdev/offline-photo-sync-v9.js";
import {RockdevOfflineReplacementSyncV9} from "./rockdev/offline-replacement-sync-v9.js";
import {RockdevOfflineMarkupSyncV9} from "./rockdev/offline-markup-sync-v9.js";
import { LnegOgcUnavailableError } from "./rockdev/lneg-ogc-coverage.js";
import { nationalCoverageStatus } from "./rockdev/national-coverage-status.js";
import {Map3DRuntimeService} from './rockdev/map-3d-runtime-service.js';
import {Map3DBudgetService,Map3DBudgetError} from './rockdev/map-3d-budget-service.js';
import {Google3DRuntimeService,GoogleRuntimeError} from './rockdev/google-3d-runtime-service.js';
import {Cesium3DRuntimeService,CesiumRuntimeError} from './rockdev/cesium-3d-runtime-service.js';
import type {PlatformProviderAccounts} from './platform-provider-accounts.js';
import { NationalRawAssetsService } from "./rockdev/national-raw-assets-service.js";
import { NationalAcquisitionService } from "./rockdev/national-acquisition-service.js";
import { DiscoveryService } from "./rockdev/discovery-service.js";
import { DiscoveryError } from "./rockdev/discovery-support.js";
import { DiscoveryEvidenceError } from "./rockdev/discovery-evidence-service.js";
import { GeographicSearchError } from "./rockdev/geographic-search-service.js";
import { registerDiscoveryRoutes } from "./rockdev/discovery-routes.js";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  canonicalJson,
  CharacteristicPatchSchema,
  RockdevAccessRetireRequestSchema,
  RockdevAccessPlaceQuerySchema,
  RockdevParkingCreateRequestSchema,
  RockdevParkingUpdateRequestSchema,
  RockdevSectorAccessPointCreateRequestSchema,
  RockdevSectorAccessPointUpdateRequestSchema,
  RockdevApproachRouteCreateRequestSchema,
  RockdevApproachRouteUpdateRequestSchema,
  RockdevBootstrapV4Schema,
  RockdevBootstrapV5Schema,
  RockdevPlaceMediaQueryV3Schema,
  RockdevPlaceMediaQueryV4Schema,
  RockdevProblemCreateRequestV3Schema,
  RockdevBrowseQuerySchema,
  RockdevBrowseQueryV2Schema,
  RockdevPlaceViewportQueryV7Schema,
  shouldIncludeBusted,
  MapNodeViewportV1Schema,
  ROCKDEV_MAP_NODES_V1_CONTRACT,
  MAP_PLACE_EXPANSION_ZOOMS,
  buildMapNodesV1,
  contractMapNodeV1,
  RockdevPlaceFeedResponseSchema,
  RockdevBrowseTreeChildrenQuerySchema,
  RockdevPlaceMediaResponseV2Schema,
  RockdevCatalogEvidenceRequestV1Schema,
  RockdevDrawingExportRequestSchema,
  RockdevLineCreateRequestSchema,
  RockdevLineUpdateRequestSchema,
  RockdevOfflineSyncBatchV3Schema,
  RockdevBoulderCreateV3RequestSchema,
  RockdevContainerGeometryPreviewRequestSchema,
  RockdevGeometryPreviewConfirmationRequestSchema,
  RockdevPlaceDeleteRequestSchema,
  RockdevPlaceGeometryUpdateRequestSchema,
  RockdevPlaceMerginCommandListQuerySchema,
  RockdevPlaceRenameRequestSchema,
  RockdevRegionCreateV2RequestSchema,
  RockdevPlaceTransitionV2RequestSchema,
  RockdevBoulderPositionRequestSchema,
  RockdevPlaceTreeQuerySchema,
  RockdevPlaceViewportQuerySchema,
  RockdevParentCandidateQuerySchema,
  RockdevPointPlaceProposalRequestSchema,
  RockdevSearchAreaRadiusCommitSchema,
  RockdevSearchAreaRadiusRequestSchema,
  RockdevFieldProjectionRetryRequestSchema,
  RockdevPlacePromotionV2RequestSchema,
  RockdevPlacePromotionV5RequestSchema,
  RockdevPlacePromotionV6RequestSchema,
  RockdevPlacePromotionSubmitRequestSchema,
  RockdevDgtCredentialValidationRequestSchema,
  RockdevDgtCollectionPolicyCreateRequestSchema,
  RockdevDgtMainlandBoundaryCreateRequestSchema,
  RockdevDgtPreviewCreateRequestSchema,
  RockdevDgtPreviewConfirmationRequestSchema,
  RockdevDgtJobMutationRequestSchema,
  RockdevDgtAgentSnapshotSubmissionSchema,
  RockdevDgtCredentialValidationResponseSchema,
  RockdevDgtPreviewSchema,
  RockdevDgtAgentJobEventSchema,
  RockdevDgtClaimHeartbeatRequestSchema,
  RockdevDgtCredentialBindingEvidenceSchema,
  RockdevDgtItemValidationEvidenceSchema,
  RockdevDgtPublicationIntentSchema,
  RockdevDgtRetentionEventSchema,
  RockdevDgtWorkerQuerySchema,
  RockdevDgtAcquisitionReceiptSchema,
  RockdevPhotoDeleteRequestSchema,
  RockdevPhotoUploadCompletionRequestSchema,
  RockdevPhotoUploadIntentRequestSchema,
  NationalMapPackRequestSchema,
  RockdevTopoStartRequestSchema,
  RockdevArchiveRequestSchema,
  RockdevEditorDoneRequestSchema,
  RockdevEditorLaunchRequestSchema,
  RockdevProblemCreateRequestV2Schema,
  RockdevProblemUpdateRequestV2Schema,
  RockdevOfflineSyncBatchV8Schema,RockdevOfflineSyncResponseV8Schema,
  ROCKDEV_OFFLINE_SYNC_V8_CONTRACT,
  CatalogManagedLinkCreateRequestSchema,
  RockdevActorLabelsRequestSchema,
  RockdevActorLabelsResponseSchema,
  UuidSchema,
  type RockdevPermissionKey,
  type RockdevMapCatalogV4,
  type PlatformRockdevSourceApprovalBindingV1,
} from "@topomare/rockdev-contracts";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { AccessService } from "./access-service.js";
import type {HttpPlatformActorLabels} from './platform-actor-labels.js';
import {RockdevActorLabelsService} from './rockdev/actor-labels-service.js';
import { RockdevCharacteristicError, RockdevCharacteristicService } from "./rockdev/characteristic-service.js";
import { CollaborationError, CollaborationService } from "./rockdev/collaboration-service.js";
import { RockdevBrowseService } from "./rockdev/browse-service.js";
import { RockdevBrowseV2Service } from "./rockdev/browse-v2-service.js";
import { RockdevAccessRouteError, RockdevAccessRouteService } from "./rockdev/access-route-service.js";
import {ApproachNetworkService} from './rockdev/approach-network-service.js';
import {RockdevSharedApproachService,RockdevSharedApproachError} from './rockdev/shared-approach-service.js';
import {RockdevSharedApproachServiceV3} from './rockdev/shared-approach-service-v3.js';
import {ApproachNetworkBindingSchema,ApproachCoordinateSchema,ApproachSnapRadiusSchema,
  ApproachSnapError,ApproachCreateRequestSchema,ApproachIdentityPatchSchema,ApproachSegmentPatchSchema,
  ApproachPathPatchSchema,ApproachMembershipPatchSchema,ApproachRetireSchema,SectorApproachPreferencesSchema,
  RockdevParkingCreateRequestV2Schema,RockdevParkingUpdateRequestV2Schema,RockdevEntryCreateRequestV2Schema,
  RockdevEntryUpdateRequestV2Schema,RockdevAccessRetireRequestV2Schema,
  ApproachCreateRequestV3Schema,ApproachIdentityPatchV3Schema,ApproachSegmentPatchV3Schema,
  ApproachPathPatchV3Schema,ApproachMembershipPatchV3Schema,ApproachRetireV3Schema,
  SectorApproachPreferencesV3Schema,RockdevParkingCreateRequestV3Schema,RockdevParkingUpdateRequestV3Schema,
  RockdevParkingRetireRequestV3Schema} from '@topomare/rockdev-contracts';
import type { DatabasePool } from "./database.js";
import {registerGeographyCatalogueRoutes} from './rockdev/geography-catalogue-routes.js';
import {registerLeadRoutes} from './rockdev/lead-routes.js';
import {registerDetectionRoutes} from './rockdev/detection-routes.js';
import {DetectionSchedule} from './rockdev/detection-schedule.js';
import {RegionalLearning} from './rockdev/regional-learning.js';
import {BUILT_IN_RUNNERS} from './rockdev/detectors/runners.js';
import {registerSearchAreaRoutes,SearchAreas} from './rockdev/search-areas.js';
import {LeadService} from './rockdev/lead-service.js';
import {LeadProjection} from './rockdev/lead-projection.js';
import {
  DrawpileExternalAuthError,
  type DrawpileExternalAuthService,
} from "./drawpile-auth-service.js";
import {
  PlatformRockdevAuthorizationError,
  type PlatformCredential,
  type RockdevActor,
} from "./platform-rockdev-authorization-provider.js";
import {
  RockdevDrawingExportError,
  RockdevDrawingExportService,
} from "./rockdev/drawing-export-service.js";
import {
  RockdevCatalogEvidenceError,
  RockdevCatalogEvidenceService,
} from "./rockdev/catalog-evidence-service.js";
import { registerDrawpileExportSourceRoutes } from "./rockdev/drawpile-export-source-routes.js";
import type { DrawpileExportSourceProducer } from "./rockdev/drawpile-export-source-producer.js";
import type {
  RockdbRequestCredential,
  RockdevCatalogProposalSubmitter,
} from "./rockdev/catalog-proposal-boundary.js";
import {
  RockdevOfflineFieldError,
  RockdevOfflineFieldService,
} from "./rockdev/offline-field-service.js";
import { NationalMapPackService } from "./rockdev/national-map-pack-service.js";
import { RockdevMapPackError } from "./rockdev/map-pack-errors.js";
import {
  RockdevPhotoPolicyError,
  RockdevPhotoService,
  type RockdevMediaGateway,
} from "./rockdev/photo-service.js";
import { RockdevMediaGatewayError } from "./rockdev/media-gateway.js";
import { RockdevTopoWorkflowService } from "./rockdev/topo-workflow-service.js";
import {withClimbingActor} from './rockdev/climbing-actor.js';
import {ClimbingNative} from './rockdev/climbing-native.js';
import {ClimbingOffline} from './rockdev/climbing-offline.js';
import {ClimbingAccess} from './rockdev/climbing-access.js';
import type {ClimbingCache} from './rockdev/climbing-cache.js';
import {BoulderPhotoOrderService} from './rockdev/photo-order-service.js';
import { RockdevPhotoReplacementService } from "./rockdev/photo-replacement-service.js";
import { ManagedCatalogConflictError, ManagedCatalogDisconnectedError,
  ManagedCatalogUnavailableError, type ManagedCatalogBoundary } from "./rockdev/managed-catalog-boundary.js";
import { RockdevManagedCatalogService } from "./rockdev/managed-catalog-service.js";
import {
  RockdevPromotionError,
  RockdevPromotionService,
} from "./rockdev/promotion-service.js";
import {RockdevCatalogBindingService} from './rockdev/catalog-binding-service.js';
import {RockdevCatalogBindingsRequestSchema} from '@topomare/rockdev-contracts';
import { RockdevPlaceError, RockdevPlaceService } from "./rockdev/place-service.js";
import {RockdevGroupingPolicyService,RockdevGroupingPolicyError} from './rockdev/grouping-policy-service.js';
import {RockdevMapAppearanceService,RockdevMapAppearanceError} from './rockdev/map-appearance-service.js';
import { RockdevPlaceCommandError, RockdevPlaceCommandService } from "./rockdev/place-command-service.js";
import {
  RockdevFieldProjectionError,
  RockdevFieldProjectionService,
} from "./rockdev/field-projection-service.js";
import {
  RockdevDgtAcquisitionError,
  RockdevDgtAcquisitionService,
} from "./rockdev/dgt-acquisition-service.js";
import { NationalTileCache, NationalTileError, NationalTileService,imageryDiagnosticsHeader } from "./rockdev/national-tile-service.js";
import {MapLayerService} from './rockdev/map-layer-service.js';

const IdParamsSchema = (key: string) => z.object({ [key]: UuidSchema }).strict();
const BoulderParamsSchema = IdParamsSchema("boulderId");
const PhotoParamsSchema = IdParamsSchema("photoId");
const UploadParamsSchema = IdParamsSchema("uploadId");
const DrawingParamsSchema = IdParamsSchema("drawingDocumentId");
const ProblemParamsSchema = IdParamsSchema("problemId");
const SnapshotParamsSchema = IdParamsSchema("snapshotId");
const ProposalParamsSchema = IdParamsSchema("proposalId");
const ExportJobParamsSchema = IdParamsSchema("exportJobId");
const OfflineObjectParamsSchema = z.object({ batchId: UuidSchema, objectId: UuidSchema }).strict();
const PlaceParamsSchema = IdParamsSchema("placeId");
const PlaceDetailQuerySchema = z.object({ detailContract: z.literal("6").optional() }).strict();
const PlaceCommandParamsSchema = z.object({ placeId: UuidSchema, commandId: UuidSchema }).strict();
const ParentPlaceParamsSchema = IdParamsSchema("parentPlaceId");
const PreviewParamsSchema = IdParamsSchema("previewId");
const DgtValidationParamsSchema = IdParamsSchema("validationId");
const DgtJobParamsSchema = IdParamsSchema("jobId");
const OfflineWorkspaceQuerySchema = z.object({
  projectId: z.string().trim().min(1).max(255).optional(),
}).strict();
const CoverageViewportQuerySchema = z.object({
  west: z.coerce.number().min(-180).max(180),
  south: z.coerce.number().min(-90).max(90),
  east: z.coerce.number().min(-180).max(180),
  north: z.coerce.number().min(-90).max(90),
}).strict().superRefine((query, context) => {
  if (query.west >= query.east || query.south >= query.north) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "coverage viewport is inverted" });
  }
  if (query.east - query.west > 5 || query.north - query.south > 5) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "coverage viewport exceeds its bound" });
  }
});

// The unified RockDB origin reaches this API only under /vN/rockdev/. Its Drawpile sign-in handoff therefore asks for
// the editor identity and authorization under that prefix; both names resolve to the one existing operation each,
// so permissions, the browser-session requirement and the Platform's origin check stay exactly as they are.
const UNIFIED_DRAWPILE_ROUTES: Readonly<Record<string, string>> = {
  "/v1/rockdev/drawpile/identity": "/v1/drawpile/identity",
  "/v1/rockdev/drawpile/auth": "/v1/drawpile/auth",
};
export function unifiedDrawpileRoute(url: string): string {
  const query = url.indexOf("?");
  const target = UNIFIED_DRAWPILE_ROUTES[query < 0 ? url : url.slice(0, query)];
  return target === undefined ? url : target + (query < 0 ? "" : url.slice(query));
}

function credentialFromRequest(request: FastifyRequest): PlatformCredential | undefined {
  const machineDelegation = request.headers["x-topomare-machine-delegation"];
  const authorization = request.headers.authorization;
  const cookie = request.headers.cookie;
  if (machineDelegation !== undefined) {
    if (typeof machineDelegation !== "string" || authorization || cookie) return undefined;
    return { kind: "MACHINE_DELEGATION", authorization: machineDelegation };
  }
  if (authorization) return { kind: "BEARER", authorization };
  const host = request.headers.host;
  if (!cookie || !host) return undefined;
  const origin = request.headers.origin;
  const csrf = request.headers["x-topomare-csrf"];
  return {
    kind: "BROWSER_SESSION",
    cookie,
    host,
    ...(typeof origin === "string" ? { origin } : {}),
    ...(typeof csrf === "string" ? { csrf } : {}),
  };
}

function rockdbCredential(credential: PlatformCredential): RockdbRequestCredential {
  if (credential.kind === "MACHINE_DELEGATION") {
    throw new Error("machine delegation cannot cross the RockDB boundary");
  }
  return credential.kind === "BEARER"
    ? { authorization: credential.authorization }
    : {
        cookie: credential.cookie,
        host: credential.host,
        ...(credential.origin ? { origin: credential.origin } : {}),
        ...(credential.csrf ? { csrf: credential.csrf } : {}),
      };
}

function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const actual = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createServer(input: {
  observeRoute?: (route: { method: string | string[]; url: string }) => void;
  logger?: boolean;
  pool: DatabasePool;
  access: AccessService;
  actorLabels?: HttpPlatformActorLabels;
  providerAccounts?: PlatformProviderAccounts;
  platformOsm?:PlatformOsm;
  osm?:{origin:string;publishingEnabled:boolean};
  catalogProposals: RockdevCatalogProposalSubmitter;
  managedCatalog?: ManagedCatalogBoundary;
  catalogEvidenceToken: string;
  reviewedFactBoundary?:ReviewedFactBoundary;
  catalogScoutingContext?:CatalogScoutingContextService;
  catalogSourceImports?:CatalogSourceImporter;
  catalogEvidenceTtlMs?: number;
  rockdevMediaGateway?: RockdevMediaGateway;
  drawpileExternalAuth?: DrawpileExternalAuthService;
  drawpileEditorOrigin?: string;
  drawpileActivityToken?: string;
  drawpileExportSource?: {
    producer: DrawpileExportSourceProducer;
    serviceToken: string;
    maximumPngBytes: number;
  };
  mapCatalog?: RockdevNationalMapCatalog;
  sharedGeography?:GeographyClient;
  /** Called after a regional configuration is installed, so the scanner grid can follow it. */
  regionalGridChanged?:()=>Promise<unknown>;
  leadProjection?:LeadProjection;
  detectionSchedule?:DetectionSchedule;
  regionalLearning?:RegionalLearning;
  sharedClimbing?:ClimbingClient;
  climbingCache?:ClimbingCache|undefined;
  /** A place's original guide map image from RockDB (SOURCE_MAP media, provider CATALOG). */
  sourceMapBytes?:(assetId:string,sha256:string)=>Promise<Buffer|undefined>;
  navigationOrigin?:string;
  outdoorMapEnabled?:boolean;
  offlineNavigationEnabled?:boolean;
  nationalMap?: { cacheRoot: string; archiveRoot: string };
  discoveryWorker?: { token: string; imageDigest: string };
  dgtAgentImageDigest?: string;
  featureFlags?: {
    spatialEpoch: boolean;
    dgtAcquisition: boolean;
    discovery: boolean;
    merginPlaceCommands?: boolean;
    offlineSyncV9?: boolean;
    offlineSyncV10?:boolean;
    cesium3D?:boolean;
  };
}) {
  const server = Fastify({ logger: input.logger ?? true, trustProxy: false, bodyLimit: 2_097_152,routerOptions:{maxParamLength:8192},
    rewriteUrl: (request) => unifiedDrawpileRoute(request.url ?? "/") });
  server.addHook('preValidation',async(request,reply)=>{
    const path=request.url.split('?')[0]!;
    if(olderPathWrite(request.method,path)||legacyPathTransport(path)&&needsPathEditorUpgrade(request.body)||sharedPathTransportNeedsUpgrade(path,request.body))return reply.code(426).send(pathUpgradeResponse);
  });
  server.addHook('preSerialization',async(request,reply,payload)=>{
    if(input.sharedClimbing)return payload;
    const path=request.url.split('?')[0]!;
    if(reply.statusCode<400&&(legacyPathTransport(path)&&needsPathEditorUpgrade(payload)||sharedPathTransportNeedsUpgrade(path,payload))){
      reply.code(426);return pathUpgradeResponse;
    }
    return payload;
  });
  if (input.observeRoute) server.addHook("onRoute", input.observeRoute);
  server.addHook('preSerialization',async(request,reply,payload)=>{
    if(input.sharedClimbing)return payload;
    const language=request.headers['x-rockdev-name-language'];
    if(request.method!=='GET'||reply.statusCode>=400||(language!=='en'&&language!=='pt')||
      !/^\/v\d+\/rockdev\/(?:places(?:\/(?:viewport|children|search|parent-candidates|inventory|[a-f0-9-]{36}))?|map-nodes\/viewport|browse(?:\/(?:paths|tree-children))?|search)(?:\?|$)/u.test(request.url))return payload;
    const vary=reply.getHeader('vary');reply.header('vary',vary?`${String(vary)}, x-rockdev-name-language`:'x-rockdev-name-language');
    return localizeContainerNames(input.pool,payload,language);
  });
  server.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 512 },
    (_request, body, done) => done(null, body),
  );
  server.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: 33_554_432 },
    (_request, body, done) => done(null, body),
  );
  const placeCommands = new RockdevPlaceCommandService(input.pool, input.access, {
    enabled: input.featureFlags?.merginPlaceCommands === true,
  });
  const places = new RockdevPlaceService(input.pool, input.access, placeCommands);
  const groupingPolicy=new RockdevGroupingPolicyService(input.pool);
  const mapAppearance=input.sharedGeography?sharedAppearance(input.sharedGeography):new RockdevMapAppearanceService(input.pool);
  const mapPreferences=new MapPreferencesService(input.pool);
  const characteristics = new RockdevCharacteristicService(input.pool,input.access);
  const collaboration = new CollaborationService(input.pool,input.sharedClimbing);
  const retiredFieldMutation = async (_request: unknown, reply: FastifyReply) =>
    reply.code(410).send({error:"protocol_retired",minimumWorkspaceVersion:11,minimumSyncVersion:8});
  const retiredWorkspaceRead = async (_request: unknown, reply: FastifyReply) =>
    reply.code(426).send({error:"upgrade_required",minimumWorkspaceVersion:11,
      minimumSyncVersion:8,assignmentDraftsCleared:true});
  const browse = new RockdevBrowseService(input.pool);
  const browseV2 = new RockdevBrowseV2Service(input.pool);
  const climbingPlaces=input.sharedClimbing?new ClimbingPlaces(input.sharedClimbing):undefined;
  const climbingCredential=(request:FastifyRequest)=>{
    const credential=credentialFromRequest(request);
    if(!credential)throw new ClimbingTransportError(401,'authorization_required');
    if(credential.kind==='MACHINE_DELEGATION')throw new ClimbingTransportError(403,'human_credential_required');
    return Buffer.from(JSON.stringify(credential)).toString('base64url');
  };
  const climbingBrowse=input.sharedClimbing?new ClimbingBrowse(input.sharedClimbing,browseV2):undefined;
  const climbingInventory=(request:FastifyRequest)=>{
    const query=RockdevPlaceInventoryQuerySchema.extend({cursor:z.string().max(512).optional(),
      kind:z.string().optional(),lifecycle:z.string().optional()}).parse(request.query);
    return climbingBrowse!.page(climbingCredential(request),{mode:'FLAT',records:query.lifecycle==='UNREVIEWED'?'CANDIDATES':query.includeCandidates?'ALL':'PLACES',
      q:query.q,limit:Math.min(100,query.limit),archive:query.includeArchived?'ALL':'ACTIVE',includeBusted:true,
      ...(query.cursor?{cursor:query.cursor}:{}),...(query.kind?{kind:query.kind==='SCOUTING_AREA'?'CLIFF_TO_APRON':query.kind==='CLIMBING_FEATURE'?'BOULDER':query.kind}:{}),
      ...(query.lifecycle?{stage:query.lifecycle}:{}),characteristicFilters:query.characteristicFilters},true);
  };
  const accessRoutes = new RockdevAccessRouteService(input.pool);
  const approachNetwork=new ApproachNetworkService(input.pool,input.nationalMap?.archiveRoot??'/map-data',input.sharedGeography,input.sharedClimbing);
  const sharedApproaches=new RockdevSharedApproachService(input.pool,approachNetwork);
  const climbingOffline=input.sharedClimbing?new ClimbingOffline(input.pool,input.sharedClimbing):undefined;
  const sharedApproachesV3=new RockdevSharedApproachServiceV3(input.pool,approachNetwork,input.sharedClimbing?
    new ClimbingAccess(input.pool,input.sharedClimbing,approachNetwork,()=>climbingOffline?.current()):undefined);
  const osmContributions=new OsmContributionService(input.pool,new OsmClient(input.osm?.origin??'https://master.apis.dev.openstreetmap.org'),input.osm?.publishingEnabled===true);
  const pathNetwork=new PathNetworkService(input.pool,osmContributions.client),osmPathBundles=new OsmPathBundleService(input.pool,osmContributions.client,osmContributions.publishingEnabled);
  const osmEdits=new OsmObjectEditService(input.pool,osmContributions.client,osmContributions.publishingEnabled);
  const authoredTrails=new RockdevTrailService(input.pool,approachNetwork);
  const offlineTrailSync=new RockdevOfflineTrailSync(input.pool,input.access,authoredTrails);
  const actorLabels=input.actorLabels?new RockdevActorLabelsService(input.pool,input.actorLabels):undefined;
  const fieldProjections = new RockdevFieldProjectionService(input.pool, input.access);
  const dgtAcquisition = new RockdevDgtAcquisitionService(input.pool, input.dgtAgentImageDigest);
  const discovery = new DiscoveryService(input.pool,input.discoveryWorker?{imageDigest:input.discoveryWorker.imageDigest}:{});
  const nationalAcquisition = new NationalAcquisitionService(input.pool);
  const nationalRawAssets = new NationalRawAssetsService(input.pool,input.dgtAgentImageDigest);
  const nationalCatalog=input.mapCatalog?mapCatalogV4(input.mapCatalog):undefined;
  const navigation=input.sharedGeography?sharedNavigation(input.sharedGeography):input.navigationOrigin?new NavigationService(input.navigationOrigin,fetch,input.mapCatalog?.territory):undefined;
  const publicMapCatalog=nationalCatalog?RockdevMapCatalogV6Schema.parse({...nationalCatalog,
    schemaVersion:6,contract:'topomare.rockdev.map-catalog.v6',trailRoutingGraph:undefined,
    navigationEnabled:Boolean(navigation)||(Boolean(input.offlineNavigationEnabled)&&(input.mapCatalog?.schemaVersion===5||input.mapCatalog?.schemaVersion===6)&&input.mapCatalog.navigationDatasets.length>0),
    sources:input.outdoorMapEnabled?input.mapCatalog!.sources:nationalCatalog.sources,
    navigationDatasets:input.offlineNavigationEnabled&&(input.mapCatalog?.schemaVersion===5||input.mapCatalog?.schemaVersion===6)?input.mapCatalog.navigationDatasets:[],
  }):undefined;
  const mapLayers=new MapLayerService(input.pool);
  const nationalTiles=input.sharedGeography?sharedNationalTiles(input.sharedGeography):nationalCatalog&&input.nationalMap?new NationalTileService(nationalCatalog,
    new NationalTileCache(input.pool,input.nationalMap.cacheRoot),{archiveRoot:input.nationalMap.archiveRoot,
      publishedImagery:{candidates:(revision,z,x,y)=>mapLayers.imageryCandidates(revision,z,x,y)},
      health:async(source,failure)=>{await input.pool.query(`INSERT INTO rockdev.national_provider_health
        (source_id,source_version,last_success_at,last_failure_at,failure_code,retry_after,consecutive_failures)
        VALUES($1,$2,CASE WHEN $3::text IS NULL THEN clock_timestamp() END,CASE WHEN $3::text IS NOT NULL THEN clock_timestamp() END,
          $3,CASE WHEN $3::text IS NOT NULL THEN clock_timestamp()+interval '1 minute' END,CASE WHEN $3::text IS NULL THEN 0 ELSE 1 END)
        ON CONFLICT(source_id) DO UPDATE SET source_version=$2,failure_code=$3,retry_after=EXCLUDED.retry_after,
          last_success_at=coalesce(EXCLUDED.last_success_at,rockdev.national_provider_health.last_success_at),
          last_failure_at=coalesce(EXCLUDED.last_failure_at,rockdev.national_provider_health.last_failure_at),
          consecutive_failures=CASE WHEN $3::text IS NULL THEN 0 ELSE rockdev.national_provider_health.consecutive_failures+1 END`,
        [source.sourceId,source.sourceVersion,failure]);}}):undefined;
  const nativeClimbing=input.sharedClimbing?new ClimbingNative(input.pool,input.sharedClimbing,input.climbingCache):undefined;
  const photos = new RockdevPhotoService(input.pool, input.access, input.rockdevMediaGateway,undefined,nativeClimbing);
  const photoReplacements = new RockdevPhotoReplacementService(input.pool, input.access, photos,
    input.managedCatalog);
  const topoWorkflows = new RockdevTopoWorkflowService(
    input.pool,
    photos,
    input.rockdevMediaGateway,
    input.drawpileEditorOrigin,
  );
  const offlineSyncV9 = new RockdevOfflineSyncV9Service(input.pool,input.access,places,collaboration,topoWorkflows,
    new RockdevOfflinePhotoSyncV9(photos,input.rockdevMediaGateway),new RockdevOfflineMarkupSyncV9(topoWorkflows),
    new RockdevOfflineReplacementSyncV9(photoReplacements,new RockdevOfflinePhotoSyncV9(photos,input.rockdevMediaGateway)),climbingPlaces);
  const offlineSyncV10=new RockdevOfflineSyncV10Service(input.pool,offlineSyncV9,new RockdevOfflineApproachSyncV10(input.access,sharedApproaches));
  const offlineSyncV11=new RockdevOfflineSyncV11Service(input.pool,offlineSyncV9,new RockdevOfflineApproachSyncV11(input.access,sharedApproachesV3));
  if (input.drawpileActivityToken) {
    server.put("/internal/v1/drawpile/editor-activity", { bodyLimit: 262_144 }, async (request, reply) => {
      if (!tokenMatches(request.headers.authorization, input.drawpileActivityToken!)) {
        reply.header("www-authenticate", "Bearer");
        return reply.code(401).send({ error: "unauthorized" });
      }
      if (request.headers["content-type"] !== "application/json") {
        return reply.code(415).send({ error: "unsupported_media_type" });
      }
      return topoWorkflows.reconcileEditorActivity(request.body);
    });
  }
  const managedCatalog = input.managedCatalog
    ? new RockdevManagedCatalogService(input.pool, input.managedCatalog)
    : undefined;
  const scannerDetectors=new ScannerDetectorService(input.pool);
  const reviewedFacts=new ReviewedFactsService(input.pool,input.reviewedFactBoundary);
  const publication=new PlacePublicationService(input.pool);
  const promotions = new RockdevPromotionService(input.pool, input.access, input.catalogProposals);
  const catalogBindings=new RockdevCatalogBindingService(input.pool,input.access,input.catalogProposals);
  const drawingExports = new RockdevDrawingExportService(input.pool);
  const evidence = new RockdevCatalogEvidenceService(
    input.pool,
    input.catalogEvidenceTtlMs ?? 60_000,
  );
  const offline = new RockdevOfflineFieldService(
    input.pool,
    input.access,
    nationalCatalog,
    climbingOffline,
  );
  const nationalMapPacks = new NationalMapPackService(input.pool, publicMapCatalog,approachNetwork,input.sharedGeography);

  server.get("/v6/rockdev/browse/paths",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async()=>{
      try{return await browse.flat(RockdevBrowseQuerySchema.parse(request.query));}
      catch(error){return domainError(error,reply);}
    }));
  server.get("/v6/rockdev/browse/tree-children",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async()=>{
      try{return await browse.tree(RockdevBrowseTreeChildrenQuerySchema.parse(request.query));}
      catch(error){return domainError(error,reply);}
    }));
  server.get("/v7/rockdev/browse",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async(_actor,credential)=>{
      try{if(climbingBrowse){
        if(credential.kind==='MACHINE_DELEGATION')return reply.code(403).send({error:'human_credential_required'});
        return await climbingBrowse.page(Buffer.from(JSON.stringify(credential)).toString('base64url'),request.query);
      }return await browseV2.page(RockdevBrowseQueryV2Schema.parse(request.query));}
      catch(error){return domainError(error,reply);}
    }));
  server.get("/v7/rockdev/search",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async(_actor,credential)=>{
      try{if(climbingBrowse){
        if(credential.kind==='MACHINE_DELEGATION')return reply.code(403).send({error:'human_credential_required'});
        return await climbingBrowse.page(Buffer.from(JSON.stringify(credential)).toString('base64url'),request.query);
      }return await browseV2.page(RockdevBrowseQueryV2Schema.parse(request.query));}
      catch(error){return domainError(error,reply);}
    }));

  server.addHook("onSend", async (_request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    return payload;
  });
  server.addHook("onRequest",async(request,reply)=>{
    const path=request.url.split("?",1)[0]??"";
    const legacyFieldWrite=request.method==="PATCH"&&(
      /^\/v4\/rockdev\/places\/[^/]+\/name$/u.test(path)||
      /^\/v5\/rockdev\/places\/[^/]+\/characteristics$/u.test(path)||
      /^\/v6\/rockdev\/topo-problems\/[^/]+$/u.test(path)||
      /^\/v2\/rockdev\/topo-lines\/[^/]+\/characteristics$/u.test(path));
    const legacyMetadataWrite=request.method==="POST"&&
      /^\/v1\/rockdev\/topo-lines\/[^/]+\/metadata$/u.test(path);
    const legacyProjectionRetry=request.method==="POST"&&
      /^\/v4\/rockdev\/places\/[^/]+\/field-projections\/retries$/u.test(path);
    const legacyOfflineWrite=["POST","PUT"].includes(request.method)&&
      /^\/v[567]\/rockdev\/offline\/batches(?:\/|$)/u.test(path);
    const legacyOfflineEntry=request.method==="GET"&&
      /^\/v[567]\/rockdev\/offline\/(?:workspace|field-project)$/u.test(path);
    if(legacyFieldWrite||legacyMetadataWrite||legacyProjectionRetry||legacyOfflineWrite||
      legacyOfflineEntry)
      return reply.code(410).send({error:"protocol_retired",minimumWorkspaceVersion:11,minimumSyncVersion:8});
  });
  server.setErrorHandler((error, _request, reply) => {
    if(error instanceof GeographyProviderError)return reply.code(error.statusCode).send({error:error.code});
    if(error&&typeof error==='object'&&'constraint' in error&&error.constraint==='rockdev_working_geography')return reply.code(422).send({error:'outside_working_coverage',message:'This location is outside the configured working area.'});
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: "invalid_request", issues: error.issues });
    }
    if (error && typeof error === "object" && "statusCode" in error &&
      typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: "invalid_request" });
    }
    server.log.error(error);
    return reply.code(500).send({ error: "internal_error" });
  });
  if (input.drawpileExportSource) {
    registerDrawpileExportSourceRoutes({
      server,
      producer: input.drawpileExportSource.producer,
      serviceToken: input.drawpileExportSource.serviceToken,
      maximumPngBytes: input.drawpileExportSource.maximumPngBytes,
    });
  }

  const authorized = async <T>(
    request: FastifyRequest,
    reply: FastifyReply,
    permissionKey: RockdevPermissionKey,
    operation: (actor: RockdevActor, credential: PlatformCredential) => Promise<T>,
    sourceApproval?: PlatformRockdevSourceApprovalBindingV1,
  ): Promise<T | FastifyReply> => {
    reply.header("cache-control", "no-store");
    const credential = credentialFromRequest(request);
    if (!credential) return reply.code(401).send({ error: "authentication_required" });
    if (
      !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
      credential.kind === "BROWSER_SESSION" &&
      (!credential.origin || !credential.csrf)
    ) {
      return reply.code(403).send({ error: "csrf_evidence_required" });
    }
    try {
      return await input.access.runAuthorized(
        {
          credential,
          method: request.method as "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE",
          path: request.url,
          permissionKey,
          ...(sourceApproval ? { sourceApproval } : {}),
        },
        (actor) => {
          const path=request.url.split('?')[0]!;
          const guarded=['dgt-job-events','dgt-item-validations','dgt-credential-bindings','dgt-publication-intents','dgt-receipts']
            .some(name=>path==='/internal/v1/rockdev/'+name)||
            path.startsWith('/internal/v1/rockdev/dgt-raw-assets/')&&
              ['topomare.rockdev.raw-storage.v1','topomare.rockdev.raw-file-ready.v1'].includes((request.body as {contract?:string})?.contract??'');
          return withClimbingActor(actor.topomareUserId,credential,()=>guarded?withAcquisitionMutation(input.pool,request.headers,(request.body as {jobId?:string})?.jobId,
            ()=>operation(actor,credential),path.startsWith('/internal/v1/rockdev/dgt-raw-assets/')).catch(error=>domainError(error,reply)):operation(actor,credential));
        },
        (permission,latencyMs)=>request.log.info({stage:"platform_authorization",permissionKey:permission,latencyMs},
          "Platform authorization stage"),
      );
    } catch (error) {
      if (!(error instanceof PlatformRockdevAuthorizationError)) throw error;
      if (error.code === "denied") {
        return reply.code(error.deniedReason === "UNAUTHENTICATED" ? 401 : 403).send({
          error: "permission_denied",
          ...(error.deniedReason ? { reason: error.deniedReason } : {}),
        });
      }
      request.log.warn({ code: error.code, ...error.upstream }, "Platform authorization failed");
      return reply.code(error.code === "provider_unavailable" ? 503 : 502).send({ error: error.code });
    }
  };

  if(input.sharedClimbing)registerClimbingMediaReader(server,{client:input.sharedClimbing,pool:input.pool,
    media:input.rockdevMediaGateway,source:input.sourceMapBytes,credential:climbingCredential});
  if(input.sharedClimbing)registerClimbingEditorRoutes(server,input.sharedClimbing,async(request,reply,work)=>{
    // These commands are authorized by the owner against Platform with the
    // original credential, method and exact body. They do not need a duplicate
    // native-route catalogue entry or an application-side permission decision.
    reply.header('cache-control','no-store');
    try{return await work(climbingCredential(request));}
    catch(error){return domainError(error,reply);}
  });

  const domainError = (error: unknown, reply: FastifyReply): FastifyReply => {
    if(input.sharedClimbing&&error instanceof Error&&'code' in error&&error.code==='55000')
      return reply.code(503).header('retry-after','30').send({error:'climbing_workflow_pending',message:'This editor workflow is being connected to the shared climbing records. Please retry shortly.'});
    // The owner's conflict explanation names records and rules, never private values: pass it on so the person can act on it.
    if(error instanceof ClimbingTransportError){
      // Present from the owner client that reads conflict bodies; absent with an older vendored client.
      const {reason,detail}=error as ClimbingTransportError&{reason?:string;detail?:string};
      return reply.code(error.status).send({error:error.code,...(reason?{reason}:{}),...(detail?{message:detail}:{})});
    }
    if(error instanceof GeographyProviderError)return reply.code(error.statusCode).send({error:error.code,message:"Geographic data is temporarily unavailable. Please try again."});
    if(error instanceof ReviewedFactsError)return reply.code(error.status).send({error:error.code});
    if(error instanceof PublicationError)return reply.code(error.status).send({error:error.code,...error.detail});
    if(error instanceof ZodError)return reply.code(400).send({error:"invalid_request",issues:error.issues});
    if(error instanceof RockdevTrailError)return reply.code(error.code==='trail_not_found'?404:error.code==='trail_limit'?413:409)
      .send({error:error.code,message:error.message,...(error.current?{current:error.current}:{})});
    if(error instanceof RockdevOfflineSyncV9Error||error instanceof RockdevOfflineSyncV10Error||error instanceof RockdevOfflineSyncV11Error)
      return reply.code(error.code==="batch_not_found"?404:409)
      .send({error:error.code,message:error.message});
    if(error instanceof LnegOgcUnavailableError)return reply.code(503).header('retry-after','60')
      .send({error:error.code});
    if(error instanceof RockdevMediaGatewayError)return reply.code(503).header("retry-after","2")
      .send({error:error.code,message:error.message,retryable:true});
    if (error instanceof CollaborationError) return reply.code(error.code==="field_locked"?423:
      error.code==="record_not_found"?404:error.code==="field_invalid"?400:409).send({
        error:error.code,message:error.message,...(error.current===undefined?{}:{current:error.current})});
    if(error instanceof ManagedCatalogUnavailableError)return reply.code(503).send({
      error:"catalog_unavailable",message:"RockDB is unavailable; retry confirmation to finish the replacement"});
    if(error instanceof ManagedCatalogConflictError||error instanceof ManagedCatalogDisconnectedError)
      return reply.code(409).send({error:"catalog_conflict",message:error.message});
    if(error instanceof DiscoveryError||error instanceof DiscoveryEvidenceError||error instanceof GeographicSearchError){
      // An unavailable read is retryable: say when (opportunity counts while the map index loads, 11-20).
      if(error.code.endsWith("_unavailable"))reply.header("retry-after","10");
      return reply.code(error.code.endsWith("_withdrawn")?410:error.code.endsWith("_missing")||error.code.endsWith("_not_found")?404:error.code.endsWith("_unavailable")?503:409)
        .send({error:error.code,message:error.message,...(error.code.endsWith("_unavailable")?{retryable:true}:{})});
    }
    if (error instanceof RockdevPhotoPolicyError) {
      const status = error.code === "field_locked" ? 423
        : error.code === "permission_denied" || error.code === "not_photo_uploader" ||
        error.code === "photo_frozen" || error.code === "upload_not_owned" ? 403
        : error.code.endsWith("_not_found") ? 404
          : error.code === "media_gateway_unavailable" ? 503 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevCharacteristicError) {
      const status = error.code === "subject_not_found" ? 404
        : error.code === "permission_denied" ? 403
          : error.code === "inapplicable_characteristic" ? 400 : 409;
      return reply.code(status).send({ error:error.code, message:error.message });
    }
    if (error instanceof ApproachSnapError) return reply.code(409).send({error:error.code,message:error.message});
    if (error instanceof RockdevAccessRouteError || error instanceof RockdevSharedApproachError) {
      const status=error.code==="upgrade_required"?426:error.code==="resource_not_found"?404:
        ["invalid_place","invalid_endpoint","invalid_geometry"].includes(error.code)?400:409;
      return reply.code(status).send({error:error.code,message:error.message});
    }
    if (error instanceof RockdevFieldProjectionError) {
      const status = error.code === "permission_denied" ? 403
        : error.code.endsWith("_not_found") ? 404 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevPromotionError) {
      const status = error.code === "permission_denied" ? 403
        : error.code === "place_not_found" ||
          error.code === "snapshot_not_found" ? 404
          : error.code === "rockdb_unavailable" ? 503 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevDrawingExportError) {
      const status = error.code.endsWith("_not_found") ? 404 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevOfflineFieldError) {
      const status = error.code === "permission_denied" ? 403
        : error.code.endsWith("_not_found") ? 404
          : error.code === "invalid_cursor" || error.code === "invalid_assignment_expiry" ? 400
          : error.code === "account_unavailable" || error.code === "project_unavailable" || error.code === "workspace_busy" ? 503
            : error.code === "object_integrity_mismatch" ? 422 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevMapPackError) {
      const status = error.code === "map_pack_not_found" ? 404
        : error.code === "source_unavailable" ? 503
        : error.code === "map_pack_capacity" ? 429
          : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevPlaceCommandError) {
      const status = ["permission_denied", "mergin_assignment_required", "relocation_requires_curator"].includes(error.code) ? 403
        : error.code.endsWith("_not_found") ? 404
          : error.code === "command_workflows_unavailable" ? 503
            : ["invalid_geometry", "geometry_scope_too_large"].includes(error.code) ? 422
              : ["invalid_cursor", "invalid_place_kind", "command_preconditions_required"].includes(error.code) ? 400 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevPlaceError) {
      const status = error.code === "field_locked" ? 423
        : error.code === "permission_denied" || error.code === "relocation_requires_curator" ? 403
        : error.code.endsWith("_not_found") ? 404
          : ["invalid_parent","invalid_place_kind","invalid_geometry"].includes(error.code) ? 400 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if(error instanceof NavigationError)return reply.code(error.status).send({error:error.code,message:error.message});
    if(error instanceof MapPreferencesConflict)return reply.code(409).send({error:'idempotency_conflict',message:error.message});
    if(error instanceof RockdevMapAppearanceError)return reply.code(409).send({error:error.code,message:error.message});
    if(error instanceof RockdevGroupingPolicyError)return reply.code(error.code==='grouping_scope_too_large'?422:409)
      .send({error:error.code,message:error.message});
    if (error instanceof RockdevDgtAcquisitionError) {
      const status = error.code.endsWith("_not_found") ? 404
        : error.code.endsWith("_unavailable") ? 503
          : error.code.startsWith("invalid_") ? 400
            : error.code.endsWith("_mismatch") ? 422 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    throw error;
  };

  const map3DBudgets=new Map3DBudgetService(input.pool);
  const map3DRuntime=input.providerAccounts?new Map3DRuntimeService(input.pool,input.providerAccounts,input.featureFlags?.cesium3D===true):undefined;
  const map3DResponse=async(reply:FastifyReply,work:()=>Promise<unknown>)=>{
    reply.header('cache-control','private, no-store').header('pragma','no-cache').header('referrer-policy','no-referrer');
    try{return await work();}catch(error){
      if(error instanceof z.ZodError)return reply.code(400).send({error:'invalid_map_3d_request'});
      if(error instanceof Map3DBudgetError)return reply.code(error.status).send({error:error.code,...(error.budget?{budget:error.budget}:{})});
      // Never reflect broker/parser errors: they can contain streaming keys.
      return reply.code(503).send({error:'map_3d_unavailable'});
    }
  };
  const requireMap3D=()=>{if(!map3DRuntime)throw new Map3DBudgetError('provider_accounts_unavailable',503);return map3DRuntime;};
  server.get('/v2/rockdev/maps/3d/configuration',async(request,reply)=>authorized(request,reply,'rockdev.view',actor=>
    map3DResponse(reply,()=>requireMap3D().configuration(actor,request.query))));
  server.post('/v2/rockdev/maps/3d/starts',{bodyLimit:4096},async(request,reply)=>authorized(request,reply,'rockdev.view',actor=>
    map3DResponse(reply,()=>requireMap3D().start(actor,request.body))));
  server.post('/v2/rockdev/maps/3d/tests',{bodyLimit:4096},async(request,reply)=>authorized(request,reply,'rockdev.admin',actor=>
    map3DResponse(reply,()=>requireMap3D().start(actor,request.body,true))));
  server.post('/v2/rockdev/maps/3d/observations',{bodyLimit:1024},async(request,reply)=>authorized(request,reply,'rockdev.view',actor=>
    map3DResponse(reply,async()=>{await requireMap3D().observe(actor.topomareUserId,request.body);return reply.code(204).send();})));
  server.post('/v2/rockdev/maps/3d/baselines',{bodyLimit:8192},async(request,reply)=>authorized(request,reply,'rockdev.admin',actor=>
    map3DResponse(reply,()=>map3DBudgets.baseline(actor.topomareUserId,request.body))));
  server.post('/v2/rockdev/maps/3d/development-sessions',{bodyLimit:4096},async(request,reply)=>authorized(request,reply,'rockdev.admin',actor=>
    map3DResponse(reply,()=>map3DBudgets.createDevelopmentSession(actor.topomareUserId,request.body))));
  server.post('/v2/rockdev/maps/3d/development-sessions/revoke',{bodyLimit:1024},async(request,reply)=>authorized(request,reply,'rockdev.admin',()=>
    map3DResponse(reply,async()=>{const {developmentSessionId}=z.object({developmentSessionId:z.string().uuid()}).strict().parse(request.body);
      await map3DBudgets.revokeDevelopmentSession(developmentSessionId);return reply.code(204).send();})));
  const upgradeMap3D=(reply:FastifyReply)=>reply.code(426).send({error:'map_3d_upgrade_required',message:'Reload Rockdev to start a new 3D map. Existing loaded maps may remain open.'});
  const cesiumRuntime=input.providerAccounts&&input.featureFlags?.cesium3D===true
    ?new Cesium3DRuntimeService(input.pool,input.providerAccounts):undefined;
  const cesiumResponse=async(reply:FastifyReply,work:()=>Promise<unknown>)=>{
    reply.header('cache-control','private, no-store').header('pragma','no-cache').header('referrer-policy','no-referrer');
    if(!cesiumRuntime)return reply.code(503).send({error:'provider_accounts_unavailable'});
    try{return await work();}catch(error){
      if(error instanceof z.ZodError)return reply.code(400).send({error:'invalid_cesium_3d_request'});
      if(error instanceof CesiumRuntimeError)return reply.code(error.code==='limit_reached'?429:409)
        .send({error:'cesium_3d_'+error.code,...(error.allowance?{allowance:error.allowance}:{})});
      return reply.code(503).send({error:'cesium_3d_runtime_unavailable'});
    }
  };
  server.get('/v1/rockdev/maps/cesium-3d/configuration',async(request,reply)=>
    authorized(request,reply,'rockdev.view',()=>cesiumResponse(reply,()=>cesiumRuntime!.configuration())));
  server.post('/v1/rockdev/maps/cesium-3d/starts',{bodyLimit:4096},async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>upgradeMap3D(reply)));
  server.post('/v1/rockdev/maps/cesium-3d/tests',{bodyLimit:4096},async(request,reply)=>
    authorized(request,reply,'rockdev.admin',async()=>upgradeMap3D(reply)));
  server.post('/v1/rockdev/maps/cesium-3d/observations',{bodyLimit:1024},async(request,reply)=>
    authorized(request,reply,'rockdev.view',actor=>cesiumResponse(reply,async()=>{
      await cesiumRuntime!.observe(actor.topomareUserId,request.body);return reply.code(204).send();
    })));
  const googleRuntime=input.providerAccounts?new Google3DRuntimeService(input.pool,input.providerAccounts):undefined;
  const googleResponse=async(reply:FastifyReply,work:()=>Promise<unknown>)=>{
    reply.header('cache-control','private, no-store').header('pragma','no-cache');
    if(!googleRuntime)return reply.code(503).send({error:'provider_accounts_unavailable'});
    try{return await work();}catch(error){
      if(error instanceof z.ZodError)return reply.code(400).send({error:'invalid_google_3d_request'});
      if(error instanceof GoogleRuntimeError)return reply.code(error.code==='limit_reached'?429:409)
        .send({error:'google_3d_'+error.code,...(error.allowance?{allowance:error.allowance}:{})});
      // Neither provider bodies nor request credentials belong in logs/errors.
      return reply.code(503).send({error:'google_3d_runtime_unavailable'});
    }
  };
  server.get('/v1/rockdev/maps/google-3d/configuration',async(request,reply)=>
    authorized(request,reply,'rockdev.view',()=>googleResponse(reply,()=>{
      const query=z.object({version:z.literal('2').optional()}).strict().parse(request.query);
      return googleRuntime!.configuration(query.version==='2');
    })));
  server.post('/v1/rockdev/maps/google-3d/starts',{bodyLimit:4096},async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>upgradeMap3D(reply)));
  server.post('/v1/rockdev/maps/google-3d/tests',{bodyLimit:4096},async(request,reply)=>
    authorized(request,reply,'rockdev.admin',async()=>upgradeMap3D(reply)));
  server.post('/v1/rockdev/maps/google-3d/observations',{bodyLimit:1024},async(request,reply)=>
    authorized(request,reply,'rockdev.view',actor=>googleResponse(reply,async()=>{
      await googleRuntime!.observe(actor.topomareUserId,request.body);return reply.code(204).send();
    })));
  server.post("/v1/rockdev/maps/google-3d/loads", { bodyLimit: 1024 }, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async()=>upgradeMap3D(reply)));

  server.get("/health/live", async () => ({ status: "ok" }));
  server.get("/health/ready", async (_request, reply) => {
    const result = await input.pool.query<{ ready: boolean }>(`
      SELECT to_regclass('rockdev.development_sites') IS NOT NULL
         AND to_regclass('rockdev.promotion_snapshots') IS NOT NULL
         AND to_regclass('rockdev.mergin_browser_session_handoffs') IS NOT NULL
         AND to_regclass('rockdev.geospatial_source_releases') IS NOT NULL
         AND to_regclass('rockdev.discovery_effective_candidates') IS NOT NULL
         AND to_regclass('rockdev.discovery_sources') IS NOT NULL
         AND to_regclass('rockdev.detector_evidence_retention_ledger') IS NOT NULL
         AND to_regclass('rockdev.discovery_model_activations') IS NOT NULL
         AND NOT EXISTS (
           SELECT 1
           FROM pg_namespace
           WHERE nspname IN ('iam', 'catalog', 'audit', 'platform')
         ) AS ready
    `).catch(() => ({ rows: [] }));
    return result.rows[0]?.ready
      ? { status: "ready" }
      : reply.code(503).send({ status: "not_ready" });
  });

  server.get("/v4/rockdev/workspace-bootstrap", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const result = await input.pool.query<{ hierarchy_epoch: 1 | 2; client_epoch: 1 | 2 }>(`
        SELECT coalesce((SELECT epoch FROM rockdev.hierarchy_epoch_cutovers WHERE epoch = 2), 1) AS hierarchy_epoch,
               coalesce((SELECT client_epoch FROM rockdev.active_client_retirements WHERE client_epoch = 2), 1) AS client_epoch
      `).catch(() => null);
      const state = result?.rows[0];
      if (!state) return reply.code(503).send({ error: "workspace_epochs_unavailable" });
      const enabled = input.featureFlags?.spatialEpoch === true && state.hierarchy_epoch === 2 && state.client_epoch === 2;
      const permissions = {
        canCreate: "rockdev.location.create", canTransition: "rockdev.location.transition",
        canCurate: "rockdev.curate", canAdmin: "rockdev.admin", canAddBoulder: "rockdev.boulder.add",
        canAddPhoto: "rockdev.photo.add", canDeleteOwnUnfrozenPhoto: "rockdev.photo.delete-own-unfrozen", canDrawTopo: "rockdev.topo.draw",
      } as const;
      const capabilities = Object.fromEntries(await Promise.all(Object.entries(permissions).map(async ([key, permissionKey]) => {
        const decision = await input.access.check({ userId: actor.topomareUserId, applicationKey: "rockdev", permissionKey });
        return [key, decision.allowed && (key === "canAdmin" || enabled)];
      })));
      return RockdevBootstrapV4Schema.parse({
        schemaVersion: 4, contract: "topomare.rockdev.bootstrap.v4",
        epochs: { hierarchy: state.hierarchy_epoch, activeClients: state.client_epoch },
        formats: { workspace: 7, sync: 4, mapCatalog: 4, mapPack: 5 },
        capabilities,
      });
    }));

  server.get("/v5/rockdev/workspace-bootstrap", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const result = await input.pool.query<{ hierarchy_epoch: 1 | 2; client_epoch: 1 | 2 }>(`
        SELECT coalesce((SELECT epoch FROM rockdev.hierarchy_epoch_cutovers WHERE epoch = 2), 1) AS hierarchy_epoch,
               coalesce((SELECT client_epoch FROM rockdev.active_client_retirements WHERE client_epoch = 2), 1) AS client_epoch
      `).catch(() => null);
      const state = result?.rows[0];
      if (!state) return reply.code(503).send({ error: "workspace_epochs_unavailable" });
      const enabled = input.featureFlags?.spatialEpoch === true && state.hierarchy_epoch === 2 && state.client_epoch === 2;
      const permissions = {
        canCreate: "rockdev.location.create", canTransition: "rockdev.location.transition",
        canCurate: "rockdev.curate", canAdmin: "rockdev.admin", canAddBoulder: "rockdev.boulder.add",
        canAddPhoto: "rockdev.photo.add", canDeleteOwnUnfrozenPhoto: "rockdev.photo.delete-own-unfrozen",
        canDrawTopo: "rockdev.topo.draw", canEditAccess: "rockdev.curate",
      } as const;
      const capabilities = Object.fromEntries(await Promise.all(Object.entries(permissions).map(async ([key, permissionKey]) => {
        const decision = await input.access.check({ userId: actor.topomareUserId, applicationKey: "rockdev", permissionKey });
        return [key, decision.allowed && (key === "canAdmin" || enabled)];
      })));
      return RockdevBootstrapV5Schema.parse({
        schemaVersion:5,contract:"topomare.rockdev.bootstrap.v5",
        epochs:{hierarchy:state.hierarchy_epoch,activeClients:state.client_epoch},
        formats:{workspace:9,sync:6,mapCatalog:4,mapPack:5},capabilities,
      });
    }));

  registerExplorerProvider({server,pool:input.pool,pathNetwork,...(input.sharedGeography?{sharedGeography:input.sharedGeography}:{}),token:input.catalogEvidenceToken,...(navigation?{navigation}:{}),layers:mapLayers,...(publicMapCatalog?{catalog:publicMapCatalog}:{}),...(input.nationalMap?{archiveRoot:input.nationalMap.archiveRoot}:{}),...(nationalTiles?{tiles:nationalTiles}:{}),...(input.rockdevMediaGateway?{media:input.rockdevMediaGateway}:{})});
  registerMapLayerRoutes({server,pool:input.pool,...(input.sharedGeography?{sharedGeography:input.sharedGeography}:{}),service:mapLayers,authorize:(request,reply,work)=>authorized(request,reply,"rockdev.view",work),domainError});

  server.get('/v1/rockdev/geography/archives/:file',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    if(!input.sharedGeography)return reply.code(503).send({error:'geography_unavailable'});
    const file=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.pmtiles$/u).parse((request.params as {file:string}).file);
    const response=await input.sharedGeography.response('/v1/archives/'+file,undefined,undefined,request.headers.range?{range:request.headers.range}:{},request.method==='HEAD');
    for(const name of ['content-range','content-length','accept-ranges','etag','cache-control','x-content-sha256']){const value=response.headers.get(name);if(value)reply.header(name,value);}
    return reply.code(response.status).type('application/octet-stream').send(request.method==='HEAD'?undefined:await input.sharedGeography.bytes(response,16*1024**2));
  }));
  server.get('/v1/rockdev/geography',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{const p=geographyProfile();if(!p)return reply.code(503).send({error:'geography_not_configured'});return publicGeography(p);}));
  registerGeographicSearchRoute(server,input.sharedGeography,(request,reply,work)=>authorized(request,reply,'rockdev.view',work));
  registerGeographyCatalogueRoutes(server,authorized,input.sharedGeography,input.regionalGridChanged);
  registerLeadRoutes(server,authorized,new LeadService(input.pool,input.sharedClimbing?{owner:input.sharedClimbing,candidate:id=>discovery.candidate(id,true)}:undefined),
    input.leadProjection??new LeadProjection(input.pool),climbingCredential);
  registerDetectionRoutes(server,authorized,input.detectionSchedule??new DetectionSchedule(input.pool,input.sharedGeography,BUILT_IN_RUNNERS),input.regionalLearning??new RegionalLearning(input.pool));
  registerSearchAreaRoutes(server,authorized,new SearchAreas(input.pool,input.sharedClimbing),climbingCredential,domainError);
  server.get('/v6/rockdev/map-catalog',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    if(!publicMapCatalog)return reply.code(503).send({error:'map_catalog_unavailable'});
    return reply.header('cache-control','private, no-store').send(publicMapCatalog);
  }));
  server.get('/v5/rockdev/map-catalog',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    if(!publicMapCatalog)return reply.code(503).send({error:'map_catalog_unavailable'});
    return reply.header('cache-control','private, no-store').send(mapCatalogV5(publicMapCatalog));
  }));
  server.post('/v4/rockdev/navigation/route',{bodyLimit:4096},async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    reply.header('cache-control','private, no-store');
    if(!navigation)return reply.code(503).send({error:'navigation_unavailable'});
    try{return await navigation.route(request.body);}catch(error){return domainError(error,reply);}
  }));
  server.get("/v4/rockdev/map-catalog", async(request,reply)=>authorized(request,reply,"rockdev.view",async()=>{
    if(!input.featureFlags?.spatialEpoch || !nationalCatalog) return reply.code(503).send({error:"map_catalog_unavailable"});
    return nationalCatalog;
  }));
  server.get("/v4/rockdev/map-tiles/:sourceId/:revision/:z/:x/:y.png",async(request,reply)=>authorized(request,reply,"rockdev.view",async()=>{
    if(!input.featureFlags?.spatialEpoch || !nationalTiles) return reply.code(503).send({error:"national_tiles_unavailable"});
    try {
      const p=z.object({sourceId:z.string().regex(/^[A-Za-z0-9._-]{1,240}$/u),revision:z.string().regex(/^[A-Za-z0-9._-]{1,240}$/u),
        z:z.coerce.number().int().min(0).max(24),x:z.coerce.number().int().nonnegative(),y:z.coerce.number().int().nonnegative()}).strict().parse(request.params);
      if(p.x>=2**p.z||p.y>=2**p.z)return reply.code(400).send({error:"invalid_tile_coordinates"});
      // MapLibre changes this browser cache buster after an imagery outage.
      // Validate it, but do not include it in provider requests or the server
      // cache identity: the source/publication revisions still bind the pixels.
      const q=z.object({localPublicationRevision:z.string().regex(/^[0-9]{1,18}$/u).optional(),
        recovery:z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()}).strict().parse(request.query);
      const tile=await nationalTiles.browserTile(p.sourceId,p.revision,p.z,p.x,p.y,q.localPublicationRevision);
      if(!tile.complete){const retry=tile.diagnostics?.retryAfterSeconds??60;
        reply.header('retry-after',String(retry)).header('expires',new Date(Date.now()+retry*1000).toUTCString());}
      if(tile.diagnostics)reply.header('x-rockdev-imagery-diagnostics',imageryDiagnosticsHeader(tile.diagnostics));
      return reply.header("cache-control",tile.complete?"private, max-age=86400":"private, no-store")
        .header("x-rockdev-imagery",tile.complete?"complete":"partial").type("image/png").send(tile.bytes);
    }catch(error){if(error instanceof NationalTileError){if(error.diagnostics)reply.header('x-rockdev-imagery-diagnostics',imageryDiagnosticsHeader(error.diagnostics));
      return reply.code(error.status).header('cache-control','private, no-store').header("retry-after","60").send({error:error.code});}return domainError(error,reply);}
  }));
  server.get("/v4/rockdev/coverage",async(request,reply)=>authorized(request,reply,"rockdev.view",async()=>{
    if(!nationalCatalog)return reply.code(503).send({error:"map_catalog_unavailable"});
    const [controls,health]=await Promise.all([
      input.pool.query("SELECT territory,paused,priority FROM rockdev.national_processing_control ORDER BY territory"),
      input.pool.query("SELECT source_id,last_success_at,last_failure_at,failure_code,retry_after FROM rockdev.national_provider_health ORDER BY source_id LIMIT 10000")]);
    return {schemaVersion:4,contract:"topomare.rockdev.coverage.v4",catalogVersion:nationalCatalog.catalogVersion,
      coverage:nationalCatalog.coverage,controls:controls.rows,health:health.rows};
  }));
  server.get("/v4/rockdev/coverage/status",async(request,reply)=>authorized(request,reply,"rockdev.view",async()=>{
    if(!input.featureFlags?.spatialEpoch||!nationalCatalog)return reply.code(503).send({error:"map_catalog_unavailable"});
    try {
      const query=z.object({west:z.coerce.number().min(-180).max(180),south:z.coerce.number().min(-90).max(90),
        east:z.coerce.number().min(-180).max(180),north:z.coerce.number().min(-90).max(90)}).strict().partial().parse(request.query);
      const hasBounds=Object.keys(query).length>0;
      const viewport=hasBounds?CoverageViewportQuerySchema.parse(query):undefined;
      return reply.header('cache-control','private, no-store').send(await nationalCoverageStatus(input.pool,nationalCatalog.catalogVersion,viewport));
    }catch(e){return domainError(e,reply);}
  }));
  server.put("/v4/rockdev/coverage/processing/:territory",async(request,reply)=>authorized(request,reply,"rockdev.admin",async(actor)=>{
    try {
      const {territory}=z.object({territory:z.enum(["MAINLAND","MADEIRA","AZORES"])}).strict().parse(request.params);
      const command=z.object({paused:z.boolean(),priority:z.number().int().min(0).max(100)}).strict().parse(request.body);
      const result=await input.pool.query(`WITH event AS (INSERT INTO rockdev.national_processing_control_events
        (id,territory,actor_user_id,paused,priority) VALUES(gen_random_uuid(),$1,$2,$3,$4) RETURNING territory)
        UPDATE rockdev.national_processing_control SET paused=$3,priority=$4,updated_at=clock_timestamp(),updated_by=$2
        WHERE territory=(SELECT territory FROM event) RETURNING territory,paused,priority`,[territory,actor.topomareUserId,command.paused,command.priority]);
      return result.rows[0];
    }catch(error){return domainError(error,reply);}
  }));

  server.get("/v1/rockdev/dgt-acquisition/configuration", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      const configuration = await dgtAcquisition.configuration();
      return { ...configuration, enabled: input.featureFlags?.dgtAcquisition === true };
    }));

  server.post("/v1/rockdev/dgt-acquisition/configuration/policies", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      try {
        const result = await dgtAcquisition.addCollectionPolicy(
          actor.topomareUserId,
          RockdevDgtCollectionPolicyCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/dgt-acquisition/configuration/mainland-boundaries", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      try {
        const result = await dgtAcquisition.addMainlandBoundary(
          actor.topomareUserId,
          RockdevDgtMainlandBoundaryCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/dgt-acquisition/credential-validations", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.dgtAcquisition) {
        return reply.code(503).send({ error: "dgt_acquisition_disabled" });
      }
      try {
        const result = await dgtAcquisition.requestCredentialValidation(
          actor.topomareUserId,
          RockdevDgtCredentialValidationRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/dgt-acquisition/credential-validations/:validationId", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const params = DgtValidationParamsSchema.parse(request.params) as { validationId: string };
      try {
        return await dgtAcquisition.credentialValidation(actor.topomareUserId, params.validationId);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/dgt-acquisition/previews", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.dgtAcquisition) {
        return reply.code(503).send({ error: "dgt_acquisition_disabled" });
      }
      try {
        const result = await dgtAcquisition.requestPreview(
          actor.topomareUserId,
          RockdevDgtPreviewCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/dgt-acquisition/previews/:previewId", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const params = PreviewParamsSchema.parse(request.params) as { previewId: string };
      try { return await dgtAcquisition.preview(actor.topomareUserId, params.previewId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/dgt-acquisition/previews/:previewId/confirmations", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.dgtAcquisition) {
        return reply.code(503).send({ error: "dgt_acquisition_disabled" });
      }
      const params = PreviewParamsSchema.parse(request.params) as { previewId: string };
      try {
        const result = await dgtAcquisition.confirm(
          actor.topomareUserId,
          params.previewId,
          RockdevDgtPreviewConfirmationRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result.job);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/dgt-acquisition/history", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const query = z.object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).max(100_000).default(0),
      }).strict().parse(request.query);
      try { return await dgtAcquisition.history(actor.topomareUserId, query.limit, query.offset); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/dgt-acquisition/jobs/:jobId", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const params = DgtJobParamsSchema.parse(request.params) as { jobId: string };
      try { return await dgtAcquisition.readJob(actor.topomareUserId, params.jobId); }
      catch (error) { return domainError(error, reply); }
    }));

  for (const operation of ["cancel", "resume"] as const) {
    server.post(`/v1/rockdev/dgt-acquisition/jobs/:jobId/${operation}`, async (request, reply) =>
      authorized(request, reply, "rockdev.admin", async (actor) => {
        if (!input.featureFlags?.dgtAcquisition && operation === "resume") {
          return reply.code(503).send({ error: "dgt_acquisition_disabled" });
        }
        const params = DgtJobParamsSchema.parse(request.params) as { jobId: string };
        try {
          return await dgtAcquisition.mutateJob(
            actor.topomareUserId,
            params.jobId,
            operation === "cancel" ? "CANCEL" : "RESUME",
            RockdevDgtJobMutationRequestSchema.parse(request.body),
          );
        } catch (error) { return domainError(error, reply); }
      }));
  }

  server.get("/v1/rockdev/dgt-acquisition/jobs/:jobId/receipt", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const params = DgtJobParamsSchema.parse(request.params) as { jobId: string };
      try {
        const receipt = await dgtAcquisition.receipt(actor.topomareUserId, params.jobId);
        return reply
          .header("content-disposition", `attachment; filename="dgt-acquisition-${params.jobId}.receipt.json"`)
          .type("application/json")
          .send(receipt);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-catalog-snapshots", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const result = await dgtAcquisition.submitCatalogSnapshot(
          RockdevDgtAgentSnapshotSubmissionSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/internal/v1/rockdev/dgt-work/next-validation", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const work = await dgtAcquisition.nextCredentialValidation();
        return work ?? reply.code(204).send();
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/internal/v1/rockdev/dgt-work/next-preview", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        if(input.featureFlags?.discovery)await nationalAcquisition.advance();
        const work = await dgtAcquisition.nextPreviewRequest();
        return work ?? reply.code(204).send();
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/internal/v1/rockdev/dgt-work/next-acquisition", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const query = RockdevDgtWorkerQuerySchema.parse(request.query);
        if(query.status)return await nationalRawAssets.acquisitionStatus({contract:"topomare.rockdev.acquisition-status.v1",jobId:query.jobId,claimId:query.claimId,workerInstanceId:query.workerInstanceId});
        const work = await dgtAcquisition.nextAcquisitionJob(query.workerInstanceId,query.pipeline);
        return work ?? reply.code(204).send();
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/internal/v1/rockdev/dgt-work/next-retention", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const work = await dgtAcquisition.nextRetentionWork();
        return work ?? reply.code(204).send();
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-credential-validations", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return await dgtAcquisition.completeCredentialValidation(
          RockdevDgtCredentialValidationResponseSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-previews/:previewId/completion", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      const params = PreviewParamsSchema.parse(request.params) as { previewId: string };
      const body = RockdevDgtPreviewSchema.parse(request.body);
      if (params.previewId !== body.previewId) {
        return reply.code(400).send({ error: "preview_id_mismatch" });
      }
      try { return await dgtAcquisition.completePreview(body); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-job-events", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.recordAgentJobEvent(
          RockdevDgtAgentJobEventSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post('/internal/v1/rockdev/dgt-claim-checkpoints',async(request,reply)=>
    authorized(request,reply,'rockdev.dgt.worker',async()=>{
      try{return await checkpointAcquisition(input.pool,request.body);}catch(error){return domainError(error,reply);}
    }));

  server.post("/internal/v1/rockdev/dgt-claim-heartbeats", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const result = await dgtAcquisition.heartbeatClaim(
          RockdevDgtClaimHeartbeatRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-item-validations", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.recordItemValidation(
          RockdevDgtItemValidationEvidenceSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-credential-bindings", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.recordCredentialBinding(
          RockdevDgtCredentialBindingEvidenceSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-publication-intents", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.recordPublicationIntent(
          RockdevDgtPublicationIntentSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-retention-events", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.recordRetentionEvent(
          RockdevDgtRetentionEventSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-receipts", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.publishReceipt(
          RockdevDgtAcquisitionReceiptSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  for(const version of [5,6,7,8,9,10,11,12,13]){
  if(version>=8)server.post(`/v${version}/rockdev/map-packs`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const body=NationalMapPackRequestSchema.parse(request.body);
        if(version>=9&&(version<11||(body.savedSectorIds?.length??0)>0)&&input.featureFlags?.offlineSyncV10!==true)return reply.code(503).send({error:'offline_sync_v10_disabled'});
        if(body.schemaVersion!==version)return reply.code(400).send({error:'map_pack_version_mismatch'});
        const result=await nationalMapPacks.create(actor.topomareUserId,body);
        return reply.code(result.replayed?200:202).send(result.pack);
      } catch(error) {return domainError(error,reply);}
    }));
  server.get(`/v${version}/rockdev/map-packs/:packId`, async (request,reply) =>
    authorized(request,reply,"rockdev.view",async(actor)=>{
      const {packId}=z.object({packId:UuidSchema}).strict().parse(request.params);
      try{return await nationalMapPacks.read(actor.topomareUserId,packId);}catch(error){return domainError(error,reply);}
    }));
  server.get(`/v${version}/rockdev/map-packs/:packId/file`, async (request,reply) =>
    authorized(request,reply,"rockdev.view",async(actor)=>{
      const {packId}=z.object({packId:UuidSchema}).strict().parse(request.params);
      try {
        const pack=await nationalMapPacks.read(actor.topomareUserId,packId);
        if(pack.state!=="READY"||!pack.fileName)throw new RockdevMapPackError("map_pack_not_ready","The map download is not ready");
        return reply.header("content-disposition",`attachment; filename="${pack.fileName}"`)
          .header("x-accel-redirect",`/internal-rockdev-map-packs/${pack.fileName}`)
          .type("application/vnd.topomare.rockdev-map-pack").send();
      } catch(error){return domainError(error,reply);}
    }));

  }

  registerDiscoveryRoutes({server,pool:input.pool,...(input.sharedClimbing?{sharedClimbing:input.sharedClimbing,climbingCredential}:{}),...(input.sharedGeography?{sharedGeography:input.sharedGeography}:{}),places,authorize:authorized,domainError,
    service:discovery,mediaGateway:input.rockdevMediaGateway,
    serviceAuthorized:request=>Boolean(input.discoveryWorker&&tokenMatches(request.headers.authorization,input.discoveryWorker.token))});

  for(const action of ["claim","evictions","removed","reacquired","failed"] as const) server.post(`/internal/v1/rockdev/dgt-raw-assets/${action}`,async(request,reply)=>
    authorized(request,reply,"rockdev.dgt.worker",async()=>{
      try{if(action==="evictions") {const b=z.object({recoverOnly:z.boolean(),requiredBytes:z.number().int().nonnegative().max(64*1024**3).optional()}).strict().parse(request.body);return await nationalRawAssets.evict(b.recoverOnly,b.requiredBytes);}
      if(action==="claim") {
        if((request.body as {contract?:string})?.contract==='topomare.rockdev.raw-scrub-claim.v1')return await nationalRawAssets.claimScrub(request.body)??reply.code(204).send();
        if((request.body as {contract?:string})?.contract==='topomare.rockdev.raw-storage.v1')return await nationalRawAssets.reserveFile(request.body);
        z.object({}).strict().parse(request.body);
        return await nationalRawAssets.claim()??reply.code(204).send();
      }
      if(action==="removed")return await nationalRawAssets.removed(request.body);
      if(action==="reacquired"){
        if((request.body as {contract?:string})?.contract==='topomare.rockdev.raw-scrub-result.v1')return await nationalRawAssets.scrubbed(request.body);
        const result=await nationalRawAssets.reacquired(request.body);
        await discovery.registerReadyCells();return result;
      }
      return await nationalRawAssets.failed(request.body);
    }catch(e){return domainError(e,reply);}
  }));
  server.get("/v5/rockdev/detector/acquisition",async(request,reply)=>authorized(request,reply,"rockdev.admin",async()=>{
    try{return await nationalAcquisition.status();}catch(e){return domainError(e,reply);}
  }));
  server.post("/v5/rockdev/detector/acquisition",async(request,reply)=>authorized(request,reply,"rockdev.admin",async actor=>{
    if(!input.featureFlags?.discovery)return reply.code(503).send({error:"discovery_disabled"});
    try{return await nationalAcquisition.start(actor.topomareUserId,request.body);}catch(e){return domainError(e,reply);}
  }));
  server.post("/v5/rockdev/detector/acquisition/retry",async(request,reply)=>authorized(request,reply,"rockdev.admin",async actor=>{
    if(!input.featureFlags?.discovery)return reply.code(503).send({error:"discovery_disabled"});
    try{return await nationalAcquisition.retry(actor.topomareUserId,z.object({planId:UuidSchema}).strict().parse(request.body).planId);}catch(e){return domainError(e,reply);}
  }));

  const retiredMerginBrowserHandoff=async (_request:unknown,reply:FastifyReply)=>
    reply.code(410).send({error:"protocol_retired",minimumWorkspaceVersion:11,minimumSyncVersion:8});
  server.all("/v1/rockdev/mergin-browser-session",retiredMerginBrowserHandoff);
  server.all("/internal/v1/rockdev/mergin-browser-session/consume",retiredMerginBrowserHandoff);


  server.get('/v1/rockdev/scanner-detectors',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    reply.header('cache-control','private, no-store');
    try{return await scannerDetectors.status();}catch(e){return domainError(e,reply);}
  }));
  server.post('/v1/rockdev/scanner-benchmarks',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    reply.header('cache-control','private, no-store');
    if(actor.credentialKind==='MACHINE_DELEGATION')return reply.code(403).send({error:'human_review_required'});
    try{return await scannerDetectors.benchmark(actor.topomareUserId,request.body);}catch(e){return domainError(e,reply);}
  }));
  server.post('/v1/rockdev/scanner-detectors/evaluations',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    try{return await scannerDetectors.evaluate(actor.topomareUserId,request.body);}catch(e){return domainError(e,reply);}
  }));
  server.post('/v1/rockdev/scanner-detectors/qualifications',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    reply.header('cache-control','private, no-store');
    if(actor.credentialKind==='MACHINE_DELEGATION')return reply.code(403).send({error:'human_review_required'});
    try{return await scannerDetectors.qualify(actor.topomareUserId,request.body);}catch(e){return domainError(e,reply);}
  }));
  server.post('/v1/rockdev/scanner-detectors/activation',async(request,reply)=>authorized(request,reply,'rockdev.admin',async actor=>{
    reply.header('cache-control','private, no-store');
    if(actor.credentialKind==='MACHINE_DELEGATION')return reply.code(403).send({error:'human_review_required'});
    try{return await scannerDetectors.activate(actor.topomareUserId,request.body);}catch(e){return domainError(e,reply);}
  }));
  server.get('/v1/rockdev/catalog-scouting-context',async(request,reply)=>authorized(request,reply,'rockdev.view',async(_actor,credential)=>{
    reply.header('cache-control','private, no-store');
    if(!input.catalogScoutingContext)return reply.code(503).send({error:'catalog_context_not_configured'});
    try{return await input.catalogScoutingContext.read(request.query,rockdbCredential(credential));}
    catch(error){if(error instanceof z.ZodError)throw error;return reply.code(503).send({error:'catalog_context_unavailable'});}
  }));
  server.get('/v1/rockdev/places/:placeId/reviewed-facts',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    reply.header('cache-control','private, no-store');
    try{return await reviewedFacts.status(z.object({placeId:UuidSchema}).parse(request.params).placeId);}catch(e){return domainError(e,reply);}
  }));
  server.post('/v1/rockdev/places/:placeId/reviewed-facts/prepare',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    reply.header('cache-control','private, no-store');
    if(actor.credentialKind==='MACHINE_DELEGATION')return reply.code(403).send({error:'human_review_required'});
    try{return await reviewedFacts.prepare(actor.topomareUserId,z.object({placeId:UuidSchema}).parse(request.params).placeId,request.body);}catch(e){return domainError(e,reply);}
  }));
  server.post('/v1/rockdev/reviewed-facts/:snapshotId/approve',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    reply.header('cache-control','private, no-store');
    if(actor.credentialKind==='MACHINE_DELEGATION')return reply.code(403).send({error:'human_review_required'});
    try{return await reviewedFacts.approve(actor.topomareUserId,z.object({snapshotId:UuidSchema}).parse(request.params).snapshotId,request.body);}catch(e){return domainError(e,reply);}
  }));
  // RockDB publication readiness: explicit curator approval at any active stage, independent of lifecycle.
  const allowed=async(userId:string,permissionKey:RockdevPermissionKey)=>(await input.access.check({userId,applicationKey:'rockdev',permissionKey})).allowed;
  const publicationPlace=(request:FastifyRequest)=>z.object({placeId:UuidSchema}).strict().parse(request.params).placeId;
  server.get('/v1/rockdev/places/:placeId/publication',async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    reply.header('cache-control','private, no-store');
    try{return await publication.status(publicationPlace(request),await allowed(actor.topomareUserId,'rockdev.curate'));}catch(e){return domainError(e,reply);}
  }));
  server.get('/v1/rockdev/places/:placeId/publication/preview',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    reply.header('cache-control','private, no-store');
    try{return await publication.preview(publicationPlace(request),z.object({action:z.enum(['APPROVE','WITHDRAW'])}).strict().parse(request.query).action);}catch(e){return domainError(e,reply);}
  }));
  for(const [path,action] of [['approve','APPROVE'],['withdraw','WITHDRAW']] as const)
    server.post(`/v1/rockdev/places/:placeId/publication/${path}`,{bodyLimit:4096},async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
      reply.header('cache-control','private, no-store');
      if(actor.credentialKind==='MACHINE_DELEGATION')return reply.code(403).send({error:'human_review_required'});
      try{return await publication.mutate(actor.topomareUserId,publicationPlace(request),action,request.body);}catch(e){return domainError(e,reply);}
    }));
  server.get('/v1/rockdev/work-feed',async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    reply.header('cache-control','private, no-store');
    const [photo,topo,curate,admin]=await Promise.all((['rockdev.photo.add','rockdev.topo.draw','rockdev.curate','rockdev.admin'] as const).map(key=>allowed(actor.topomareUserId,key)));
    try{return await publication.workFeed(actor.topomareUserId,{photo:photo!,topo:topo!,curate:curate!,admin:admin!},
      input.sharedClimbing?await input.sharedClimbing.editorWorkspace(climbingCredential(request)):undefined);}catch(e){return domainError(e,reply);}
  }));
  server.post('/internal/v1/reviewed-facts/seal',{bodyLimit:8192,onRequest:async(request,reply)=>{
    reply.header('cache-control','no-store');
    if(request.headers.cookie||!tokenMatches(request.headers.authorization,input.catalogEvidenceToken))
      return reply.code(401).send({error:'service_authentication_required'});
  }},async(request,reply)=>{try{return await reviewedFacts.proof(request.body);}catch(e){return domainError(e,reply);}});

  server.post("/internal/v1/catalog-evidence/:proposalId", {
    onRequest: async (request, reply) => {
      if (!tokenMatches(request.headers.authorization, input.catalogEvidenceToken)) {
        return reply.code(401).send({ error: "service_authentication_required" });
      }
    },
  }, async (request, reply) => {
    const params = ProposalParamsSchema.parse(request.params) as { proposalId: string };
    const body = RockdevCatalogEvidenceRequestV1Schema.parse(request.body);
    try {
      return await evidence.load(params.proposalId, body);
    } catch (error) {
      if (!(error instanceof RockdevCatalogEvidenceError)) throw error;
      return reply.code(error.code === "not_found" ? 404 : 409).send({
        error: error.code,
        message: error.message,
      });
    }
  });

  server.post("/internal/v1/photo-replacements/:replacementId/evidence", {
    onRequest: async (request, reply) => {
      if (!tokenMatches(request.headers.authorization,input.catalogEvidenceToken))
        return reply.code(401).send({error:"service_authentication_required"});
    },
  },async(request,reply)=>{
    const {replacementId}=z.object({replacementId:UuidSchema}).strict().parse(request.params);
    try{return await photoReplacements.evidence(replacementId,request.body);}
    catch(error){return domainError(error,reply);}
  });

  {
  server.get('/v4/rockdev/map-preferences',async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    reply.header('cache-control','private, no-store');
    try{return await mapPreferences.read(actor.topomareUserId);}catch(error){return domainError(error,reply);}
  }));
  server.patch('/v4/rockdev/map-preferences',{bodyLimit:2048},async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    reply.header('cache-control','private, no-store');
    try{return await mapPreferences.patch(actor.topomareUserId,request.body);}catch(error){return domainError(error,reply);}
  }));
  server.get('/v1/rockdev/map-appearance',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    reply.header('cache-control','private, no-store');
    try{return await mapAppearance.read();}catch(error){return domainError(error,reply);}
  }));
  server.post('/v1/rockdev/map-appearance',async(request,reply)=>authorized(request,reply,'rockdev.admin',async actor=>{
    reply.header('cache-control','private, no-store');
    try{return await mapAppearance.update(actor.topomareUserId,request.body);}catch(error){return domainError(error,reply);}
  }));
  server.get('/v1/rockdev/grouping-policy',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    try{return input.sharedClimbing?await input.sharedClimbing.groupingPolicy(climbingCredential(request)):await groupingPolicy.read();}catch(error){return domainError(error,reply);}
  }));
  server.post('/v1/rockdev/grouping-policy/preview',async(request,reply)=>authorized(request,reply,'rockdev.admin',async actor=>{
    if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:'spatial_epoch_disabled'});
    try{return input.sharedClimbing?await input.sharedClimbing.previewGrouping(climbingCredential(request),GroupingPreviewRequestSchema.parse(request.body)):
      await groupingPolicy.preview(actor.topomareUserId,request.body);}catch(error){return domainError(error,reply);}
  }));
  server.post('/v1/rockdev/grouping-policy',async(request,reply)=>authorized(request,reply,'rockdev.admin',async actor=>{
    if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:'spatial_epoch_disabled'});
    try{return input.sharedClimbing?await input.sharedClimbing.applyGrouping(climbingCredential(request),GroupingApplySchema.parse(request.body)):
      await groupingPolicy.apply(actor.topomareUserId,request.body);}catch(error){return domainError(error,reply);}
  }));
  server.post('/v4/rockdev/places/grouping',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    try{return await places.reconfigureGroups(actor.topomareUserId,request.body);}catch(error){return domainError(error,reply);}
  }));
  server.get(`/v4/rockdev/places`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        if(climbingPlaces)return await climbingPlaces.page(climbingCredential(request),'TREE',request.query);
        const query = RockdevPlaceTreeQuerySchema.parse(request.query);
        return await places.treeV4(
          actor.topomareUserId,
          {
            maximumDepth: query.maximumDepth,
            includeArchived: query.includeArchived,
            limit: query.limit,
            ...(query.rootPlaceId ? { rootPlaceId: query.rootPlaceId } : {}),
          },
        );
      } catch (error) { return domainError(error, reply); }
    }));
  server.get('/v6/rockdev/places/children',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:'spatial_epoch_disabled'});
      try{
        if(climbingPlaces)return await climbingPlaces.page(climbingCredential(request),'CHILDREN',request.query);return await places.mapChildren(actor.topomareUserId,request.query);}
      catch(error){return domainError(error,reply);}
    }));
  server.get(`/v5/rockdev/places`,async(request,reply)=>
    authorized(request,reply,"rockdev.view",async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:"spatial_epoch_disabled"});
      try{
        if(climbingPlaces)return await climbingPlaces.page(climbingCredential(request),'TREE',request.query);const query=RockdevPlaceTreeQuerySchema.parse(request.query);return await places.tree(actor.topomareUserId,{
        maximumDepth:query.maximumDepth,includeArchived:query.includeArchived,limit:query.limit,
        characteristicFilters:query.characteristicFilters,...(query.rootPlaceId?{rootPlaceId:query.rootPlaceId}:{})});}
      catch(error){return domainError(error,reply);}
    }));

  server.get(`/v4/rockdev/places/inventory`,async(request,reply)=>
    authorized(request,reply,"rockdev.view",async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:"spatial_epoch_disabled"});
      try{if(climbingBrowse)return await climbingInventory(request);return await places.inventory(actor.topomareUserId,request.query);}
      catch(error){return domainError(error,reply);}
    }));
  server.get(`/v5/rockdev/places/inventory`,async(request,reply)=>
    authorized(request,reply,"rockdev.view",async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:"spatial_epoch_disabled"});
      try{
        if(climbingBrowse)return await climbingInventory(request);return await places.inventory(actor.topomareUserId,request.query,true);}
      catch(error){return domainError(error,reply);}
    }));
  server.post('/v4/rockdev/actors/labels',{bodyLimit:8192},async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{
      try{
        if(!actorLabels)return reply.code(503).send({error:'actor_labels_unavailable'});
        const {ids}=RockdevActorLabelsRequestSchema.parse(request.body);
        return RockdevActorLabelsResponseSchema.parse({labels:await actorLabels.lookup(ids)});
      }catch(error){return domainError(error,reply);}
    }));

  for (const [name,mode] of [["children","CHILDREN"],["search","SEARCH"]] as const) {
    server.get(`/v4/rockdev/places/${name}`, async (request, reply) =>
      authorized(request,reply,"rockdev.view",async actor=>{
        if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({error:"spatial_epoch_disabled"});
        try {if(climbingPlaces)return await climbingPlaces.list(climbingCredential(request),mode==='CHILDREN'?'CHILDREN':'INVENTORY',request.query);return await places.browse(actor.topomareUserId,mode,request.query); }
        catch(error) { return domainError(error,reply); }
      }));
  }
  for(const [name,mode] of [["children","CHILDREN"],["search","SEARCH"]] as const){
    server.get(`/v5/rockdev/places/${name}`,async(request,reply)=>
      authorized(request,reply,"rockdev.view",async actor=>{
        if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:"spatial_epoch_disabled"});
        try{if(climbingPlaces)return await climbingPlaces.list(climbingCredential(request),mode==='CHILDREN'?'CHILDREN':'INVENTORY',request.query);return await places.browseV3(actor.topomareUserId,mode,request.query);}
        catch(error){return domainError(error,reply);}
      }));
  }

  server.get(`/v4/rockdev/places/viewport`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        if(climbingPlaces)return await climbingPlaces.page(climbingCredential(request),'VIEWPORT',request.query);
        return await places.viewportV4(
          actor.topomareUserId,
          RockdevPlaceViewportQuerySchema.parse(request.query),
        );
      } catch (error) { return domainError(error, reply); }
    }));
  server.get(`/v5/rockdev/places/viewport`,async(request,reply)=>
    authorized(request,reply,"rockdev.view",async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:"spatial_epoch_disabled"});
      try{
        if(climbingPlaces)return await climbingPlaces.page(climbingCredential(request),'VIEWPORT',request.query);return await places.viewport(actor.topomareUserId,RockdevPlaceViewportQuerySchema.parse(request.query));}
      catch(error){return domainError(error,reply);}
    }));
  server.get(`/v7/rockdev/places/viewport`,async(request,reply)=>
    authorized(request,reply,"rockdev.view",async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:"spatial_epoch_disabled"});
      try{
        if(climbingPlaces)return await climbingPlaces.page(climbingCredential(request),'VIEWPORT',request.query);
        const query=RockdevPlaceViewportQueryV7Schema.parse(request.query);
        const {west,south,east,north,zoom,limit}=query;
        const feed=await places.viewport(actor.topomareUserId,{west,south,east,north,zoom,limit,
          includeArchived:query.archive!=="ACTIVE",includeBusted:shouldIncludeBusted(query.includeBusted,query.stage),characteristicFilters:[]});
        const archived=await browseV2.archivedPlaceIds(feed.places.map(place=>place.placeId));
        const browseMatches=query.q||query.kind||query.stage||query.archive==='ARCHIVED'?await browseV2.matchingMapBrowseIds({q:query.q,
          ...(query.kind?{kind:query.kind}:{}),...(query.stage?{stage:query.stage}:{}),archive:query.archive,
          characteristicFilters:query.characteristicFilters,
          ...(query.includeBusted!==undefined?{includeBusted:query.includeBusted}:{})},feed.places.map(place=>place.placeId)):undefined;
        const matching=await browseV2.matchingMapPlaceIds(feed.places.map(place=>({placeId:place.placeId,kind:place.kind})),
          query.characteristicFilters,query.archive!=="ACTIVE");
        return RockdevPlaceFeedResponseSchema.parse({...feed,truncated:feed.truncated||!!browseMatches?.truncated,
          places:feed.places.filter(place=>matching.has(place.placeId)&&(!browseMatches||browseMatches.ids.has(place.placeId))&&
          (query.archive==="ALL"||query.archive==="ARCHIVED"&&!!browseMatches||archived.has(place.placeId)===(query.archive==="ARCHIVED")))});
      }catch(error){return domainError(error,reply);}
    }));

  server.get(`/v1/rockdev/map-nodes/viewport`,async(request,reply)=>
    authorized(request,reply,"rockdev.view",async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:"spatial_epoch_disabled"});
      try{
        if(climbingPlaces)return await climbingPlaces.page(climbingCredential(request),'VIEWPORT',request.query);
        const query=RockdevMapNodeViewportQuerySchema.parse(request.query);
        const {west,south,east,north,zoom,limit}=query;
        const overview=zoom<=MAP_PLACE_EXPANSION_ZOOMS.REGION&&!query.q&&!query.kind&&!query.stage&&
          query.archive!=="ARCHIVED"&&query.characteristicFilters.length===0;
        const viewportInput={west,south,east,north,zoom,limit,includeArchived:query.archive!=="ACTIVE",
          includeBusted:shouldIncludeBusted(query.includeBusted,query.stage),characteristicFilters:[]};
        const feed=overview?await places.rootRegionViewport(actor.topomareUserId,viewportInput,true):
          await places.mapViewport(actor.topomareUserId,viewportInput);
        const archived=await browseV2.archivedPlaceIds(feed.places.map(place=>place.placeId));
        const browseMatches=query.q||query.kind||query.stage||query.archive==='ARCHIVED'?await browseV2.matchingMapBrowseIds({q:query.q,
          ...(query.kind?{kind:query.kind}:{}),...(query.stage?{stage:query.stage}:{}),archive:query.archive,
          characteristicFilters:query.characteristicFilters,
          ...(query.includeBusted!==undefined?{includeBusted:query.includeBusted}:{})},feed.places.map(place=>place.placeId)):undefined;
        const matching=await browseV2.matchingMapPlaceIds(feed.places.map(place=>({placeId:place.placeId,kind:place.kind})),
          query.characteristicFilters,query.archive!=="ACTIVE");
        const eligible=feed.places.filter(place=>matching.has(place.placeId)&&(!browseMatches||browseMatches.ids.has(place.placeId))&&
          (query.archive==="ALL"||query.archive==="ARCHIVED"&&!!browseMatches||archived.has(place.placeId)===(query.archive==="ARCHIVED")));
        return MapNodeViewportV1Schema.parse({schemaVersion:1,contract:ROCKDEV_MAP_NODES_V1_CONTRACT,
          nodes:buildMapNodesV1(eligible,zoom,{west,south,east,north}).map(contractMapNodeV1),places:eligible,truncated:feed.truncated||!!browseMatches?.truncated});
      }catch(error){return domainError(error,reply);}
    }));

  server.get(`/v4/rockdev/places/parent-candidates`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        if(input.sharedClimbing)return await input.sharedClimbing.parentCandidates(climbingCredential(request),request.query);
        return await places.parentCandidates(
          actor.topomareUserId,
          RockdevParentCandidateQuerySchema.parse(request.query),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.get('/v1/rockdev/places/:placeId/source-maps/:assetId/:sha256', async (request, reply) =>
    authorized(request, reply, "rockdev.view", async () => {
      if(!input.sharedClimbing||!input.sourceMapBytes)return reply.code(404).send({ error: "source_map_unavailable" });
      const params=z.object({placeId:ClimbingRecordIdSchema,assetId:z.string().regex(/^[-_.:A-Za-z0-9]{1,200}$/u),
        sha256:z.string().regex(/^[0-9a-f]{64}$/u)}).strict().safeParse(request.params);
      if(!params.success)return reply.code(400).send({ error: "invalid_request" });
      try {
        // Only a map this place's own record references is served: an area does not serve its sectors' maps.
        const record=await input.sharedClimbing.record(climbingCredential(request),params.data.placeId);
        const media=record.media;
        if(!media.some(m=>['SOURCE_MAP','PHOTO','TOPO'].includes(m.kind)&&m.provider==='CATALOG'&&m.assetId===params.data.assetId&&m.sha256===params.data.sha256))
          return reply.code(404).send({ error: "source_map_unavailable" });
        const bytes=await input.sourceMapBytes(params.data.assetId,params.data.sha256);
        if(!bytes)return reply.code(404).send({ error: "source_map_unavailable" });
        reply.header("cache-control","private, max-age=86400, immutable");
        return reply.type("image/jpeg").send(bytes);
      } catch (error) {
        if(error instanceof SourceMapUnavailableError){reply.header("retry-after","5");return reply.code(503).send({ error: "source_map_unavailable" });}
        return domainError(error, reply);
      }
    }));

  server.get(`/v4/rockdev/places/:placeId`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      reply.header("cache-control", "no-store");
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        if(climbingPlaces)return await climbingPlaces.detail(climbingCredential(request),z.object({placeId:ClimbingRecordIdSchema}).strict().parse(request.params).placeId);
        const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
        return await places.detailV4(actor.topomareUserId, params.placeId);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v5/rockdev/places/:placeId`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      reply.header("cache-control", "no-store");
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        if(climbingPlaces)return await climbingPlaces.detail(climbingCredential(request),z.object({placeId:ClimbingRecordIdSchema}).strict().parse(request.params).placeId);
        const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
        const query = PlaceDetailQuerySchema.parse(request.query);
        // Platform authorizes the established v5 route. The explicit contract
        // selector keeps hierarchy details additive without bypassing that boundary.
        return query.detailContract === "6"
          ? await places.detailV6(actor.topomareUserId, params.placeId)
          : await places.detail(actor.topomareUserId, params.placeId);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v4/rockdev/places/:placeId/mergin-commands`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      reply.header("cache-control", "no-store");
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
        return await placeCommands.list(actor.topomareUserId, params.placeId, RockdevPlaceMerginCommandListQuerySchema.parse(request.query));
      } catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v4/rockdev/places/:placeId/mergin-commands/:commandId`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      reply.header("cache-control", "no-store");
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const params = PlaceCommandParamsSchema.parse(request.params);
        return await placeCommands.get(actor.topomareUserId, params.placeId, params.commandId);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v4/rockdev/places/regions`, async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        const result = await places.createRegion(
          actor.topomareUserId,
          RockdevRegionCreateV2RequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v4/rockdev/places/point-proposals`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        if(climbingPlaces)return await climbingPlaces.create(climbingCredential(request),actor.topomareUserId,request.body,true);
        const proposal=RockdevPointPlaceProposalRequestSchema.parse(request.body);
        const result = await places.createPointProposal(actor.topomareUserId,proposal);
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v3/rockdev/place-geometry-previews`, async (request, reply) =>
    authorized(request, reply, "rockdev.location.create", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        // Platform's catalogue has no search-area-radius operation, so a dedicated
        // PATCH is rejected before this service runs. This route is already
        // authorized for rockdev.location.create.
        const record = request.body;
        if (record !== null && typeof record === "object" && "operation" in record &&
          (record as {operation?: unknown}).operation === "SEARCH_AREA_RADIUS") {
          const body = (climbingPlaces?RockdevSearchAreaRadiusCommitSchema.extend({placeId:ClimbingRecordIdSchema}):RockdevSearchAreaRadiusCommitSchema).parse(record);
          if(climbingPlaces)return await climbingPlaces.radius(climbingCredential(request),body.placeId,{
            mutationId:body.mutationId,expectedAggregateRevision:body.expectedAggregateRevision,
            expectedGeometryRevision:body.expectedGeometryRevision,radiusMetres:body.radiusMetres});
          const result = await places.updateSearchAreaRadius(actor.topomareUserId, body.placeId, {
            mutationId: body.mutationId,
            expectedAggregateRevision: body.expectedAggregateRevision,
            expectedGeometryRevision: body.expectedGeometryRevision,
            radiusMetres: body.radiusMetres,
          });
          return reply.code(result.replayed ? 200 : 201).send(result);
        }
        return reply.code(201).send(await places.previewContainer(
          actor.topomareUserId,
          RockdevContainerGeometryPreviewRequestSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v3/rockdev/place-geometry-previews/:previewId/confirmations`, async (request, reply) =>
    authorized(request, reply, "rockdev.location.create", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PreviewParamsSchema.parse(request.params) as { previewId: string };
      const body = RockdevGeometryPreviewConfirmationRequestSchema.parse(request.body);
      if (body.previewId !== params.previewId) {
        return reply.code(400).send({ error: "preview_id_mismatch" });
      }
      try {
        const result = await places.confirmContainer(actor.topomareUserId, body);
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v4/rockdev/places/:parentPlaceId/boulders`, async (request, reply) =>
    authorized(request, reply, "rockdev.boulder.add", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      if(climbingPlaces){try{
        const {parentPlaceId}=z.object({parentPlaceId:ClimbingRecordIdSchema}).strict().parse(request.params);
        if((request.body as {parentPlaceId?:unknown})?.parentPlaceId!==parentPlaceId)return reply.code(400).send({error:'parent_place_id_mismatch'});
        return await climbingPlaces.create(climbingCredential(request),actor.topomareUserId,request.body);
      }catch(error){return domainError(error,reply);}}
      const params = ParentPlaceParamsSchema.parse(request.params) as { parentPlaceId: string };
      const body = RockdevBoulderCreateV3RequestSchema.parse(request.body);
      if (body.parentPlaceId !== params.parentPlaceId) {
        return reply.code(400).send({ error: "parent_place_id_mismatch" });
      }
      try {
        const result = await places.createBoulder(actor.topomareUserId, body);
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v4/rockdev/places/:placeId/position`, async (request, reply) =>
    authorized(request, reply, "rockdev.boulder.add", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      if(climbingPlaces){try{return await climbingPlaces.position(climbingCredential(request),
        z.object({placeId:ClimbingRecordIdSchema}).strict().parse(request.params).placeId,request.body);}catch(error){return domainError(error,reply);}}
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const result = await places.positionBoulder(
          actor.topomareUserId,
          params.placeId,
          RockdevBoulderPositionRequestSchema.parse(request.body),
        );
        return reply.code("command" in result ? 202 : result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.patch(`/v4/rockdev/places/:placeId/search-area-radius`, async (request, reply) =>
    authorized(request, reply, "rockdev.location.create", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      if(climbingPlaces){try{return await climbingPlaces.radius(climbingCredential(request),
        z.object({placeId:ClimbingRecordIdSchema}).strict().parse(request.params).placeId,request.body);}catch(error){return domainError(error,reply);}}
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const result = await places.updateSearchAreaRadius(
          actor.topomareUserId,
          params.placeId,
          RockdevSearchAreaRadiusRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.patch(`/v4/rockdev/places/:placeId/geometry`, async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      if(climbingPlaces){try{return await climbingPlaces.geometry(climbingCredential(request),
        z.object({placeId:ClimbingRecordIdSchema}).strict().parse(request.params).placeId,request.body);}catch(error){return domainError(error,reply);}}
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const result = await places.updateGeometry(
          actor.topomareUserId,
          params.placeId,
          RockdevPlaceGeometryUpdateRequestSchema.parse(request.body),
        );
        return reply.code("command" in result ? 202 : result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v4/rockdev/places/:placeId/transitions`, async (request, reply) =>
    authorized(request, reply, "rockdev.location.transition", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      if(climbingPlaces){try{return await climbingPlaces.stage(climbingCredential(request),
        z.object({placeId:ClimbingRecordIdSchema}).strict().parse(request.params).placeId,request.body);}catch(error){return domainError(error,reply);}}
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const result = await places.transition(
          actor.topomareUserId,
          params.placeId,
          RockdevPlaceTransitionV2RequestSchema.parse(request.body),
        );
        return reply.code("command" in result ? 202 : result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.patch(`/v4/rockdev/places/:placeId/name`, retiredFieldMutation);

  server.delete(`/v4/rockdev/places/:placeId`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      if(climbingPlaces){try{return await climbingPlaces.archive(climbingCredential(request),
        z.object({placeId:ClimbingRecordIdSchema}).strict().parse(request.params).placeId,request.body);}catch(error){return domainError(error,reply);}}
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        return await places.delete(
          actor.topomareUserId,
          params.placeId,
          RockdevPlaceDeleteRequestSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v4/rockdev/places/:placeId/media`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const current=await photos.listPlaceMedia(actor.topomareUserId,params.placeId,{});
        return RockdevPlaceMediaResponseV2Schema.parse({...current,schemaVersion:2,contract:"topomare.rockdev.place-media.v2",
          boulders:current.boulders.map(boulder=>({id:boulder.id,parentPlaceId:boulder.parentPlaceId,name:boulder.name,
            ...(boulder.notes?{notes:boulder.notes}:{}),source:boulder.source,createdAt:boulder.createdAt,photos:boulder.photos}))});
      }
      catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v5/rockdev/places/:placeId/media`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      const params=PlaceParamsSchema.parse(request.params) as {placeId:string};
      try{return await photos.listPlaceMedia(actor.topomareUserId,params.placeId,
        RockdevPlaceMediaQueryV3Schema.parse(request.query));}
      catch(error){return domainError(error,reply);}
    }));

  server.get(`/v6/rockdev/places/:placeId/media`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      const params=PlaceParamsSchema.parse(request.params) as {placeId:string};
      try{return await topoWorkflows.listPlaceMedia(actor.topomareUserId,params.placeId,
        RockdevPlaceMediaQueryV4Schema.parse(request.query));}
      catch(error){return domainError(error,reply);}
    }));

  const photoOrders=new BoulderPhotoOrderService(input.pool,input.access,nativeClimbing);
  server.get('/v1/rockdev/boulders/:boulderId/photo-order',async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    const {boulderId}=z.object({boulderId:UuidSchema}).strict().parse(request.params);
    try{return await photoOrders.read(actor.topomareUserId,boulderId);}catch(error){return domainError(error,reply);}
  }));
  server.put('/v1/rockdev/boulders/:boulderId/photo-order',async(request,reply)=>authorized(request,reply,'rockdev.topo.draw',async actor=>{
    const {boulderId}=z.object({boulderId:UuidSchema}).strict().parse(request.params);
    try{return await photoOrders.reorder(actor.topomareUserId,boulderId,request.body);}catch(error){return domainError(error,reply);}
  }));
  server.get('/v7/rockdev/places/:placeId/media',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:'spatial_epoch_disabled'});
      const {placeId}=PlaceParamsSchema.parse(request.params) as {placeId:string};
      try{return await withProblemVariants(input.pool,await topoWorkflows.listPlaceMedia(actor.topomareUserId,placeId,RockdevPlaceMediaQueryV4Schema.parse(request.query),5));}
      catch(error){return domainError(error,reply);}
    }));

  server.get(`/v4/rockdev/places/:placeId/field-projections`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try { return await fieldProjections.list(actor.topomareUserId, params.placeId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v4/rockdev/places/:placeId/field-projections/retries`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const result = await fieldProjections.retry(
          actor.topomareUserId,
          params.placeId,
          RockdevFieldProjectionRetryRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  }

  server.post("/v4/rockdev/places/boulders", async (request,reply)=>
    authorized(request,reply,"rockdev.boulder.add",async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:"spatial_epoch_disabled"});
      try {
        if(climbingPlaces)return await climbingPlaces.create(climbingCredential(request),actor.topomareUserId,request.body);
        const result=await places.createBoulder(actor.topomareUserId,RockdevBoulderCreateV3RequestSchema.parse(request.body));
        return reply.code(result.replayed?200:201).send(result);
      } catch(error){return domainError(error,reply);}
    }));

  for(const action of ['readiness','history'] as const)server.get(`/v4/rockdev/places/:placeId/catalog-${action}`,
    async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:'spatial_epoch_disabled'});
      const {placeId}=z.object({placeId:UuidSchema}).strict().parse(request.params);
      try{return await promotions[action](actor.topomareUserId,placeId);}catch(error){return domainError(error,reply);}
    }));

  for(const action of ['readiness','history'] as const)server.get(`/v5/rockdev/places/:placeId/catalog-${action}`,
    async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
      if(!input.featureFlags?.spatialEpoch||!input.featureFlags?.offlineSyncV10)return reply.code(503).send({error:'shared_approach_publication_disabled'});
      const {placeId}=z.object({placeId:UuidSchema}).strict().parse(request.params);
      try {
        if(action==='history')return await promotions.history(actor.topomareUserId,placeId,5);
        const {scope}=z.object({scope:z.enum(['ALL','APPROACHES']).default('ALL')}).strict().parse(request.query);
        return await promotions.readiness(actor.topomareUserId,placeId,scope,5);
      }catch(error){return domainError(error,reply);}
    }));
  server.post('/v5/rockdev/place-promotion-snapshots',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    if(!input.featureFlags?.spatialEpoch||!input.featureFlags?.offlineSyncV10)return reply.code(503).send({error:'shared_approach_publication_disabled'});
    RockdevPlacePromotionV5RequestSchema.parse(request.body);
    return reply.code(409).send({error:'upgrade_required',message:'Entry-point publication is read-only; upgrade to Rockdev promotion v6.'});
  }));
  server.get('/v5/rockdev/place-promotion-snapshots/:snapshotId',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    if(!input.featureFlags?.spatialEpoch||!input.featureFlags?.offlineSyncV10)return reply.code(503).send({error:'shared_approach_publication_disabled'});
    const {snapshotId}=z.object({snapshotId:UuidSchema}).strict().parse(request.params);
    try{return await promotions.readPlaceSnapshot(actor.topomareUserId,snapshotId,5);}catch(error){return domainError(error,reply);}
  }));
  server.post('/v5/rockdev/place-promotion-snapshots/:snapshotId/catalog-bindings',async(request,reply)=>authorized(request,reply,'rockdev.curate',async(actor,credential)=>{
    if(!input.featureFlags?.spatialEpoch||!input.featureFlags?.offlineSyncV10)return reply.code(503).send({error:'shared_approach_publication_disabled'});
    const {snapshotId}=z.object({snapshotId:UuidSchema}).strict().parse(request.params);
    try{return await catalogBindings.reconcile(actor.topomareUserId,snapshotId,RockdevCatalogBindingsRequestSchema.parse(request.body),rockdbCredential(credential));}
    catch(error){return domainError(error,reply);}
  }));
  server.post('/v5/rockdev/place-promotion-snapshots/:snapshotId/catalog-submission',async(request,reply)=>authorized(request,reply,'rockdev.curate',async(actor,credential)=>{
    if(!input.featureFlags?.spatialEpoch||!input.featureFlags?.offlineSyncV10)return reply.code(503).send({error:'shared_approach_publication_disabled'});
    const {snapshotId}=z.object({snapshotId:UuidSchema}).strict().parse(request.params);
    try{const result=await promotions.submitPlaceSnapshot(actor.topomareUserId,snapshotId,
      RockdevPlacePromotionSubmitRequestSchema.parse(request.body),rockdbCredential(credential),5);
      return reply.code(result.replayed?200:201).send(result);
    }catch(error){return domainError(error,reply);}
  }));

  for(const action of ['readiness','history'] as const)server.get(`/v6/rockdev/places/:placeId/catalog-${action}`,
    async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
      if(!input.featureFlags?.spatialEpoch||!input.featureFlags?.offlineSyncV10)return reply.code(503).send({error:'entry_free_approach_publication_disabled'});
      const {placeId}=z.object({placeId:UuidSchema}).strict().parse(request.params);
      try{
        if(action==='history')return await promotions.history(actor.topomareUserId,placeId,6);
        const {scope}=z.object({scope:z.enum(['ALL','APPROACHES']).default('ALL')}).strict().parse(request.query);
        return await promotions.readiness(actor.topomareUserId,placeId,scope,6);
      }catch(error){return domainError(error,reply);}
    }));
  server.post('/v6/rockdev/place-promotion-snapshots',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    if(!input.featureFlags?.spatialEpoch||!input.featureFlags?.offlineSyncV10)return reply.code(503).send({error:'entry_free_approach_publication_disabled'});
    try{return reply.code(201).send(await promotions.createPlaceSnapshot(actor.topomareUserId,RockdevPlacePromotionV6RequestSchema.parse(request.body),6));}
    catch(error){return domainError(error,reply);}
  }));
  server.get('/v6/rockdev/place-promotion-snapshots/:snapshotId',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    if(!input.featureFlags?.spatialEpoch||!input.featureFlags?.offlineSyncV10)return reply.code(503).send({error:'entry_free_approach_publication_disabled'});
    const {snapshotId}=z.object({snapshotId:UuidSchema}).strict().parse(request.params);
    try{return await promotions.readPlaceSnapshot(actor.topomareUserId,snapshotId,6);}catch(error){return domainError(error,reply);}
  }));
  server.post('/v6/rockdev/place-promotion-snapshots/:snapshotId/catalog-bindings',async(request,reply)=>authorized(request,reply,'rockdev.curate',async(actor,credential)=>{
    if(!input.featureFlags?.spatialEpoch||!input.featureFlags?.offlineSyncV10)return reply.code(503).send({error:'entry_free_approach_publication_disabled'});
    const {snapshotId}=z.object({snapshotId:UuidSchema}).strict().parse(request.params);
    try{return await catalogBindings.reconcile(actor.topomareUserId,snapshotId,RockdevCatalogBindingsRequestSchema.parse(request.body),rockdbCredential(credential));}
    catch(error){return domainError(error,reply);}
  }));
  server.post('/v6/rockdev/place-promotion-snapshots/:snapshotId/catalog-submission',async(request,reply)=>authorized(request,reply,'rockdev.curate',async(actor,credential)=>{
    if(!input.featureFlags?.spatialEpoch||!input.featureFlags?.offlineSyncV10)return reply.code(503).send({error:'entry_free_approach_publication_disabled'});
    const {snapshotId}=z.object({snapshotId:UuidSchema}).strict().parse(request.params);
    try{const result=await promotions.submitPlaceSnapshot(actor.topomareUserId,snapshotId,
      RockdevPlacePromotionSubmitRequestSchema.parse(request.body),rockdbCredential(credential),6);
      return reply.code(result.replayed?200:201).send(result);
    }catch(error){return domainError(error,reply);}
  }));

  {
  server.post(`/v3/rockdev/place-promotion-snapshots`, async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        return reply.code(201).send(await promotions.createPlaceSnapshot(
          actor.topomareUserId,
          RockdevPlacePromotionV2RequestSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v3/rockdev/place-promotion-snapshots/:snapshotId`, async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = SnapshotParamsSchema.parse(request.params) as { snapshotId: string };
      try { return await promotions.readPlaceSnapshot(actor.topomareUserId, params.snapshotId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v3/rockdev/place-promotion-snapshots/:snapshotId/catalog-submission`, async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor, credential) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = SnapshotParamsSchema.parse(request.params) as { snapshotId: string };
      try {
        const result = await promotions.submitPlaceSnapshot(
          actor.topomareUserId,
          params.snapshotId,
          RockdevPlacePromotionSubmitRequestSchema.parse(request.body),
          rockdbCredential(credential),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));






  }

  server.get("/v5/rockdev/offline/workspace", retiredWorkspaceRead);
  server.get("/v5/rockdev/offline/field-project", retiredWorkspaceRead);

  server.post("/v5/rockdev/offline/batches", retiredFieldMutation);
  server.put("/v5/rockdev/offline/batches/:batchId/objects/:objectId", retiredFieldMutation);



  server.get("/v5/rockdev/offline/batches/:batchId", retiredFieldMutation);

  server.get("/v6/rockdev/offline/workspace", retiredWorkspaceRead);
  server.get("/v6/rockdev/offline/field-project", retiredWorkspaceRead);

  server.post("/v6/rockdev/offline/batches", retiredFieldMutation);
  server.put("/v6/rockdev/offline/batches/:batchId/objects/:objectId", retiredFieldMutation);

  server.get("/v6/rockdev/offline/batches/:batchId",retiredFieldMutation);

  server.get("/v7/rockdev/offline/workspace",retiredWorkspaceRead);
  server.get("/v7/rockdev/offline/field-project",retiredWorkspaceRead);

  server.post("/v7/rockdev/offline/batches", retiredFieldMutation);
  server.put("/v7/rockdev/offline/batches/:batchId/objects/:objectId", retiredFieldMutation);

  server.get("/v7/rockdev/offline/batches/:batchId",retiredFieldMutation);



  const retiredAssignmentProtocol = async (_request: unknown, reply: FastifyReply) => reply.code(410).send({
    error:"assignment_protocol_retired",minimumWorkspaceVersion:11,minimumSyncVersion:8,
    assignmentDataPurged:true,
  });
  server.all("/v2/rockdev/place-field-assignments", retiredAssignmentProtocol);
  server.all("/v2/rockdev/place-field-assignments/*", retiredAssignmentProtocol);

  const CollaborationTargetParams = z.object({recordKind:z.enum(["PLACE","PROBLEM"]),
    recordId:UuidSchema,fieldKey:z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/u)}).strict();
  const collaborationPermission = (kind:"PLACE"|"PROBLEM") =>
    kind==="PROBLEM"?"rockdev.topo.draw" as const:"rockdev.location.transition" as const;
  server.get("/v11/rockdev/collaboration/:recordKind/:recordId/:fieldKey",async(request,reply)=>{
    const target=CollaborationTargetParams.parse(request.params);
    return authorized(request,reply,"rockdev.view",async(_actor,credential)=>{
      try{return await collaboration.read(target,Buffer.from(JSON.stringify(credential)).toString('base64url'));}catch(error){return domainError(error,reply);}
    });
  });
  server.post("/v11/rockdev/collaboration/:recordKind/:recordId/:fieldKey/lease",async(request,reply)=>{
    const target=CollaborationTargetParams.parse(request.params);
    return authorized(request,reply,collaborationPermission(target.recordKind),async(actor,credential)=>{
      if(credential.kind!=="BROWSER_SESSION")return reply.code(403).send({error:"browser_session_required"});
      try{return await collaboration.acquire(actor.topomareUserId,target,request.body??{},Buffer.from(JSON.stringify(credential)).toString('base64url'));}
      catch(error){return domainError(error,reply);}
    });
  });
  server.delete("/v11/rockdev/collaboration/:recordKind/:recordId/:fieldKey/lease/:leaseId",async(request,reply)=>{
    const {leaseId,...target}=CollaborationTargetParams.extend({leaseId:UuidSchema}).parse(request.params);
    return authorized(request,reply,collaborationPermission(target.recordKind),async(actor,credential)=>{
      if(credential.kind!=="BROWSER_SESSION")return reply.code(403).send({error:"browser_session_required"});
      try{return await collaboration.release(actor.topomareUserId,target,leaseId);}
      catch(error){return domainError(error,reply);}
    });
  });
  server.patch("/v11/rockdev/collaboration/:recordKind/:recordId/:fieldKey",async(request,reply)=>{
    const target=CollaborationTargetParams.parse(request.params);
    return authorized(request,reply,collaborationPermission(target.recordKind),async(actor,credential)=>{
      if(credential.kind!=="BROWSER_SESSION")return reply.code(403).send({error:"browser_session_required"});
      try{return await collaboration.mutate(actor.topomareUserId,target,request.body,Buffer.from(JSON.stringify(credential)).toString('base64url'));}
      catch(error){return domainError(error,reply);}
    });
  });
  server.get("/v11/rockdev/places/:placeId/collaboration",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async(actor)=>{
      const {placeId}=PlaceParamsSchema.parse(request.params) as {placeId:string};
      try{if(nativeClimbing)await nativeClimbing.record(actor.topomareUserId,placeId);else await places.detail(actor.topomareUserId,placeId);return await collaboration.snapshot(placeId);}
      catch(error){return domainError(error,reply);}
    }));
  server.get("/v11/rockdev/places/:placeId/events",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async(actor,credential)=>{
      if(credential.kind!=="BROWSER_SESSION")return reply.code(403).send({error:"browser_session_required"});
      const {placeId}=PlaceParamsSchema.parse(request.params) as {placeId:string};
      const query=z.object({after:z.coerce.number().int().nonnegative().safe().optional()}).strict().parse(request.query);
      const header=request.headers["last-event-id"];
      const after=header&&typeof header==="string"?Number(header):query.after??0;
      if(!Number.isSafeInteger(after)||after<0)return reply.code(400).send({error:"invalid_event_cursor"});
      try{if(nativeClimbing)await nativeClimbing.record(actor.topomareUserId,placeId);else await places.detail(actor.topomareUserId,placeId);}
      catch(error){return domainError(error,reply);}
      const presenceId=randomUUID();
      try{await collaboration.joinPresence(placeId,actor.topomareUserId,presenceId);}
      catch(error){return domainError(error,reply);}
      reply.hijack();
      reply.raw.writeHead(200,{"content-type":"text/event-stream; charset=utf-8",
        "cache-control":"no-store","connection":"keep-alive","x-accel-buffering":"no"});
      let cursor=after,closed=false,busy=false,lastPresenceRenewal=Date.now();
      const send=(kind:string,data:unknown,id?:number)=>{
        if(!closed)reply.raw.write(`${id===undefined?"":`id: ${id}\n`}event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      const poll=async()=>{
        if(closed||busy)return;
        busy=true;
        try{
          if(Date.now()-lastPresenceRenewal>=15_000){
            if(nativeClimbing)await nativeClimbing.record(actor.topomareUserId,placeId);
            if(!await collaboration.touchPresence(placeId,presenceId)){
              send("refresh_required",{reason:"presence_expired"});close();return;
            }
            lastPresenceRenewal=Date.now();
          }
          const events=await collaboration.events(placeId,cursor);
          if(events.length>500||(events.length&&Number(events[0]!.sequence)!==cursor+1)){
            send("refresh_required",{reason:"replay_unavailable"});close();return;
          }
          for(const event of events){cursor=Number(event.sequence);send("change",event,cursor);}
          if(events.length===0){
            if(cursor!==await collaboration.latestSequence(placeId)){
              send("refresh_required",{reason:"replay_unavailable"});close();return;
            }
            send("heartbeat",{cursor});
          }
        }catch{send("refresh_required",{reason:"stream_unavailable"});close();}
        finally{busy=false;}
      };
      const interval=setInterval(()=>void poll(),2_000);
      const reauthorize=setTimeout(()=>{send("reauthorize",{cursor});close();},55_000);
      const close=()=>{if(closed)return;closed=true;clearInterval(interval);clearTimeout(reauthorize);
        void collaboration.leavePresence(presenceId).catch(()=>undefined);reply.raw.end();};
      request.raw.on("close",close);
      void poll();
      return reply;
    }));

  server.get("/v8/rockdev/offline/workspace",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async(actor)=>{
      try{return await offline.nationalWorkspaceManifestV11(actor.topomareUserId);}
      catch(error){return domainError(error,reply);}
    }));
  server.get("/v12/rockdev/offline/workspace",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async(actor)=>{
      if(input.featureFlags?.offlineSyncV9!==true)return reply.code(503).send({error:"offline_sync_v9_disabled"});
      if(actor.credentialKind!=="BROWSER_SESSION")return reply.code(403).send({error:"browser_session_required"});
      try{return await offline.nationalWorkspaceManifestV12(actor.topomareUserId);}
      catch(error){return domainError(error,reply);}
    }));
  server.get('/v13/rockdev/offline/workspace',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{
      if(input.featureFlags?.offlineSyncV10!==true)return reply.code(503).send({error:'offline_sync_v10_disabled'});
      if(actor.credentialKind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
      try{return await offline.nationalWorkspaceManifestV13(actor.topomareUserId,sharedApproaches);}
      catch(error){return domainError(error,reply);}
    }));
  const osmId=(request:{params:unknown})=>z.object({id:UuidSchema}).strict().parse(request.params).id;
  const osmAction=(work:()=>Promise<unknown>,reply:import('fastify').FastifyReply)=>work().then(osmPublicPayload).catch(e=>reply.code(e instanceof z.ZodError?400:409).send({error:'osm_action_failed',message:e instanceof Error?e.message:'OSM contribution could not be completed.'}));
  server.get('/v1/rockdev/path-network',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>osmAction(()=>pathNetwork.list(request.query),reply)));
  server.get('/v1/rockdev/path-network/osm-nearby',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>osmAction(()=>pathNetwork.nearbyOsm(request.query),reply)));
  server.get('/v1/rockdev/path-network/:id',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>osmAction(()=>pathNetwork.get(osmId(request)),reply)));
  server.post('/v1/rockdev/path-network/edits',{bodyLimit:8_388_608},async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>osmAction(()=>pathNetwork.edit(actor.topomareUserId,request.body),reply)));
  server.post('/v1/rockdev/path-network/import-osm',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>osmAction(()=>pathNetwork.importOsm(actor.topomareUserId,request.body),reply)));
  // v2 contributions are path bundles or edits of existing OSM objects; one identity space, dispatched by record.
  const contribution=async(id:string)=>await osmEdits.owns(id)?osmEdits:osmPathBundles;
  server.get('/v3/rockdev/osm/contributions',async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>osmAction(()=>listOsmContributions(input.pool,osmContributions.client.origin,actor.topomareUserId,request.query),reply)));
  server.get('/v3/rockdev/osm/objects/:type/:id',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>osmAction(()=>{
    const {type,id}=z.object({type:z.enum(['node','way']),id:z.coerce.number().int().positive().safe()}).strict().parse(request.params);return osmEdits.inspect(type,id);},reply)));
  server.get('/v2/rockdev/osm/contributions',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>osmAction(()=>osmPathBundles.list(),reply)));
  server.get('/v2/rockdev/osm/contributions/:id',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>osmAction(async()=>(await contribution(osmId(request))).get(osmId(request)),reply)));
  server.post('/v2/rockdev/osm/contributions',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>osmAction(async()=>{
    if(request.body&&typeof request.body==='object'&&'element' in request.body){const edit=OsmEditRequestSchema.parse(request.body);
      // Deleting an OSM object is a curator decision, not an ordinary edit.
      if(edit.kind==='DELETE'&&!(await input.access.check({userId:actor.topomareUserId,applicationKey:'rockdev',permissionKey:'rockdev.osm.review'}))?.allowed)throw Error('Only OSM curators can propose deleting an OSM object.');
      return osmEdits.propose(actor.topomareUserId,edit);}
    return osmPathBundles.propose(actor.topomareUserId,request.body);},reply)));
  server.post('/v2/rockdev/osm/contributions/:id/prepare',async(request,reply)=>authorized(request,reply,'rockdev.osm.review',async actor=>osmAction(async()=>(await contribution(osmId(request))).prepare(actor.topomareUserId,osmId(request),request.body),reply)));
  server.post('/v2/rockdev/osm/contributions/:id/approve',async(request,reply)=>authorized(request,reply,'rockdev.osm.review',async actor=>osmAction(async()=>{
    const b=z.object({expectedRevision:z.number().int().positive(),approvalSha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(request.body);
    return (await contribution(osmId(request))).approve(actor.topomareUserId,osmId(request),b.expectedRevision,b.approvalSha256);
  },reply)));
  server.post('/v2/rockdev/osm/contributions/:id/request-changes',async(request,reply)=>authorized(request,reply,'rockdev.osm.review',async actor=>osmAction(async()=>{
    const b=z.object({expectedRevision:z.number().int().positive(),message:z.string().min(1).max(2000)}).strict().parse(request.body);
    return (await contribution(osmId(request))).requestChanges(actor.topomareUserId,osmId(request),b.expectedRevision,b.message);
  },reply)));
  for(const action of ['publish','reconcile'] as const)server.post('/v2/rockdev/osm/contributions/:id/'+action,async(request,reply)=>authorized(request,reply,'rockdev.osm.publish',async(actor,credential)=>osmAction(async()=>{
    if(!input.platformOsm)throw Error('OSM account service is not configured.');
    const b=z.object({expectedRevision:z.number().int().positive(),approvalSha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(request.body);
    const lease=parseSharedOsmLease(await input.platformOsm.call('lease',osmAuthorization('POST',request.url.split('?')[0]!,credential),{approvalSha256:b.approvalSha256}));
    return (await contribution(osmId(request)))[action](actor.topomareUserId,osmId(request),b.expectedRevision,b.approvalSha256,lease);
  },reply)));
  server.get('/v1/rockdev/path-segments',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>osmAction(()=>osmContributions.segments(),reply)));
  server.get('/v1/rockdev/path-segments/:id',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>osmAction(()=>osmContributions.segment(osmId(request)),reply)));
  server.post('/v1/rockdev/path-segments/:id/evidence',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>osmAction(()=>osmContributions.evidence(actor.topomareUserId,osmId(request),request.body),reply)));
  server.get('/v1/rockdev/osm/capabilities',async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    const [review,publish]=await Promise.all(['rockdev.osm.review','rockdev.osm.publish'].map(permissionKey=>input.access.check({userId:actor.topomareUserId,applicationKey:'rockdev',permissionKey})));
    return {canReview:review?.allowed===true,canPublish:publish?.allowed===true,publishingEnabled:osmContributions.publishingEnabled,origin:osmContributions.client.origin};
  }));
  server.get('/v1/rockdev/osm/candidates',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>osmAction(()=>osmContributions.list(),reply)));
  server.post('/v1/rockdev/osm/candidates',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>osmAction(async()=>{
    const body=z.discriminatedUnion('kind',[z.object({kind:z.literal('PATH'),segmentId:UuidSchema,revision:z.number().int().positive()}).strict(),
      z.object({kind:z.literal('POINT'),feature:OsmFeatureSchema,subject:OsmSubjectSchema.optional()}).strict()]).parse(request.body);
    if(body.kind==='PATH')return osmContributions.proposeSegment(actor.topomareUserId,body.segmentId,body.revision);
    if(body.feature.preset==='PATH'||!body.feature.featureKey.startsWith('point:'))throw Error('Choose a surveyed point feature.');
    return osmContributions.propose(actor.topomareUserId,{...body.feature,metadata:{...body.feature.metadata,evidence:{...body.feature.metadata.evidence,observerUserId:actor.topomareUserId}}},body.subject);
  },reply)));
  server.post('/v1/rockdev/osm/candidates/:id/prepare',async(request,reply)=>authorized(request,reply,'rockdev.osm.review',async actor=>osmAction(()=>osmContributions.prepare(actor.topomareUserId,osmId(request),request.body),reply)));
  server.post('/v1/rockdev/osm/candidates/:id/approve',async(request,reply)=>authorized(request,reply,'rockdev.osm.review',async actor=>osmAction(()=>{
    const body=z.object({expectedRevision:z.number().int().positive(),approvalSha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(request.body);
    return osmContributions.approve(actor.topomareUserId,osmId(request),body.expectedRevision,body.approvalSha256);
  },reply)));
  server.post('/v1/rockdev/osm/candidates/:id/request-changes',async(request,reply)=>authorized(request,reply,'rockdev.osm.review',async actor=>osmAction(()=>{
    const body=z.object({expectedRevision:z.number().int().positive(),message:z.string().max(2000)}).strict().parse(request.body);
    return osmContributions.requestChanges(actor.topomareUserId,osmId(request),body.expectedRevision,body.message);
  },reply)));
  for(const action of ['publish','reconcile'] as const)server.post('/v1/rockdev/osm/candidates/:id/'+action,async(request,reply)=>authorized(request,reply,'rockdev.osm.publish',async(actor,credential)=>osmAction(async()=>{
    if(!input.platformOsm)throw Error('OSM account service is not configured.');
    const body=z.object({expectedRevision:z.number().int().positive(),approvalSha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(request.body),id=osmId(request);
    const lease=parseSharedOsmLease(await input.platformOsm.call('lease',osmAuthorization('POST',request.url.split('?')[0]!,credential),{approvalSha256:body.approvalSha256}));
    return osmContributions[action](actor.topomareUserId,id,body.expectedRevision,body.approvalSha256,lease);
  },reply)));
  for(const [method,path,action] of [['GET','/account','status'],['POST','/connect','start'],['POST','/callback','finish'],['DELETE','/account','disconnect']] as const)
    server.route({method,url:'/v1/rockdev/osm'+path,handler:async(request,reply)=>authorized(request,reply,'rockdev.osm.publish',async(_actor,credential)=>osmAction(async()=>{
      if(action!=='status')return reply.code(409).send({error:'osm_shared_account_managed',message:'RockDev uses a shared OSM account managed by Platform.'});
      if(!input.platformOsm)throw Error('OSM account service is not configured.');
      return parseSharedOsmStatus(await input.platformOsm.call(action,osmAuthorization(method,request.url.split('?')[0]!,credential),request.body??{}));
    },reply))});
  server.get('/v1/rockdev/osm/candidates/:id/upstream',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>osmAction(()=>osmContributions.upstream(osmId(request)),reply)));
  server.get('/v1/rockdev/osm/sources',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    return (await input.pool.query(`SELECT DISTINCT ON(source_id,edition) source_id AS "sourceId",edition,revision::int,permission,permission_reference AS "permissionReference" FROM rockdev.osm_sources ORDER BY source_id,edition,revision DESC LIMIT 256`)).rows;
  }));
  server.post('/v1/rockdev/osm/sources',async(request,reply)=>authorized(request,reply,'rockdev.osm.review',async actor=>osmAction(async()=>{
    const body=z.object({sourceId:z.string().min(1).max(240),edition:z.string().min(1).max(240),expectedRevision:z.number().int().nonnegative(),permission:z.enum(['ALLOWED','UNKNOWN','BLOCKED']),permissionReference:z.string().trim().min(10).max(2000)}).strict().parse(request.body);
    if(/google/i.test(body.sourceId)&&body.permission!=='BLOCKED')throw Error('Google sources cannot be approved for OSM.');
    const db=await input.pool.connect();try{await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['osm-source:'+body.sourceId+':'+body.edition]);
      const current=(await db.query<{revision:string}>('SELECT revision::text FROM rockdev.osm_sources WHERE source_id=$1 AND edition=$2 ORDER BY revision DESC LIMIT 1',[body.sourceId,body.edition])).rows[0];
      if(Number(current?.revision??0)!==body.expectedRevision)throw Error('This source review changed. Refresh before saving.');
      await db.query('INSERT INTO rockdev.osm_sources(source_id,edition,revision,permission,permission_reference,actor_user_id) VALUES($1,$2,$3,$4,$5,$6)',[body.sourceId,body.edition,body.expectedRevision+1,body.permission,body.permissionReference,actor.topomareUserId]);await db.query('COMMIT');return {revision:body.expectedRevision+1};
    }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  },reply)));

  for(const trailVersion of [1,2,3]){
  server.get(`/v${trailVersion}/rockdev/trails`,async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    try{return await authoredTrails.list(request.query);}catch(error){return domainError(error,reply);}}));
  server.get(`/v${trailVersion}/rockdev/trails/:trailId`,async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    const {trailId}=z.object({trailId:UuidSchema}).strict().parse(request.params);
    try{return await authoredTrails.get(trailId);}catch(error){return domainError(error,reply);}}));
  server.post(`/v${trailVersion}/rockdev/trails`,{bodyLimit:2_097_152},async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    try{return reply.code(201).send(await authoredTrails.create(actor.topomareUserId,request.body));}catch(error){return domainError(error,reply);}}));
  server.patch(`/v${trailVersion}/rockdev/trails/:trailId`,{bodyLimit:2_097_152},async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    const {trailId}=z.object({trailId:UuidSchema}).strict().parse(request.params);
    try{return await authoredTrails.update(actor.topomareUserId,trailId,request.body);}catch(error){return domainError(error,reply);}}));
  server.delete(`/v${trailVersion}/rockdev/trails/:trailId`,async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    const {trailId}=z.object({trailId:UuidSchema}).strict().parse(request.params);
    try{return await authoredTrails.retire(actor.topomareUserId,trailId,request.body);}catch(error){return domainError(error,reply);}}));
  }
  server.post('/v3/rockdev/trails/merge',{bodyLimit:65536},async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    try{return await authoredTrails.merge(actor.topomareUserId,request.body);}catch(error){return domainError(error,reply);}}));
  server.post('/v3/rockdev/trails/:trailId/split',{bodyLimit:65536},async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    const {trailId}=z.object({trailId:UuidSchema}).strict().parse(request.params);
    try{return await authoredTrails.split(actor.topomareUserId,trailId,request.body);}catch(error){return domainError(error,reply);}}));
  server.get('/v1/rockdev/source-topo-imports/status',async(request,reply)=>authorized(request,reply,'rockdev.admin',async()=>{
    reply.header('cache-control','private, no-store');return sourceTopoImportStatus(input.pool);}));
  server.get('/v1/rockdev/catalog-import/status',async(request,reply)=>authorized(request,reply,'rockdev.admin',async()=>({
    state:(await input.pool.query('SELECT * FROM rockdev.catalog_import_state WHERE singleton')).rows[0],
    pending:Number((await input.pool.query('SELECT count(*) n FROM rockdev.catalog_import_queue')).rows[0].n),
    conflicts:Number((await input.pool.query('SELECT count(*) n FROM rockdev.catalog_import_conflicts c WHERE NOT EXISTS(SELECT 1 FROM rockdev.catalog_import_resolutions r WHERE r.conflict_id=c.id)')).rows[0].n),
  })));
  server.get('/v1/rockdev/records/:recordId/source',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    if(input.sharedClimbing){try{
      const {recordId}=z.object({recordId:ClimbingRecordIdSchema}).strict().parse(request.params);
      return {source:await input.sharedClimbing.sourceReview(climbingCredential(request),recordId)};
    }catch(error){return domainError(error,reply);}}
    const {recordId}=z.object({recordId:UuidSchema}).strict().parse(request.params);
    return {source:await input.catalogSourceImports?.source(recordId)??null};
  }));
  server.post('/v1/rockdev/catalog-import/conflicts/:conflictId/resolve',async(request,reply)=>authorized(request,reply,'rockdev.curate',async actor=>{
    const {conflictId}=z.object({conflictId:UuidSchema}).strict().parse(request.params);
    const body=z.object({choice:z.enum(['LOCAL','INCOMING']),expectedLocalSha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(request.body);
    if(!input.catalogSourceImports)return reply.code(503).send({error:'source_sync_unavailable'});
    try{return await input.catalogSourceImports.resolve(actor.topomareUserId,conflictId,body.choice,body.expectedLocalSha256);}
    catch(error){if(error instanceof CatalogImportConflictError)return reply.code(409).send({error:'source_conflict_changed',message:error.message});return domainError(error,reply);}
  }));
  server.get('/v1/rockdev/problems/without-drawing',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    const {placeId}=z.object({placeId:UuidSchema}).strict().parse(request.query);
    // With the shared climbing owner, its problems are the ones Rockdev develops; the legacy table holds older local ones.
    const problems=[...(input.sharedClimbing?await ownerUndrawnProblems(input.pool,[placeId]):[]),
      ...await undrawnProblems(input.pool,[placeId],undefined,{ownerShadows:!input.sharedClimbing})];
    return {problems:problems.filter(p=>!p.archived)};
  }));
  server.post('/v1/rockdev/problems/:problemId/attach-photo',async(request,reply)=>authorized(request,reply,'rockdev.topo.draw',async actor=>{
    const {problemId}=z.object({problemId:UuidSchema}).strict().parse(request.params);
    const body=z.object({photoId:UuidSchema,mutationId:UuidSchema,expectedRevision:z.number().int().positive().safe()}).strict().parse(request.body);
    try{return await topoWorkflows.attachSourceProblem(actor.topomareUserId,problemId,body.photoId,body.mutationId,body.expectedRevision);}catch(error){return domainError(error,reply);}
  }));
  server.get('/v1/rockdev/problems/:problemId/metadata',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    const {problemId}=z.object({problemId:UuidSchema}).strict().parse(request.params);
    const problem=(input.sharedClimbing?(await ownerUndrawnProblems(input.pool,undefined,problemId))[0]:undefined)??(await undrawnProblems(input.pool,undefined,problemId))[0];
    return problem??reply.code(404).send({error:'record_not_found'});
  }));
  server.post('/v18/rockdev/offline/workspace',{bodyLimit:32768},async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    if(actor.credentialKind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
    const {trailIds}=z.object({trailIds:OfflineTrailSelectionSchema}).strict().parse(request.body);
    try{return await offline.nationalWorkspaceManifestV16(actor.topomareUserId,sharedApproachesV3,authoredTrails,trailIds);}
    catch(error){return domainError(error,reply);}
  }));
  for(const workspaceVersion of [15,16,17]){
  server.post(`/v${workspaceVersion}/rockdev/offline/workspace`,{bodyLimit:32768},async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    if(actor.credentialKind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
    const {trailIds}=z.object({trailIds:OfflineTrailSelectionSchema}).strict().parse(request.body);
    try{return await offline.nationalWorkspaceManifestV15(actor.topomareUserId,sharedApproachesV3,authoredTrails,trailIds);}
    catch(error){return domainError(error,reply);}}));
  }
  for(const trailSyncVersion of [12,13,14]){
  server.post(`/v${trailSyncVersion}/rockdev/offline/batches`,{bodyLimit:2_097_152},async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    if(actor.credentialKind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
    try{return await offlineTrailSync.submit(actor.topomareUserId,request.body);}catch(error){return domainError(error,reply);}}));
  server.get(`/v${trailSyncVersion}/rockdev/offline/batches/:batchId`,async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    if(actor.credentialKind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
    const {batchId}=z.object({batchId:UuidSchema}).strict().parse(request.params);
    try{return await offlineTrailSync.status(actor.topomareUserId,batchId)??reply.code(404).send({error:'batch_not_found'});}
    catch(error){return domainError(error,reply);}}));
  }
  server.get('/v14/rockdev/offline/workspace',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{
      if(input.featureFlags?.offlineSyncV10!==true)return reply.code(503).send({error:'offline_sync_v11_disabled'});
      if(actor.credentialKind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
      try{return await offline.nationalWorkspaceManifestV14(actor.topomareUserId,sharedApproachesV3);}
      catch(error){return domainError(error,reply);}
    }));
  server.post("/v8/rockdev/offline/field-batches",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async(actor,credential)=>{
      if(credential.kind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
      const batch=RockdevOfflineSyncBatchV8Schema.parse(request.body);
      const results=[];
      for(const operation of batch.operations){
        const permission=collaborationPermission(operation.recordKind);
        const decision=await input.access.check({userId:actor.topomareUserId,
          applicationKey:"rockdev",permissionKey:permission},{fresh:true});
        if(!decision.allowed){results.push({mutationId:operation.mutationId,status:"REVOKED" as const,
          draftValue:operation.value,reason:"grant_revoked"});continue;}
        try{
          const result=await collaboration.mutateOffline(actor.topomareUserId,operation,Buffer.from(JSON.stringify(credential)).toString('base64url'));
          results.push({mutationId:operation.mutationId,status:"APPLIED" as const,
            fieldRevision:result.fieldRevision});
        }catch(error){
          if(error instanceof CollaborationError){
            const status=error.code==="field_locked"?"DEFERRED" as const:
              error.code==="field_stale"?"STALE" as const:"REJECTED" as const;
            const current=error.current as {fieldRevision?:number;value?:unknown}|undefined;
            results.push({mutationId:operation.mutationId,status,
              ...(current?.fieldRevision?{fieldRevision:current.fieldRevision}:{}),
              ...(status==="STALE"?{currentValue:current?.value,draftValue:operation.value}:{}),
              reason:error.code});
          }else if(error instanceof ClimbingTransportError&&[401,403,404].includes(error.status)){
            results.push({mutationId:operation.mutationId,status:'REVOKED' as const,draftValue:operation.value,reason:error.code});
          }else if(error instanceof ZodError||error instanceof ClimbingTransportError&&[400,422].includes(error.status)){
            results.push({mutationId:operation.mutationId,status:'REJECTED' as const,draftValue:operation.value,reason:'invalid_field_value'});
          }else if(error instanceof ClimbingTransportError)return domainError(error,reply);
          else throw error;
        }
      }
      return RockdevOfflineSyncResponseV8Schema.parse({schemaVersion:8,contract:ROCKDEV_OFFLINE_SYNC_V8_CONTRACT,
        batchId:batch.batchId,results});
    }));

  server.post("/v9/rockdev/offline/batches",{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,"rockdev.view",async(actor,credential)=>{
      if(input.featureFlags?.offlineSyncV9!==true)return reply.code(503).send({error:"offline_sync_v9_disabled"});
      if(actor.credentialKind!=="BROWSER_SESSION")return reply.code(403).send({error:"browser_session_required"});
      try{return await offlineSyncV9.submit(actor.topomareUserId,request.body,rockdbCredential(credential));}
      catch(error){return domainError(error,reply);}
    }));
  server.post('/v10/rockdev/offline/batches',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.view',async(actor,credential)=>{
      if(input.featureFlags?.offlineSyncV10!==true)return reply.code(503).send({error:'offline_sync_v10_disabled'});
      if(actor.credentialKind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
      try{return await offlineSyncV10.submit(actor.topomareUserId,request.body,rockdbCredential(credential));}
      catch(error){return domainError(error,reply);}
    }));
  server.get('/v10/rockdev/offline/batches/:batchId',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{
      if(input.featureFlags?.offlineSyncV10!==true)return reply.code(503).send({error:'offline_sync_v10_disabled'});
      if(actor.credentialKind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
      const {batchId}=z.object({batchId:UuidSchema}).strict().parse(request.params);
      try{return await offlineSyncV10.status(actor.topomareUserId,batchId)??reply.code(404).send({error:'batch_not_found'});}
      catch(error){return domainError(error,reply);}
    }));
  server.post('/v11/rockdev/offline/batches',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.view',async(actor,credential)=>{
      if(input.featureFlags?.offlineSyncV10!==true)return reply.code(503).send({error:'offline_sync_v11_disabled'});
      if(actor.credentialKind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
      try{return await offlineSyncV11.submit(actor.topomareUserId,request.body,rockdbCredential(credential));}
      catch(error){return domainError(error,reply);}
    }));
  server.get('/v11/rockdev/offline/batches/:batchId',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{
      if(input.featureFlags?.offlineSyncV10!==true)return reply.code(503).send({error:'offline_sync_v11_disabled'});
      if(actor.credentialKind!=='BROWSER_SESSION')return reply.code(403).send({error:'browser_session_required'});
      const {batchId}=z.object({batchId:UuidSchema}).strict().parse(request.params);
      try{return await offlineSyncV11.status(actor.topomareUserId,batchId)??reply.code(404).send({error:'batch_not_found'});}
      catch(error){return domainError(error,reply);}
    }));
  server.get("/v9/rockdev/offline/batches/:batchId",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async(actor)=>{
      if(input.featureFlags?.offlineSyncV9!==true)return reply.code(503).send({error:"offline_sync_v9_disabled"});
      if(actor.credentialKind!=="BROWSER_SESSION")return reply.code(403).send({error:"browser_session_required"});
      const {batchId}=z.object({batchId:UuidSchema}).strict().parse(request.params);
      try{const receipt=await offlineSyncV9.status(actor.topomareUserId,batchId);
        return receipt??reply.code(404).send({error:"batch_not_found"});}
      catch(error){return domainError(error,reply);}
    }));

  server.post("/v1/rockdev/boulders/:boulderId/photo-uploads", async (request, reply) =>
    authorized(request, reply, "rockdev.photo.add", async (actor) => {
      const params = BoulderParamsSchema.parse(request.params) as { boulderId: string };
      try {
        const result = await photos.createUploadIntent(
          actor.topomareUserId,
          params.boulderId,
          RockdevPhotoUploadIntentRequestSchema.parse(request.body),
        );
        return reply.code(201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/photos/:photoId/replacements", async (request, reply) =>
    authorized(request, reply, "rockdev.photo.add", async (actor) => {
      const { photoId } = PhotoParamsSchema.parse(request.params) as { photoId: string };
      try { return reply.code(201).send(await photoReplacements.begin(actor.topomareUserId,photoId,request.body)); }
      catch (error) { return domainError(error,reply); }
    }));

  server.get("/v1/rockdev/photo-replacements/:replacementId", async (request, reply) =>
    authorized(request, reply, "rockdev.photo.add", async (actor) => {
      const { replacementId } = z.object({ replacementId: UuidSchema }).strict().parse(request.params);
      try { return await photoReplacements.read(actor.topomareUserId,replacementId); }
      catch (error) { return domainError(error,reply); }
    }));

  server.post("/v1/rockdev/photo-replacements/:replacementId/photo-uploads", async (request, reply) =>
    authorized(request, reply, "rockdev.photo.add", async (actor) => {
      const { replacementId } = z.object({ replacementId: UuidSchema }).strict().parse(request.params);
      try { return reply.code(201).send(await photoReplacements.uploadIntent(actor.topomareUserId,
        replacementId,RockdevPhotoUploadIntentRequestSchema.parse(request.body))); }
      catch (error) { return domainError(error,reply); }
    }));

  server.post("/v1/rockdev/photo-replacements/:replacementId/prepare", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const { replacementId } = z.object({ replacementId: UuidSchema }).strict().parse(request.params);
      z.object({}).strict().parse(request.body ?? {});
      try { return await photoReplacements.prepare(actor.topomareUserId,replacementId); }
      catch (error) { return domainError(error,reply); }
    }));

  server.post("/v1/rockdev/photo-replacements/:replacementId/cancel", async (request, reply) =>
    authorized(request, reply, "rockdev.photo.add", async (actor) => {
      const { replacementId } = z.object({ replacementId: UuidSchema }).strict().parse(request.params);
      z.object({}).strict().parse(request.body ?? {});
      try { return await photoReplacements.cancel(actor.topomareUserId,replacementId); }
      catch (error) { return domainError(error,reply); }
    }));

  server.post("/v1/rockdev/photo-replacements/:replacementId/confirm", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor,credential) => {
      const { replacementId } = z.object({ replacementId: UuidSchema }).strict().parse(request.params);
      z.object({}).strict().parse(request.body ?? {});
      try { return await photoReplacements.confirm(actor.topomareUserId,replacementId,
        rockdbCredential(credential)); }
      catch (error) { return domainError(error,reply); }
    }));

  server.post("/v1/rockdev/photo-uploads/:uploadId/complete", async (request, reply) =>
    authorized(request, reply, "rockdev.photo.add", async (actor) => {
      const params = UploadParamsSchema.parse(request.params) as { uploadId: string };
      try {
        return await photos.completeUpload(
          actor.topomareUserId,
          params.uploadId,
          RockdevPhotoUploadCompletionRequestSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/photos/:photoId/read-authorization", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const params = PhotoParamsSchema.parse(request.params) as { photoId: string };
      try { return await photos.authorizePhotoRead(actor.topomareUserId, params.photoId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.delete("/v1/rockdev/photos/:photoId", async (request, reply) =>
    authorized(request, reply, "rockdev.photo.delete-own-unfrozen", async (actor) => {
      const params = PhotoParamsSchema.parse(request.params) as { photoId: string };
      const body = RockdevPhotoDeleteRequestSchema.parse(request.body);
      try {
        return await photos.deletePhoto({
          photoId: params.photoId,
          actorUserId: actor.topomareUserId,
          reason: body.reason,
        });
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/photos/:photoId/topo", retiredFieldMutation);

  server.post("/v6/rockdev/photos/:photoId/topo", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const params = PhotoParamsSchema.parse(request.params) as { photoId: string };
      try {
        z.object({}).strict().parse(request.body ?? {});
        const result = await topoWorkflows.startTopo(actor.topomareUserId, params.photoId);
        return reply.code(result.created ? 201 : 200).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v6/rockdev/photos/:photoId/problems", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const { photoId } = PhotoParamsSchema.parse(request.params) as { photoId: string };
      try {
        const result = await topoWorkflows.createProblemOnPhoto(actor.topomareUserId, photoId,
          RockdevProblemCreateRequestV2Schema.parse(request.body));
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));
  server.post('/v7/rockdev/photos/:photoId/problems',async(request,reply)=>
    authorized(request,reply,'rockdev.topo.draw',async actor=>{
      const {photoId}=PhotoParamsSchema.parse(request.params) as {photoId:string};
      try{const result=await topoWorkflows.createProblemOnPhoto(actor.topomareUserId,photoId,RockdevProblemCreateRequestV3Schema.parse(request.body),true);
        return reply.code(result.replayed?200:201).send(result);}
      catch(error){return domainError(error,reply);}
    }));

  server.post("/v1/rockdev/drawing-documents/:drawingDocumentId/lines", retiredFieldMutation);
  server.post("/v1/rockdev/topo-lines/:lineId/metadata", retiredFieldMutation);

  server.post("/v6/rockdev/drawing-documents/:drawingDocumentId/problems", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const params=DrawingParamsSchema.parse(request.params) as {drawingDocumentId:string};
      try {
        const result=await topoWorkflows.createProblem(actor.topomareUserId,params.drawingDocumentId,
          RockdevProblemCreateRequestV2Schema.parse(request.body));
        return reply.code(result.replayed?200:201).send(result);
      } catch(error){return domainError(error,reply);}
    }));
  server.post('/v7/rockdev/drawing-documents/:drawingDocumentId/problems',async(request,reply)=>
    authorized(request,reply,'rockdev.topo.draw',async actor=>{
      const {drawingDocumentId}=DrawingParamsSchema.parse(request.params) as {drawingDocumentId:string};
      try{const result=await topoWorkflows.createProblem(actor.topomareUserId,drawingDocumentId,RockdevProblemCreateRequestV3Schema.parse(request.body),true);
        return reply.code(result.replayed?200:201).send(result);}
      catch(error){return domainError(error,reply);}
    }));

  server.patch("/v6/rockdev/topo-problems/:problemId", retiredFieldMutation);

  server.post("/v6/rockdev/topo-problems/:problemId/editor-launches", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor,credential) => {
      if(credential.kind!=="BROWSER_SESSION")return reply.code(403).send({error:"browser_session_required"});
      const {problemId}=ProblemParamsSchema.parse(request.params) as {problemId:string};
      try{return reply.code(201).send(await topoWorkflows.launchEditor({userId:actor.topomareUserId,
        displayName:actor.displayName},problemId,RockdevEditorLaunchRequestSchema.parse(request.body)));}
      catch(error){return domainError(error,reply);}
    }));

  for(const version of [6,7] as const)server.get(`/v${version}/rockdev/editor-launches/:launchId/presentation`, async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor, credential) => {
      if (credential.kind !== "BROWSER_SESSION") return reply.code(403).send({ error: "browser_session_required" });
      const { launchId } = z.object({ launchId: UuidSchema }).strict().parse(request.params);
      try { return await topoWorkflows.editorPresentation(actor.topomareUserId, launchId,version===7?2:1); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v6/rockdev/topo-problems/:problemId/editor-lease", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const {problemId}=ProblemParamsSchema.parse(request.params) as {problemId:string};
      try{return await topoWorkflows.editorStatus(problemId,actor.topomareUserId);}catch(error){return domainError(error,reply);}
    }));

  server.post("/v6/rockdev/topo-problems/:problemId/editor-done", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const {problemId}=ProblemParamsSchema.parse(request.params) as {problemId:string};
      try{return await topoWorkflows.done(actor.topomareUserId,problemId,
        RockdevEditorDoneRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));

  server.post("/v6/rockdev/topo-problems/:problemId/archive", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const {problemId}=ProblemParamsSchema.parse(request.params) as {problemId:string};
      try{return await topoWorkflows.archiveProblem(actor.topomareUserId,problemId,
        RockdevArchiveRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));
  server.post("/v6/rockdev/topo-problems/:problemId/restore", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const {problemId}=ProblemParamsSchema.parse(request.params) as {problemId:string};
      try{return await topoWorkflows.restoreProblem(actor.topomareUserId,problemId,
        RockdevArchiveRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));
  server.post("/v6/rockdev/drawing-documents/:drawingDocumentId/archive", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const {drawingDocumentId}=DrawingParamsSchema.parse(request.params) as {drawingDocumentId:string};
      try{return await topoWorkflows.archiveTopo(actor.topomareUserId,drawingDocumentId,
        RockdevArchiveRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));
  server.post("/v6/rockdev/drawing-documents/:drawingDocumentId/restore", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const {drawingDocumentId}=DrawingParamsSchema.parse(request.params) as {drawingDocumentId:string};
      try{return await topoWorkflows.restoreTopo(actor.topomareUserId,drawingDocumentId,
        RockdevArchiveRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));

  server.post("/v6/rockdev/drawing-documents/:drawingDocumentId/catalog-link", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor, credential) => {
      if (!managedCatalog) return reply.code(503).send({ error: "managed_catalog_unavailable" });
      const { drawingDocumentId } = DrawingParamsSchema.parse(request.params) as { drawingDocumentId: string };
      const body = CatalogManagedLinkCreateRequestSchema.parse(request.body);
      if (body.drawingDocumentId !== drawingDocumentId) return reply.code(409).send({ error: "drawing_document_mismatch" });
      try {
        const result = await managedCatalog.admit(actor.topomareUserId, body, rockdbCredential(credential));
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get('/v7/rockdev/photos/:photoId/preview-authorization',async(request,reply)=>authorized(request,reply,'rockdev.view',async actor=>{
    const {photoId}=PhotoParamsSchema.parse(request.params) as {photoId:string};
    try{return await topoWorkflows.authorizePreviewWithPresentation(actor.topomareUserId,photoId);}catch(error){return domainError(error,reply);}
  }));
  server.get("/v6/rockdev/photos/:photoId/preview-authorization", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const {photoId}=PhotoParamsSchema.parse(request.params) as {photoId:string};
      const started=performance.now();
      try{
        const authorization=await topoWorkflows.authorizePreview(actor.topomareUserId,photoId);
        request.log.info({stage:"preview_authorization",latencyMs:Math.round(performance.now()-started)},"preview authorization completed");
        return authorization;
      }catch(error){
        request.log.warn({stage:"preview_authorization",latencyMs:Math.round(performance.now()-started),
          code:error instanceof RockdevMediaGatewayError?error.code:"preview_error"},"preview authorization failed");
        return domainError(error,reply);
      }
    }));

  server.patch("/v5/rockdev/places/:placeId/characteristics", retiredFieldMutation);
  server.patch("/v2/rockdev/topo-lines/:lineId/characteristics", retiredFieldMutation);

  const legacyApproachWriteFenced=async(reply:FastifyReply)=>{
    const state=(await input.pool.query<{enabled:boolean}>('SELECT enabled FROM rockdev.shared_approach_runtime_state WHERE singleton')).rows[0];
    if(!state?.enabled)return false;
    reply.code(426).send({error:'legacy_access_write_retired',minimumAccessVersion:2,
      message:'Use the shared Sector approach editor; the saved legacy records remain available as history'});return true;
  };
  server.patch("/v1/rockdev/approach-routes/:routeId/characteristics", async (request, reply) =>
    authorized(request,reply,"rockdev.curate",async actor=>{
      if(await legacyApproachWriteFenced(reply))return reply;
      const {routeId}=z.object({routeId:UuidSchema}).strict().parse(request.params);
      try { return await characteristics.patchApproachRoute(actor.topomareUserId,routeId,CharacteristicPatchSchema.parse(request.body)); }
      catch(error){ return domainError(error,reply); }
    }));

  for(const accessVersion of [3,4,5]){
  server.get(`/v${accessVersion}/rockdev/places/:placeId/access`,async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{
      const {placeId}=z.object({placeId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproachesV3.forPlace(actor.topomareUserId,placeId,request.query);}catch(e){return domainError(e,reply);}
    }));
  server.get(`/v${accessVersion}/rockdev/access/network`,async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{try{return {network:await approachNetwork.current()};}catch(e){return domainError(e,reply);}}));
  const NetworkIdV3=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,239}$/u);
  server.get(`/v${accessVersion}/rockdev/access/networks/:releaseId/manifest`,async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{const {releaseId}=z.object({releaseId:NetworkIdV3}).strict().parse(request.params);
      try{const result=await approachNetwork.manifest(releaseId);return reply.header('etag',`"${result.sha256}"`)
        .type('application/json').send(canonicalJson(result.manifest));}catch(e){return domainError(e,reply);}}));
  server.get(`/v${accessVersion}/rockdev/access/networks/:releaseId/shards/:shardId`,async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{const {releaseId,shardId}=z.object({releaseId:NetworkIdV3,shardId:NetworkIdV3}).strict().parse(request.params);
      try{const {manifest}=await approachNetwork.manifest(releaseId),result=await approachNetwork.shard(manifest,shardId);
        return reply.header('etag',`"${result.sha256}"`).type('application/json').send(result.bytes);}catch(e){return domainError(e,reply);}}));
  server.post(`/v${accessVersion}/rockdev/access/snap`,{bodyLimit:65536},async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{const value=z.object({network:ApproachNetworkBindingSchema,
      anchors:z.array(ApproachCoordinateSchema).min(2).max(128),radiusMetres:ApproachSnapRadiusSchema}).strict().parse(request.body);
      try{return await approachNetwork.snap(value.network,value.anchors,value.radiusMetres);}catch(e){return domainError(e,reply);}}));
  server.patch(`/v${accessVersion}/rockdev/access/snap-radius`,async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{const value=z.object({radiusMetres:ApproachSnapRadiusSchema}).strict().parse(request.body);
      try{return await sharedApproachesV3.radius(actor.topomareUserId,value.radiusMetres);}catch(e){return domainError(e,reply);}}));
  server.post(`/v${accessVersion}/rockdev/access/approaches`,{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{try{return reply.code(201).send(await sharedApproachesV3.create(
      actor.topomareUserId,ApproachCreateRequestV3Schema.parse(request.body)));}catch(e){return domainError(e,reply);}}));
  server.patch(`/v${accessVersion}/rockdev/access/approaches/:approachId`,{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{const {approachId}=z.object({approachId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproachesV3.identity(actor.topomareUserId,approachId,ApproachIdentityPatchV3Schema.parse(request.body));}catch(e){return domainError(e,reply);}}));
  server.patch(`/v${accessVersion}/rockdev/access/approaches/:approachId/segments/:segmentId`,{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{const {approachId,segmentId}=z.object({approachId:UuidSchema,segmentId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproachesV3.segment(actor.topomareUserId,approachId,segmentId,ApproachSegmentPatchV3Schema.parse(request.body));}catch(e){return domainError(e,reply);}}));
  server.patch(`/v${accessVersion}/rockdev/access/approaches/:approachId/paths/:pathId`,{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{const {approachId,pathId}=z.object({approachId:UuidSchema,pathId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproachesV3.path(actor.topomareUserId,approachId,pathId,ApproachPathPatchV3Schema.parse(request.body));}catch(e){return domainError(e,reply);}}));
  server.patch(`/v${accessVersion}/rockdev/access/approaches/:approachId/owners`,{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{const {approachId}=z.object({approachId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproachesV3.owners(actor.topomareUserId,approachId,ApproachMembershipPatchV3Schema.parse(request.body));}catch(e){return domainError(e,reply);}}));
  server.delete(`/v${accessVersion}/rockdev/access/approaches/:approachId`,{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{const {approachId}=z.object({approachId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproachesV3.retire(actor.topomareUserId,approachId,ApproachRetireV3Schema.parse(request.body));}catch(e){return domainError(e,reply);}}));
  server.patch(`/v${accessVersion}/rockdev/access/sectors/:sectorId/preferences`,{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{const {sectorId}=z.object({sectorId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproachesV3.preferences(actor.topomareUserId,sectorId,SectorApproachPreferencesV3Schema.parse(request.body));}catch(e){return domainError(e,reply);}}));
  server.get(`/v${accessVersion}/rockdev/access/parkings/:parkingId/context`,async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{const {parkingId}=z.object({parkingId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproachesV3.parkingContext(parkingId,actor.topomareUserId);}catch(e){return domainError(e,reply);}}));
  server.post(`/v${accessVersion}/rockdev/access/parkings`,{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{try{return reply.code(201).send(await sharedApproachesV3.createParking(
      actor.topomareUserId,RockdevParkingCreateRequestV3Schema.parse(request.body)));}catch(e){return domainError(e,reply);}}));
  server.patch(`/v${accessVersion}/rockdev/access/parkings/:parkingId`,{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{const {parkingId}=z.object({parkingId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproachesV3.updateParking(actor.topomareUserId,parkingId,RockdevParkingUpdateRequestV3Schema.parse(request.body));}catch(e){return domainError(e,reply);}}));
  server.delete(`/v${accessVersion}/rockdev/access/parkings/:parkingId`,{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{const {parkingId}=z.object({parkingId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproachesV3.retireParking(actor.topomareUserId,parkingId,RockdevParkingRetireRequestV3Schema.parse(request.body));}catch(e){return domainError(e,reply);}}));

  }

  server.get('/v2/rockdev/places/:placeId/access',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{
      const {placeId}=z.object({placeId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.forPlace(actor.topomareUserId,placeId,request.query);}catch(e){return domainError(e,reply);}
    }));
  server.get('/v2/rockdev/access/network',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{try{return {network:await approachNetwork.current()};}catch(e){return domainError(e,reply);}}));
  const NetworkId=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,239}$/u);
  server.get('/v2/rockdev/access/networks/:releaseId/manifest',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{
      const {releaseId}=z.object({releaseId:NetworkId}).strict().parse(request.params);
      try{const result=await approachNetwork.manifest(releaseId);return reply.header('etag',`"${result.sha256}"`)
        .type('application/json').send(canonicalJson(result.manifest));}catch(e){return domainError(e,reply);}
    }));
  server.get('/v2/rockdev/access/networks/:releaseId/shards/:shardId',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{
      const {releaseId,shardId}=z.object({releaseId:NetworkId,shardId:NetworkId}).strict().parse(request.params);
      try{const {manifest}=await approachNetwork.manifest(releaseId),result=await approachNetwork.shard(manifest,shardId);
        return reply.header('etag',`"${result.sha256}"`).type('application/json').send(result.bytes);}catch(e){return domainError(e,reply);}
    }));
  server.post('/v2/rockdev/access/snap',{bodyLimit:65536},async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{
      const r=z.object({network:ApproachNetworkBindingSchema,anchors:z.array(ApproachCoordinateSchema).min(2).max(128),radiusMetres:ApproachSnapRadiusSchema}).strict().parse(request.body);
      try{return await approachNetwork.snap(r.network,r.anchors,r.radiusMetres);}catch(e){return domainError(e,reply);}
    }));
  server.patch('/v2/rockdev/access/snap-radius',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async actor=>{
      const r=z.object({radiusMetres:ApproachSnapRadiusSchema}).strict().parse(request.body);
      try{return await sharedApproaches.radius(actor.topomareUserId,r.radiusMetres);}catch(e){return domainError(e,reply);}
    }));
  server.post('/v2/rockdev/access/approaches',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      try{return reply.code(201).send(await sharedApproaches.create(actor.topomareUserId,ApproachCreateRequestSchema.parse(request.body)));}catch(e){return domainError(e,reply);}
    }));
  server.patch('/v2/rockdev/access/approaches/:approachId',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      const {approachId}=z.object({approachId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.identity(actor.topomareUserId,approachId,ApproachIdentityPatchSchema.parse(request.body));}catch(e){return domainError(e,reply);}
    }));
  server.patch('/v2/rockdev/access/approaches/:approachId/segments/:segmentId',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      const {approachId,segmentId}=z.object({approachId:UuidSchema,segmentId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.segment(actor.topomareUserId,approachId,segmentId,ApproachSegmentPatchSchema.parse(request.body));}catch(e){return domainError(e,reply);}
    }));
  server.patch('/v2/rockdev/access/approaches/:approachId/paths/:pathId',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      const {approachId,pathId}=z.object({approachId:UuidSchema,pathId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.path(actor.topomareUserId,approachId,pathId,ApproachPathPatchSchema.parse(request.body));}catch(e){return domainError(e,reply);}
    }));
  server.patch('/v2/rockdev/access/approaches/:approachId/owners',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      const {approachId}=z.object({approachId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.owners(actor.topomareUserId,approachId,ApproachMembershipPatchSchema.parse(request.body));}catch(e){return domainError(e,reply);}
    }));
  server.delete('/v2/rockdev/access/approaches/:approachId',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      const {approachId}=z.object({approachId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.retire(actor.topomareUserId,approachId,ApproachRetireSchema.parse(request.body));}catch(e){return domainError(e,reply);}
    }));
  server.patch('/v2/rockdev/access/sectors/:sectorId/preferences',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      const {sectorId}=z.object({sectorId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.preferences(actor.topomareUserId,sectorId,SectorApproachPreferencesSchema.parse(request.body));}catch(e){return domainError(e,reply);}
    }));
  server.get('/v2/rockdev/access/parkings/:parkingId/context',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{
      const {parkingId}=z.object({parkingId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.endpointContext(parkingId,'PARKING');}catch(e){return domainError(e,reply);}
    }));
  server.get('/v2/rockdev/access/sector-points/:accessPointId/context',async(request,reply)=>
    authorized(request,reply,'rockdev.view',async()=>{
      const {accessPointId}=z.object({accessPointId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.endpointContext(accessPointId,'ENTRY_POINT');}catch(e){return domainError(e,reply);}
    }));
  server.post('/v2/rockdev/access/parkings',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      try{return reply.code(201).send(await sharedApproaches.createParking(actor.topomareUserId,RockdevParkingCreateRequestV2Schema.parse(request.body)));}catch(e){return domainError(e,reply);}
    }));
  server.patch('/v2/rockdev/access/parkings/:parkingId',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      const {parkingId}=z.object({parkingId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.updateParking(actor.topomareUserId,parkingId,RockdevParkingUpdateRequestV2Schema.parse(request.body));}catch(e){return domainError(e,reply);}
    }));
  server.post('/v2/rockdev/access/sector-points',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      try{return reply.code(201).send(await sharedApproaches.createEntry(actor.topomareUserId,RockdevEntryCreateRequestV2Schema.parse(request.body)));}catch(e){return domainError(e,reply);}
    }));
  server.patch('/v2/rockdev/access/sector-points/:accessPointId',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      const {accessPointId}=z.object({accessPointId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.updateEntry(actor.topomareUserId,accessPointId,RockdevEntryUpdateRequestV2Schema.parse(request.body));}catch(e){return domainError(e,reply);}
    }));
  server.delete('/v2/rockdev/access/parkings/:parkingId',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      const {parkingId}=z.object({parkingId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.retireEndpoint(actor.topomareUserId,parkingId,'PARKING',RockdevAccessRetireRequestV2Schema.parse(request.body));}catch(e){return domainError(e,reply);}
    }));
  server.delete('/v2/rockdev/access/sector-points/:accessPointId',{bodyLimit:2_097_152},async(request,reply)=>
    authorized(request,reply,'rockdev.curate',async actor=>{
      const {accessPointId}=z.object({accessPointId:UuidSchema}).strict().parse(request.params);
      try{return await sharedApproaches.retireEndpoint(actor.topomareUserId,accessPointId,'ENTRY_POINT',RockdevAccessRetireRequestV2Schema.parse(request.body));}catch(e){return domainError(e,reply);}
    }));

  server.get("/v1/rockdev/places/:placeId/access",async(request,reply)=>
    authorized(request,reply,"rockdev.view",async()=>{
      const {placeId}=z.object({placeId:UuidSchema}).strict().parse(request.params);
      try{return await accessRoutes.forPlace(placeId,RockdevAccessPlaceQuerySchema.parse(request.query));}catch(error){return domainError(error,reply);}
    }));
  server.post("/v1/rockdev/access/parkings",async(request,reply)=>
    authorized(request,reply,"rockdev.curate",async actor=>{
      try{return reply.code(201).send(await accessRoutes.createParking(actor.topomareUserId,
        RockdevParkingCreateRequestSchema.parse(request.body)));}catch(error){return domainError(error,reply);}
    }));
  server.patch("/v1/rockdev/access/parkings/:parkingId",async(request,reply)=>
    authorized(request,reply,"rockdev.curate",async actor=>{
      if(await legacyApproachWriteFenced(reply))return reply;
      const {parkingId}=z.object({parkingId:UuidSchema}).strict().parse(request.params);
      try{return await accessRoutes.updateParking(actor.topomareUserId,parkingId,
        RockdevParkingUpdateRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));
  server.delete("/v1/rockdev/access/parkings/:parkingId",async(request,reply)=>
    authorized(request,reply,"rockdev.curate",async actor=>{
      if(await legacyApproachWriteFenced(reply))return reply;
      const {parkingId}=z.object({parkingId:UuidSchema}).strict().parse(request.params);
      try{return await accessRoutes.retireParking(actor.topomareUserId,parkingId,
        RockdevAccessRetireRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));
  server.post("/v1/rockdev/access/sector-points",async(request,reply)=>
    authorized(request,reply,"rockdev.curate",async actor=>{
      try{return reply.code(201).send(await accessRoutes.createAccessPoint(actor.topomareUserId,
        RockdevSectorAccessPointCreateRequestSchema.parse(request.body)));}catch(error){return domainError(error,reply);}
    }));
  server.patch("/v1/rockdev/access/sector-points/:accessPointId",async(request,reply)=>
    authorized(request,reply,"rockdev.curate",async actor=>{
      if(await legacyApproachWriteFenced(reply))return reply;
      const {accessPointId}=z.object({accessPointId:UuidSchema}).strict().parse(request.params);
      try{return await accessRoutes.updateAccessPoint(actor.topomareUserId,accessPointId,
        RockdevSectorAccessPointUpdateRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));
  server.delete("/v1/rockdev/access/sector-points/:accessPointId",async(request,reply)=>
    authorized(request,reply,"rockdev.curate",async actor=>{
      if(await legacyApproachWriteFenced(reply))return reply;
      const {accessPointId}=z.object({accessPointId:UuidSchema}).strict().parse(request.params);
      try{return await accessRoutes.retireAccessPoint(actor.topomareUserId,accessPointId,
        RockdevAccessRetireRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));
  server.post("/v1/rockdev/access/routes",async(request,reply)=>
    authorized(request,reply,"rockdev.curate",async actor=>{
      if(await legacyApproachWriteFenced(reply))return reply;
      try{return reply.code(201).send(await accessRoutes.createRoute(actor.topomareUserId,
        RockdevApproachRouteCreateRequestSchema.parse(request.body)));}catch(error){return domainError(error,reply);}
    }));
  server.patch("/v1/rockdev/access/routes/:routeId",async(request,reply)=>
    authorized(request,reply,"rockdev.curate",async actor=>{
      if(await legacyApproachWriteFenced(reply))return reply;
      const {routeId}=z.object({routeId:UuidSchema}).strict().parse(request.params);
      try{return await accessRoutes.updateRoute(actor.topomareUserId,routeId,
        RockdevApproachRouteUpdateRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));
  server.delete("/v1/rockdev/access/routes/:routeId",async(request,reply)=>
    authorized(request,reply,"rockdev.curate",async actor=>{
      if(await legacyApproachWriteFenced(reply))return reply;
      const {routeId}=z.object({routeId:UuidSchema}).strict().parse(request.params);
      try{return await accessRoutes.retireRoute(actor.topomareUserId,routeId,
        RockdevAccessRetireRequestSchema.parse(request.body));}catch(error){return domainError(error,reply);}
    }));

  server.post("/v1/rockdev/drawing-documents/:drawingDocumentId/exports", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async () => {
      return reply.code(426).send({ error: "client_upgrade_required", message: "Topos now publish verified drawing revisions automatically" });
    }));

  server.get("/v1/rockdev/drawing-export-jobs/:exportJobId", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async () => {
      const params = ExportJobParamsSchema.parse(request.params) as { exportJobId: string };
      try { return await drawingExports.status(params.exportJobId); }
      catch (error) { return domainError(error, reply); }
    }));

  if (input.drawpileExternalAuth) {
    server.get("/v1/drawpile/auth/contract", async () => input.drawpileExternalAuth!.publicContract());
    server.get("/v1/drawpile/identity", async (request, reply) =>
      authorized(request, reply, "rockdev.topo.draw", async (actor, credential) => {
        if (credential.kind !== "BROWSER_SESSION") {
          return reply.code(403).send({ error: "browser_session_required" });
        }
        try { return await input.drawpileExternalAuth!.identity(actor.topomareUserId); }
        catch (error) {
          if (error instanceof DrawpileExternalAuthError) {
            return reply.code(error.code === "access_denied" ? 403 : 503).send({ error: error.code });
          }
          throw error;
        }
      }));
    server.post("/v1/drawpile/auth", async (request, reply) =>
      authorized(request, reply, "rockdev.topo.draw", async (actor, credential) => {
        if (credential.kind !== "BROWSER_SESSION") {
          return reply.code(403).send({ error: "browser_session_required" });
        }
        try { return await input.drawpileExternalAuth!.authenticate(actor.topomareUserId, request.body); }
        catch (error) {
          if (error instanceof DrawpileExternalAuthError) {
            return reply.code(error.code === "invalid_request" ? 400 :
              error.code === "access_denied" ? 403 : 503).send({ error: error.code });
          }
          throw error;
        }
      }));
  }

  return server;
}
