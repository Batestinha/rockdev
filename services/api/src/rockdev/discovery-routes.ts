import {reviewOpportunity} from './opportunity-review.js';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {reviewPotentialCliff} from './cliff-review.js';
import {DiscoveryMapIndex,locateMapAreas} from './discovery-map-index.js';
import type {GeographyClient} from '@topomare/geography-client';
import {geographyRoute} from './shared-geography-routes.js';
import {savedOpportunitySources,discoverySources,configureDiscoverySource,toggleDiscoverySource,requestDiscoveryImport,commandDiscoveryImport} from './discovery-source-service.js';
import {icnfCatalog,icnfTile,identifyIcnf} from './icnf-overlay-service.js';
import {datasetRefreshStatus,requestDatasetCheck} from './dataset-refresh-service.js';
import {LandContextService,LandOverlayDetailError,landDatasetStatus,requestLandRefresh} from './land-context-service.js';
import {LandOverlayService,isLandOverlay,landOverlayCatalog} from './land-overlay-service.js';
import {overlayDisplayCatalog,overlayDisplayTile,overlayDisplayTileCache} from './overlay-display-service.js';
import {CadastralContextService} from './cadastral-context-service.js';
import {LegacyCadastralContextService} from './legacy-cadastral-context-service.js';
import {scanningPlanStatus,scanningPreviewCells} from './scanning-plan-service.js';
import {lidarPipelineHealth,setCanaryCells,scanCanaryCells} from './discovery-lidar-health.js';
import {skipScanningCells,scanningNotifications,readScanningNotifications} from './scanning-progress-service.js';
import {priorityRulesStatus,previewPriorityRules,applyPriorityRules,advancePriorityEvaluation,priorityRegions,importPriorityRegion} from './discovery-priority-service.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  UuidSchema,
  CandidateOriginSchema, CandidateSourceRecordSchema,
  DiscoverySourceRegistrationSchema,
  RockdevGeoJsonPolygonSchema, Sha256Schema,
  DiscoveryWorkerProgressSchema,
  type RockdevPermissionKey, type DiscoveryCandidate,
} from "@topomare/rockdev-contracts";
import type { RockdevActor, PlatformCredential } from "../platform-rockdev-authorization-provider.js";
import type { DatabasePool } from "../database.js";
import type { RockdevMediaGateway } from "./photo-service.js";
import type { RockdevPlaceService } from "./place-service.js";
import { GeographicSearchService } from "./geographic-search-service.js";
import { DiscoveryService } from "./discovery-service.js";
import { DiscoveryObservationService } from "./discovery-observation-service.js";
import { discoveryGeologyReference, importDiscoveryGeologySnapshot } from "./discovery-geology-import.js";
import { NationalRawAssetsService } from "./national-raw-assets-service.js";
import {discoveryScanCoverage,discoveryProgress} from './discovery-progress-service.js';
import { discoveryFail,discoveryTransaction } from "./discovery-support.js";
import { readEspeleoPtCavePhoto, readEspeleoPtCaveRecord } from "./espeleopt-page.js";

import {controlDiscoveryScans,requestManualDiscoveryScans} from "./discovery-scan-controls.js";
import {resolvePrioritySelection,previewPrioritySelection} from './discovery-selection-service.js';
import {budgetMapRead,budgetOverlayRead} from './map-read-budget.js';
import {previewScanningDataset,overlayCatalog,searchOverlayFeatures,identifyOverlayObjects,previewOverlayObjects,resolveOverlayObject,overlayTile} from './overlay-service.js';
import {installIcnfOverlays} from './overlay-registry.js';
import {scratchRetentionWork,authorizeScratchRetention,recordScratchRemoval,temporaryArtifactWork,authorizeTemporaryArtifact,recordTemporaryArtifactRemoval} from './discovery-storage-service.js';
import {discoveryFeedbackSettings,updateDiscoveryFeedbackSettings} from './discovery-use-feedback.js';
import {commandScanningSelection,completeScanningSourceRefresh,configureScanningSource,controlScanningSelectionQueue,
  failScanningSourceRefresh,listScanningSelections,listScanningSources,orderScanningSelections,pendingScanningSourceRefreshes,
  requestScanningSourceRefresh,scanningSelectionCells,scanningSourceFeatures} from './scanning-selection-service.js';

type Authorize=<T>(request:FastifyRequest,reply:FastifyReply,permission:RockdevPermissionKey,
  operation:(actor:RockdevActor,credential:PlatformCredential)=>Promise<T>)=>Promise<T|FastifyReply>;
const Id=z.object({id:UuidSchema}).strict();
/** Contract 9 and earlier describe scanner evidence only. Imported-only
 * candidates require contract 10; scanner candidates drop the new fields. */
function scannerCompatibleCandidate(candidate:DiscoveryCandidate) {
  if((candidate.pipeline??'LIDAR_SCANNER')!=='LIDAR_SCANNER'||!candidate.metrics||candidate.evidence.some(e=>e.jobId===null&&e.candidateId===candidate.candidateId))return undefined;
  const {pipeline:_p,areaType:_a,origin:_o,areaFeedback:_f,sources:_s,...scanner}=candidate;
  return {...scanner,metrics:candidate.metrics,modalities:candidate.modalities.filter(m=>m!=='EXTERNAL'),
    evidence:candidate.evidence.filter(e=>e.jobId!==null).map(({pipeline:_e,...e})=>e)};
}
const Modality=z.literal("LIDAR");

/** The row's own origin, including a pipeline that lost the map-marker election. */
async function importedOrigin(pool:DatabasePool,id:string) {
  const row=(await pool.query<{origin:unknown}>("SELECT payload->'origin' origin FROM rockdev.discovery_candidates WHERE id=$1",[id])).rows[0];
  if(!row)return {missing:true as const};
  const origin=CandidateOriginSchema.safeParse(row.origin);
  return {missing:false as const,origin:origin.success?origin.data:undefined};
}
async function readImportedSourceRecord(pool:DatabasePool,reply:FastifyReply,id:string) {
  const row=await importedOrigin(pool,id);
  if(row.missing)return reply.code(404).send({error:'candidate_missing'});
  if(!row.origin?.recordUrl)return CandidateSourceRecordSchema.parse({fields:[]});
  try{return await readEspeleoPtCaveRecord(row.origin.recordUrl);}
  catch{return CandidateSourceRecordSchema.parse({fields:[]});}
}
/** Photographs stay on this response. Review never copies them into boulder media. */
async function sendImportedSourcePhoto(pool:DatabasePool,reply:FastifyReply,id:string,photo:{role:'entrance'|'gallery';id:string}) {
  const row=await importedOrigin(pool,id);
  if(row.missing||!row.origin?.recordUrl)return reply.code(404).send({error:'source_photo_missing'});
  try{
    const body=await readEspeleoPtCavePhoto(row.origin.recordUrl,photo);
    if(!body)return reply.code(404).send({error:'source_photo_missing'});
    return reply.type(body.type).header('cache-control','private, max-age=3600').header('content-length',String(body.body.byteLength)).send(body.body);
  }catch{return reply.code(502).send({error:'source_photo_unavailable'});}
}

export function registerDiscoveryRoutes(input:{server:FastifyInstance;pool:DatabasePool;sharedClimbing?:ClimbingClient;climbingCredential?:(request:FastifyRequest)=>string;sharedGeography?:GeographyClient;places:RockdevPlaceService;
  authorize:Authorize;domainError:(error:unknown,reply:FastifyReply)=>FastifyReply;
  serviceAuthorized:(request:FastifyRequest)=>boolean;mediaGateway:RockdevMediaGateway|undefined;service:DiscoveryService;mapIndex?:DiscoveryMapIndex}) {
  const {server,pool,authorize,domainError,service}=input;
  const selectionRead=async<T>(read:(client:import('pg').PoolClient)=>Promise<T>)=>{
    const client=await pool.connect();
    try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query('SET LOCAL statement_timeout=10000');const result=await read(client);await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  };
  const cameraRead=async(reply:FastifyReply,read:(signal:AbortSignal)=>Promise<unknown>)=>{
    const controller=new AbortController();
    const disconnected=()=>{if(!reply.raw.writableFinished)controller.abort();};
    reply.raw.once('close',disconnected);
    try {return await read(controller.signal);}
    catch(error){if(controller.signal.aborted)return reply;throw error;}
    finally {reply.raw.off('close',disconnected);}
  };
  const search=new GeographicSearchService(pool,input.places,input.sharedGeography),observations=new DiscoveryObservationService(pool,service.learning,input.places.correctFromObservation.bind(input.places));
  const route=(method:"get"|"post",path:string,permission:RockdevPermissionKey,handler:(request:FastifyRequest,reply:FastifyReply,actor:RockdevActor)=>Promise<unknown>,bodyLimit=8*1024**2)=>{
    server[method](path,{bodyLimit},async(request,reply)=>authorize(request,reply,permission,async actor=>{
      try{if(input.sharedGeography){const forwarded=geographyRoute(input.sharedGeography,path,request,reply,actor.topomareUserId);if(forwarded)return await forwarded;}const result=await handler(request,reply,actor);
        if(method==='post'&&reply.statusCode<400){
          service.markStatusStale();
          if(path==='/v7/rockdev/detector/candidates/:id/review')mapIndex.invalidate([Id.parse(request.params).id]);
          if(path==='/v5/rockdev/detector/area-exclusions')mapIndex.invalidateAll();
          if(['/v1/rockdev/discovery/imports/:id/activate','/v1/rockdev/discovery/sources/:key/enabled','/v5/rockdev/detector/canaries'].includes(path))mapIndex.invalidateIdentities();
        }
        return result;}catch(error){return domainError(error,reply);}
    }));
  };
  // Opportunity counts for the map: whole countries and regions far out, counts on a fine grid in dense views
  // (user, 2026-11-13: opportunities group like every other marker). Served from memory; see discovery-map-index.ts.
  const mapIndex=input.mapIndex??new DiscoveryMapIndex(pool,locateMapAreas);
  route('post','/v1/rockdev/discovery/opportunity-sources','rockdev.view',async r=>savedOpportunitySources(pool,r.body));
  route('get','/v1/rockdev/discovery/sources','rockdev.view',async()=>discoverySources(pool));
  route('post','/v1/rockdev/discovery/sources','rockdev.admin',async(r,_reply,a)=>configureDiscoverySource(pool,a.topomareUserId,r.body));
  route('post','/v1/rockdev/discovery/sources/:key/enabled','rockdev.admin',async(r,_reply,a)=>toggleDiscoverySource(pool,a.topomareUserId,(r.params as {key:string}).key,r.body));
  route('post','/v1/rockdev/discovery/sources/:key/imports','rockdev.admin',async(r,_reply,a)=>requestDiscoveryImport(pool,a.topomareUserId,(r.params as {key:string}).key,r.body),34*1024**2);
  route('post','/v1/rockdev/discovery/imports/:id/activate','rockdev.admin',async(r,_reply,a)=>commandDiscoveryImport(pool,a.topomareUserId,Id.parse(r.params).id,'activate',r.body));
  route('post','/v1/rockdev/discovery/imports/:id/retry','rockdev.admin',async(r,_reply,a)=>commandDiscoveryImport(pool,a.topomareUserId,Id.parse(r.params).id,'retry',r.body));
  route('get','/v1/rockdev/scanning-plan','rockdev.view',async request=>{
    const query=z.object({previewRevision:z.coerce.number().int().positive().optional(),manualDetails:z.enum(['true','editable']).optional()}).strict().parse(request.query);
    // Old deployed browsers validate this response strictly. Keep the v1 wire
    // shape unless the caller explicitly requests manual queue details.
    const full=await scanningPlanStatus(pool,query.previewRevision);if(query.manualDetails==='editable')return full;
    const compatible={...full,manualBatches:full.manualBatches.map(({withdrawnAt:_withdrawn,replacementRequestId:_replacement,...batch})=>batch)};
    if(query.manualDetails)return compatible;
    const {manualOrderGeneration:_generation,...status}=compatible;
    return {...status,manualBatches:status.manualBatches.map(({afterStageId:_stage,queuePosition:_position,cells:_cells,...batch})=>batch)};
  });
  route('get','/v1/rockdev/scanning-plan/cells','rockdev.view',async request=>scanningPreviewCells(pool,request.query));
  const retiredScanningPlan=async()=>discoveryFail('scanning_plan_retired','Automatic scanning plans were retired; use persistent manual selections');
  route('get','/v1/rockdev/scanning-plan/seed','rockdev.admin',retiredScanningPlan);
  route('post','/v1/rockdev/scanning-plan/preview','rockdev.admin',retiredScanningPlan);
  route('post','/v1/rockdev/scanning-plan/apply','rockdev.admin',retiredScanningPlan);
  route('post','/v1/rockdev/scanning-plan/resume','rockdev.admin',retiredScanningPlan);
  route('post','/v1/rockdev/scanning-plan/skips','rockdev.admin',async(request,_reply,actor)=>skipScanningCells(pool,actor.topomareUserId,request.body));
  route('post','/v1/rockdev/scanning-plan/manual','rockdev.admin',retiredScanningPlan);
  route('get','/v2/rockdev/scanning/sources','rockdev.admin',async()=>listScanningSources(pool));
  route('get','/v1/rockdev/dataset-refresh','rockdev.admin',async(_request,reply)=>{reply.header('cache-control','private, no-store');return datasetRefreshStatus(pool,input.sharedGeography);});
  route('post','/v1/rockdev/dataset-refresh/:key/check','rockdev.admin',async(request,_reply,actor)=>
    requestDatasetCheck(pool,z.object({key:z.string()}).strict().parse(request.params).key,request.body,actor.topomareUserId,input.sharedGeography),8192);
  const landContext=new LandContextService(pool),cadastre=process.env.ROCKDEV_CADASTRAL_MODE==='prepare'?new LegacyCadastralContextService():new CadastralContextService(pool);
  const landOverlays=new LandOverlayService(landContext);
  route('get','/v1/rockdev/icnf-overlay','rockdev.view',async(_request,reply)=>{
    reply.header('cache-control','private, no-store');return selectionRead(icnfCatalog);
  });
  route('post','/v1/rockdev/icnf-overlay/identify','rockdev.view',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,()=>selectionRead(db=>identifyIcnf(db,request.body)),signal)),8192);
  route('get','/v1/rockdev/icnf-overlay/:releaseId/tiles/:z/:x/:y.mvt','rockdev.view',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,async()=>reply.header('cache-control','private, no-store').type('application/vnd.mapbox-vector-tile')
      .send(await selectionRead(db=>icnfTile(db,request.params))),signal)));
  route('post','/v1/rockdev/land-context','rockdev.view',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,()=>landContext.context(request.body),signal)),8192);
  route('post','/v1/rockdev/cadastral-context','rockdev.view',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,()=>cadastre.context(request.body,signal),signal)),8192);
  route('get','/v2/rockdev/land-datasets','rockdev.admin',async()=>landDatasetStatus(pool,2));
  route('post','/v2/rockdev/land-datasets/refresh','rockdev.admin',async(request,_reply,actor)=>requestLandRefresh(pool,request.body,actor.topomareUserId,2),8192);
  route('get','/v1/rockdev/land-datasets','rockdev.admin',async()=>landDatasetStatus(pool));
  route('post','/v1/rockdev/land-datasets/refresh','rockdev.admin',async(request,_reply,actor)=>requestLandRefresh(pool,request.body,actor.topomareUserId),8192);
  route('get','/v2/rockdev/overlays','rockdev.view',async(_request,reply)=>{
    reply.header('cache-control','private, no-store');return selectionRead(overlayDisplayCatalog);
  });
  const displayTileCache=overlayDisplayTileCache(pool);
  route('get','/v2/rockdev/overlays/:sourceId/:releaseId/tiles/:z/:x/:y.mvt','rockdev.view',async(request,reply)=>cameraRead(reply,signal=>
    budgetOverlayRead(pool,async()=>{const tile=await selectionRead(db=>overlayDisplayTile(db,request.params,request.query,true,displayTileCache));
      return reply.header('cache-control','private, no-store').header('x-rockdev-map-detail',String(tile.detail)).type('application/vnd.mapbox-vector-tile').send(tile.bytes);},signal)));
  route('get','/v1/rockdev/overlays','rockdev.view',async(_request,reply)=>{
    reply.header('cache-control','private, no-store');return selectionRead(async db=>{
      const base=await overlayCatalog(db);return {...base,layers:[...await landOverlayCatalog(db),...base.layers]};
    });
  });
  route('post','/v1/rockdev/overlays/install-icnf','rockdev.admin',async(request,_reply,actor)=>{
    z.object({}).strict().parse(request.body);return installIcnfOverlays(pool,actor.topomareUserId);
  });
  route('get','/v1/rockdev/overlays/features','rockdev.view',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,()=>selectionRead(db=>searchOverlayFeatures(db,request.query)),signal)));
  route('post','/v1/rockdev/overlays/identify','rockdev.view',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,()=>selectionRead(db=>identifyOverlayObjects(db,request.body)),signal)),32*1024);
  route('post','/v1/rockdev/overlays/object','rockdev.view',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,()=>selectionRead(async db=>(await resolveOverlayObject(db,request.body)).detail),signal)),8192);
  route('post','/v1/rockdev/overlays/preview','rockdev.admin',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,()=>selectionRead(db=>previewOverlayObjects(db,request.body)),signal)),64*1024);
  route('get','/v1/rockdev/overlays/:sourceId/:snapshotId/tiles/:z/:x/:y.mvt','rockdev.view',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,async()=>{
      const land=isLandOverlay((request.params as {sourceId:string}).sourceId);
      try{return reply.header('cache-control',land?'private, no-store':'private, max-age=300').type('application/vnd.mapbox-vector-tile')
        .send(await selectionRead(db=>land?landOverlays.tile(db,request.params,signal):overlayTile(db,request.params)));}
      catch(error){if(!(error instanceof LandOverlayDetailError))throw error;
        return reply.header('cache-control','private, no-store').header('x-rockdev-map-detail','zoom-in').type('application/vnd.mapbox-vector-tile').send(Buffer.alloc(0));}
    },signal)));
  // Dataset selection includes private uploaded sources, and remains admin-only.
  route('get','/v2/rockdev/scanning/datasets','rockdev.admin',async(_request,reply)=>{
    reply.header('cache-control','private, no-store');return selectionRead(db=>overlayCatalog(db,true));
  });
  route('get','/v2/rockdev/scanning/datasets/features','rockdev.admin',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,()=>selectionRead(db=>searchOverlayFeatures(db,request.query,true)),signal)));
  route('post','/v2/rockdev/scanning/datasets/identify','rockdev.admin',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,()=>selectionRead(db=>identifyOverlayObjects(db,request.body,undefined,true)),signal)),32*1024);
  route('post','/v2/rockdev/scanning/datasets/preview','rockdev.admin',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,()=>selectionRead(db=>previewScanningDataset(db,request.body)),signal)),64*1024);
  route('get','/v2/rockdev/scanning/datasets/:sourceId/:snapshotId/tiles/:z/:x/:y.mvt','rockdev.admin',async(request,reply)=>cameraRead(reply,signal=>
    budgetMapRead(pool,async()=>reply.header('cache-control','private, max-age=300').type('application/vnd.mapbox-vector-tile')
      .send(await selectionRead(db=>overlayTile(db,request.params,true))),signal)));
  route('post','/v2/rockdev/scanning/sources','rockdev.admin',async(request,_reply,actor)=>
    configureScanningSource(pool,actor.topomareUserId,request.body));
  route('post','/v2/rockdev/scanning/sources/refresh','rockdev.admin',async(request,_reply,actor)=>
    requestScanningSourceRefresh(pool,actor.topomareUserId,request.body));
  route('post','/v2/rockdev/scanning/sources/refresh/complete','rockdev.admin',async(request,_reply,actor)=>
    completeScanningSourceRefresh(pool,actor.topomareUserId,request.body),64*1024**2);
  route('post','/v2/rockdev/scanning/sources/refresh/fail','rockdev.admin',async(request,_reply,actor)=>
    failScanningSourceRefresh(pool,actor.topomareUserId,request.body));
  route('get','/v2/rockdev/scanning/source-features','rockdev.admin',async request=>selectionRead(c=>scanningSourceFeatures(c,request.query)));
  route('get','/v2/rockdev/scanning/selections','rockdev.admin',async request=>selectionRead(c=>listScanningSelections(c,request.query)));
  route('post','/v2/rockdev/scanning/selections','rockdev.admin',async(request,_reply,actor)=>
    commandScanningSelection(pool,actor.topomareUserId,request.body),16*1024**2);
  route('post','/v2/rockdev/scanning/selections/order','rockdev.admin',async(request,_reply,actor)=>
    orderScanningSelections(pool,actor.topomareUserId,request.body));
  route('post','/v2/rockdev/scanning/selections/control','rockdev.admin',async(request,_reply,actor)=>
    controlScanningSelectionQueue(pool,actor.topomareUserId,request.body));
  route('get','/v2/rockdev/scanning/selection-cells','rockdev.admin',async request=>selectionRead(c=>scanningSelectionCells(c,request.query)));
  route('get','/v1/rockdev/notifications','rockdev.view',async(request,reply,actor)=>{
    reply.header('cache-control','private, no-store');return scanningNotifications(pool,actor.topomareUserId,request.query);
  });
  route('post','/v1/rockdev/notifications/read','rockdev.view',async(request,_reply,actor)=>readScanningNotifications(pool,actor.topomareUserId,request.body));
  route("get","/v5/rockdev/search","rockdev.view",async(request,_reply,actor)=>search.search(actor.topomareUserId,request.query));
  route("get","/v6/rockdev/search","rockdev.view",async(request,_reply,actor)=>search.searchV6(actor.topomareUserId,request.query));
  route("get","/v5/rockdev/search/offline","rockdev.view",async(request,_reply,actor)=>search.offlineRegion(actor.topomareUserId,request.query));
  route('post','/v5/rockdev/detector/scanning/control','rockdev.admin',async(request,_reply,actor)=>controlDiscoveryScans(pool,actor.topomareUserId,request.body));
  route('post','/v5/rockdev/detector/scanning/cells','rockdev.admin',retiredScanningPlan);
  for(const [path,read] of [['selection',resolvePrioritySelection],['preview',previewPrioritySelection]] as const)
    route('post',`/v5/rockdev/detector/scanning/${path}`,'rockdev.admin',async(request,reply)=>cameraRead(reply,signal=>
      budgetMapRead(pool,()=>discoveryTransaction(pool,async c=>{await c.query('SET LOCAL statement_timeout=10000');return read(c,request.body);}),signal)));
  route('get','/v5/rockdev/detector/priorities','rockdev.admin',async request=>{
    const q=z.object({previewRevision:z.coerce.number().int().positive().optional()}).strict().parse(request.query);return priorityRulesStatus(pool,q.previewRevision);
  });
  route('post','/v5/rockdev/detector/priorities/preview','rockdev.admin',async(request,_reply,actor)=>previewPriorityRules(pool,actor.topomareUserId,request.body));
  route('post','/v5/rockdev/detector/priorities/apply','rockdev.admin',async(request,_reply,actor)=>applyPriorityRules(pool,actor.topomareUserId,request.body));
  route('get','/v5/rockdev/detector/priorities/regions','rockdev.admin',async()=>priorityRegions(pool));
  route('post','/v5/rockdev/detector/priorities/regions','rockdev.admin',async(request,_reply,actor)=>importPriorityRegion(pool,actor.topomareUserId,request.body));
  route("get","/v5/rockdev/detector/status","rockdev.view",async(request,reply)=>{
    const query=z.object({detail:z.enum(['learning-evidence','scanner-revisions']).optional()}).strict().parse(request.query);
    reply.header('cache-control','private, no-store');
    if(query.detail==='scanner-revisions')return service.scannerHistory();
    if(query.detail)return service.learning.evidence();
    const status=await service.status(),observed=service.statusObservedAt();
    if(observed)reply.header('x-rockdev-status-observed-at',observed);
    return status;
  });
  route('get','/v5/rockdev/detector/lidar-health','rockdev.admin',async(_request,reply)=>{
    reply.header('cache-control','private, no-store');return lidarPipelineHealth(pool);
  });
  route('post','/v5/rockdev/detector/canaries','rockdev.admin',async(request,_reply,actor)=>setCanaryCells(pool,actor.topomareUserId,request.body));
  route('post','/v5/rockdev/detector/canaries/scan','rockdev.admin',async(_request,_reply,actor)=>scanCanaryCells(pool,actor.topomareUserId));
  route("get","/v1/rockdev/detector/learning-evidence","rockdev.view",async(_request,reply)=>
    reply.header("cache-control","private, no-store").send(await service.learning.evidence()));
  route('get','/v5/rockdev/detector/feedback','rockdev.admin',async()=>discoveryFeedbackSettings(pool));
  route('post','/v5/rockdev/detector/feedback','rockdev.admin',async(request,_reply,actor)=>updateDiscoveryFeedbackSettings(pool,actor.topomareUserId,request.body));
  route('get','/v5/rockdev/detector/progress','rockdev.view',async(request,reply)=>reply.header('cache-control','private, no-store').send(await discoveryProgress(pool,request.query)));
  route('get','/v7/rockdev/detector/coverage','rockdev.view',async(request,reply)=>{
    reply.header('cache-control','private, no-store');return cameraRead(reply,signal=>discoveryScanCoverage(pool,request.query,undefined,signal));
  });
  route("get","/v6/rockdev/detector/candidates/map","rockdev.view",async(request,reply)=>cameraRead(reply,async signal=>{
    // Negotiate summaries through this catalogued, independently authorized map operation.
    const {summaryContract,...summaryQuery}=z.object({summaryContract:z.literal('1').optional()}).passthrough().parse(request.query);
    if(summaryContract){reply.header('cache-control','private, no-store');return mapIndex.summary(summaryQuery,service.mapObjects.bind(service),signal);}
    // Negotiate the expanded response on the existing independently authorized
    // read operation, just as place details negotiate their detail contract.
    const {detailContract,geometry,...query}=z.object({detailContract:z.enum(['8','9','10','11','13']).optional(),geometry:z.literal('footprint').optional()}).passthrough().parse(request.query);
    const full=await service.map(query,signal,{footprints:['10','11','13'].includes(detailContract??'')&&geometry==='footprint'});if(detailContract==='13')return full;
    const previousFull={...full,candidates:full.candidates.filter(c=>c.candidateKind!=='POTENTIAL_CLIFF')};
    if(detailContract==='11')return previousFull;
    const page={...previousFull,candidates:previousFull.candidates.filter(c=>!c.pipeline?.startsWith('CUSTOM_')&&c.areaType!=='UNCLASSIFIED').map(({sourceSummaries:_sources,...c})=>c)};
    if(detailContract==='10')return page;
    const scanner={...page,candidates:page.candidates.filter(c=>(c.pipeline??'LIDAR_SCANNER')==='LIDAR_SCANNER')
      .map(({pipeline:_p,areaType:_a,origin:_o,footprint:_f,...c})=>({...c,modalities:c.modalities.filter(m=>m!=='EXTERNAL')}))};
    if(detailContract==='9')return scanner;
    const compatible={...scanner,candidates:scanner.candidates.filter(c=>!['CLIMBING_FEATURE','SCOUTING_AREA','POTENTIAL_CLIFF'].includes(c.candidateKind)).map(({detectionEvidence:_e,...c})=>c)};
    if(detailContract==='8')return compatible;
    return {...compatible,candidates:compatible.candidates.map(({scannerRevision:_r,superseded:_s,...legacy})=>legacy)};
  }));
  route("get","/v6/rockdev/detector/candidates/:id","rockdev.view",async(request,reply)=>{
    // Platform's catalogue does not register the source-record or source-photo
    // paths, so the browser reads both through this authorized candidate route.
    const asked=z.object({
      detail:z.enum(['point-excerpt','source-record','source-photo']).optional(),
      sha256:Sha256Schema.optional(),
      role:z.enum(['entrance','gallery']).optional(),
      photoId:z.string().regex(/^\d{1,9}$/u).optional(),
      includeFeedback:z.enum(['true','false']).optional(),
      detailContract:z.enum(['8','9','10','11','12','13']).optional(),
    }).strict().parse(request.query);
    const id=Id.parse(request.params).id;
    if(asked.detail==='source-record'){
      reply.header('cache-control','private, no-store');
      return readImportedSourceRecord(pool,reply,id);
    }
    if(asked.detail==='source-photo'){
      const photo=z.object({role:z.enum(['entrance','gallery']),photoId:z.string().regex(/^\d{1,9}$/u)}).strict().parse({role:asked.role,photoId:asked.photoId});
      return sendImportedSourcePhoto(pool,reply,id,{role:photo.role,id:photo.photoId});
    }
    reply.header('cache-control','private, no-store');
    if(asked.detail==='point-excerpt')return service.pointExcerpt(id,Sha256Schema.parse(asked.sha256));
    const query=asked;
    const current=await service.candidate(id,['8','9','10','11','12','13'].includes(query.detailContract??''));
    if(!current)return reply.code(404).send({error:'candidate_missing'});
    if(query.detailContract==='13')return current;
    if(current.candidateKind==='POTENTIAL_CLIFF')return reply.code(409).send({error:'workspace_upgrade_required',minimumDetailContract:13});
    if(query.detailContract==='12')return current;
    if(current.pipeline?.startsWith('CUSTOM_')||current.areaType==='UNCLASSIFIED')return reply.code(409).send({error:'workspace_upgrade_required',minimumDetailContract:12});
    if(current.sources)current.sources=current.sources.filter(s=>!s.origin.pipeline.startsWith('CUSTOM_'));
    current.evidence=current.evidence.filter(e=>!e.pipeline?.startsWith('CUSTOM_'));
    if(query.detailContract==='11')return current;
    if(query.detailContract==='10'){const {sources:_sources,...published}=current;return published;}
    const candidate=scannerCompatibleCandidate(current);
    if(!candidate)return reply.code(409).send({error:'workspace_upgrade_required',minimumDetailContract:10});
    if(query.detailContract==='9')return candidate;
    if(['CLIMBING_FEATURE','SCOUTING_AREA','POTENTIAL_CLIFF'].includes(candidate.candidateKind))return reply.code(409).send({error:'workspace_upgrade_required',minimumDetailContract:9});
    const {detectionEvidence:_e,...previous}=candidate;
    if(query.detailContract==='8')return previous;
    // Cached clients retain their strict v6 response until they load the new UI.
    const {scannerRevision:_r,superseded:_s,scanFreshness:_f,...compatible}=previous;
    if(query.includeFeedback==='true')return compatible;
    const {rockfallFeedback:_,...legacy}=compatible;return legacy;
  });
  route('get','/v7/rockdev/detector/candidates/:id','rockdev.view',async(request,reply)=>{
    const current=await service.candidate(Id.parse(request.params).id,true);
    if(!current)return reply.code(404).send({error:'candidate_missing'});
    const candidate=scannerCompatibleCandidate(current);
    if(!candidate)return reply.code(409).send({error:'workspace_upgrade_required',minimumDetailContract:10});
    if(['CLIMBING_FEATURE','SCOUTING_AREA','POTENTIAL_CLIFF'].includes(candidate.candidateKind))return reply.code(409).send({error:'workspace_upgrade_required',minimumDetailContract:9});
    const {detectionEvidence:_e,scannerRevision:_r,superseded:_s,scanFreshness:_f,...compatible}=candidate;return compatible;
  });
  route('get','/v6/rockdev/detector/candidates/:id/source-record','rockdev.view',async(request,reply)=>{
    reply.header('cache-control','private, no-store');
    return readImportedSourceRecord(pool,reply,Id.parse(request.params).id);
  });
  // Source-record photographs stay on this response. Reviewing the candidate does not copy them into boulder media.
  route('get','/v6/rockdev/detector/candidates/:id/source-photo/:role/:photoId','rockdev.view',async(request,reply)=>{
    const params=z.object({id:UuidSchema,role:z.enum(['entrance','gallery']),photoId:z.string().regex(/^\d{1,9}$/u)}).strict().parse(request.params);
    return sendImportedSourcePhoto(pool,reply,params.id,{role:params.role,id:params.photoId});
  });
  route('get','/v7/rockdev/detector/candidates/:id/point-excerpt','rockdev.view',async(request,reply)=>{
    const query=z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().parse(request.query);
    reply.header('cache-control','private, no-store');return service.pointExcerpt(Id.parse(request.params).id,query.sha256);
  });
  route("post","/v7/rockdev/detector/candidates/:id/review","rockdev.location.create",async(request,_reply,actor)=>
    {const id=Id.parse(request.params).id;
      const retained=(await pool.query('SELECT evidence FROM rockdev.opportunity_conversion_intents WHERE candidate_id=$1 UNION ALL SELECT evidence FROM rockdev.opportunity_consumptions WHERE candidate_id=$1 LIMIT 1',[id])).rows[0];
      const candidate=retained?.evidence??await service.candidate(id,true);
      if(!candidate)return discoveryFail('candidate_missing','Opportunity is unavailable');
      if(!input.sharedClimbing||!input.climbingCredential)return discoveryFail('climbing_unavailable','Climbing owner is unavailable');
      const result=await reviewOpportunity(pool,input.sharedClimbing,input.climbingCredential(request),actor.topomareUserId,candidate,request.body);
      mapIndex.invalidateIdentities();return result;});
  route("get","/v6/rockdev/detector/places/:id/source","rockdev.view",async request=>
    (await pool.query(`WITH objects AS (
      SELECT object_id FROM rockdev.discovery_reviewed_objects WHERE place_id=$1
      UNION SELECT object_id FROM rockdev.discovery_boulder_links WHERE boulder_id=$1
      UNION SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1)
      SELECT c.id "candidateId",c.object_id "objectId" FROM objects o JOIN rockdev.discovery_candidates c ON c.object_id=o.object_id
      WHERE NOT rockdev.product_place_is_quarantined($1,$1)
      ORDER BY c.created_at DESC,c.id DESC LIMIT 1`,[Id.parse(request.params).id])).rows[0]??null);
  route("post","/v5/rockdev/detector/sources","rockdev.admin",async(request,_reply,actor)=>service.register(DiscoverySourceRegistrationSchema.parse(request.body),actor.topomareUserId));
  // Field-photo review writes are retired; immutable observation history remains readable.
  route("get","/v5/rockdev/detector/objects/:id/observations","rockdev.view",async request=>observations.observations(Id.parse(request.params).id));
  route("get","/v5/rockdev/detector/geology/reference","rockdev.view",async()=>discoveryGeologyReference());
  route("post","/v5/rockdev/detector/geology/snapshots","rockdev.admin",async(request,_reply,actor)=>
    importDiscoveryGeologySnapshot(pool,request.body,actor.topomareUserId),32*1024**2);
  route("get","/v5/rockdev/detector/learning/history","rockdev.admin",async()=>service.learning.history());
  for(const action of ["pause","rollback"] as const)route("post",`/v5/rockdev/detector/learning/${action}`,"rockdev.admin",async(request,_reply,actor)=>{
    if(action==="pause") {const b=z.object({modality:Modality,paused:z.boolean()}).strict().parse(request.body);return service.learning.control(actor.topomareUserId,b.modality,b.paused);}
    const b=z.object({modality:Modality}).strict().parse(request.body);
    return service.learning.rollback(actor.topomareUserId,b.modality);
  });
  route("post","/v5/rockdev/detector/area-exclusions","rockdev.admin",async(request,_reply,actor)=>{
    const b=z.object({id:UuidSchema,geography:RockdevGeoJsonPolygonSchema,reason:z.string().min(10).max(4000),supersedesId:UuidSchema.optional(),active:z.boolean().default(true)}).strict().parse(request.body);
    await pool.query(`INSERT INTO rockdev.discovery_area_exclusions(id,geography,reason,actor_user_id,supersedes_id,active)
      VALUES($1,ST_GeomFromGeoJSON($2),$3,$4,$5,$6)`,[b.id,JSON.stringify(b.geography),b.reason,actor.topomareUserId,b.supersedesId??null,b.active]);
    return {recorded:true,id:b.id};
  });
  const scanningSourceWorkerActor='00000000-0000-5000-8000-000000000268';
  server.get('/internal/v2/rockdev/scanning/source-refreshes',{bodyLimit:1024**2},async(request,reply)=>{
    reply.header('cache-control','no-store');
    if(!input.serviceAuthorized(request))return reply.code(401).send({error:'invalid_service_credential'});
    try{return await pendingScanningSourceRefreshes(pool,request.query);}catch(error){return domainError(error,reply);}
  });
  server.post('/internal/v2/rockdev/scanning/source-refreshes/complete',{bodyLimit:64*1024**2},async(request,reply)=>{
    reply.header('cache-control','no-store');
    if(!input.serviceAuthorized(request))return reply.code(401).send({error:'invalid_service_credential'});
    try{return await completeScanningSourceRefresh(pool,scanningSourceWorkerActor,request.body);}catch(error){return domainError(error,reply);}
  });
  server.post('/internal/v2/rockdev/scanning/source-refreshes/fail',{bodyLimit:1024**2},async(request,reply)=>{
    reply.header('cache-control','no-store');
    if(!input.serviceAuthorized(request))return reply.code(401).send({error:'invalid_service_credential'});
    try{return await failScanningSourceRefresh(pool,scanningSourceWorkerActor,request.body);}catch(error){return domainError(error,reply);}
  });
  for(const action of ["claim","heartbeat","failed","publish","register-source","register-scene","raw-touch","raw-missing","priority-refresh","retention-work","retention-authorize","retention-removed","temporary-artifact-work","temporary-artifact-authorize","temporary-artifact-removed"] as const)server.post(`/internal/v6/rockdev/discovery/${action}`,{bodyLimit:64*1024**2},async(request,reply)=>{
    reply.header("cache-control","no-store");
    if(!input.serviceAuthorized(request))return reply.code(401).send({error:"invalid_service_credential"});
    try {
      if(action==="priority-refresh")return advancePriorityEvaluation(pool,request.body);
      if(action==='temporary-artifact-work')return temporaryArtifactWork(pool);
      if(action==='temporary-artifact-authorize')return authorizeTemporaryArtifact(pool,request.body);
      if(action==='temporary-artifact-removed')return recordTemporaryArtifactRemoval(pool,request.body);
      if(action==='retention-work')return scratchRetentionWork(pool,request.body);
      if(action==='retention-authorize')return authorizeScratchRetention(pool,request.body);
      if(action==='retention-removed')return recordScratchRemoval(pool,request.body);
      if(action==="claim"){
        const body=z.object({serviceClass:z.enum(["foreground","background"]),
          capabilities:z.array(z.literal('PUBLISHED_RGB_OVERVIEWS_V1')).max(1).optional()}).strict().parse(request.body);
        return await service.claim(body.serviceClass,body.capabilities?.includes('PUBLISHED_RGB_OVERVIEWS_V1')??false)??reply.code(204).send();
      }
      if(action==="publish"){const result=await service.publish(request.body);mapIndex.invalidateIdentities();return result;}
      if(action==="register-source")return await service.register(request.body,null);
      if(action==="register-scene")return await service.learning.registerScene(request.body);
      if(action==="raw-missing") {const b=z.object({sourceManifestSha256:Sha256Schema,fileName:z.string().max(200)}).strict().parse(request.body);return await new NationalRawAssetsService(pool).missing(b.sourceManifestSha256,b.fileName);}
      if(action==="raw-touch") {const b=z.object({sourceManifestSha256:Sha256Schema,fileNames:z.array(z.string().max(200)).max(200)}).strict().parse(request.body);await new NationalRawAssetsService(pool).touch(b.sourceManifestSha256,b.fileNames);return {recorded:true};}
      if(action==="failed") {const b=z.object({jobId:UuidSchema,leaseId:UuidSchema,code:z.string().min(1).max(120)}).strict().parse(request.body);return await service.failed(b.jobId,b.leaseId,b.code);}
      const b=z.object({jobId:UuidSchema,leaseId:UuidSchema,progress:DiscoveryWorkerProgressSchema.optional()}).strict().parse(request.body);return {active:await service.heartbeat(b.jobId,b.leaseId,b.progress)};
    }catch(error){return domainError(error,reply);}
  });
}
