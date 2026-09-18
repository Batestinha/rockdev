import {priorityRulesStatus,previewPriorityRules,applyPriorityRules,advancePriorityEvaluation,priorityRegions,importPriorityRegion} from './discovery-priority-service.js';
import { createReadStream } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  UuidSchema, RockdevDetectorEvidenceIntentRequestSchema, GeographicBoundsSchema,
  DiscoverySourceRegistrationSchema,
  RockdevGeoJsonPolygonSchema, Sha256Schema,
  DiscoveryRasterSourceSchema,
  DiscoveryWorkerProgressSchema,
  DiscoveryPixelBoxSchema,DiscoveryLearnedKindSchema,
  type RockdevPermissionKey,
} from "@topomare/rockdev-contracts";
import type { RockdevActor, PlatformCredential } from "../platform-rockdev-authorization-provider.js";
import type { DatabasePool } from "../database.js";
import type { RockdevMediaGateway } from "./photo-service.js";
import type { RockdevPlaceService } from "./place-service.js";
import { GeographicSearchService } from "./geographic-search-service.js";
import { DiscoveryService } from "./discovery-service.js";
import { DiscoveryEvidenceService } from "./discovery-evidence-service.js";
import { DiscoveryObservationService } from "./discovery-observation-service.js";
import { discoveryGeologyReference, importDiscoveryGeologySnapshot } from "./discovery-geology-import.js";
import { NationalRawAssetsService } from "./national-raw-assets-service.js";
import {discoveryScanCoverage,discoveryProgress} from './discovery-progress-service.js';
import { discoveryDigest, discoveryFail, discoveryTransaction } from "./discovery-support.js";

import {controlDiscoveryScans,requestManualDiscoveryScans} from "./discovery-scan-controls.js";
import {resolvePrioritySelection,previewPrioritySelection} from './discovery-selection-service.js';
import {budgetMapRead} from './map-read-budget.js';
import {scratchRetentionWork,authorizeScratchRetention,recordScratchRemoval} from './discovery-storage-service.js';

type Authorize=<T>(request:FastifyRequest,reply:FastifyReply,permission:RockdevPermissionKey,
  operation:(actor:RockdevActor,credential:PlatformCredential)=>Promise<T>)=>Promise<T|FastifyReply>;
const Id=z.object({id:UuidSchema}).strict();
const SceneId=z.object({id:z.string().min(1).max(200)}).strict();
const Modality=z.enum(["LIDAR","VISUAL"]);

export function registerDiscoveryRoutes(input:{server:FastifyInstance;pool:DatabasePool;places:RockdevPlaceService;
  authorize:Authorize;domainError:(error:unknown,reply:FastifyReply)=>FastifyReply;
  serviceAuthorized:(request:FastifyRequest)=>boolean;mediaGateway:RockdevMediaGateway|undefined;service:DiscoveryService}) {
  const {server,pool,authorize,domainError,service}=input;
  const cameraRead=async(reply:FastifyReply,read:(signal:AbortSignal)=>Promise<unknown>)=>{
    const controller=new AbortController();
    const disconnected=()=>{if(!reply.raw.writableFinished)controller.abort();};
    reply.raw.once('close',disconnected);
    try {return await read(controller.signal);}
    catch(error){if(controller.signal.aborted)return reply;throw error;}
    finally {reply.raw.off('close',disconnected);}
  };
  const search=new GeographicSearchService(pool,input.places),evidence=new DiscoveryEvidenceService(pool,input.mediaGateway),observations=new DiscoveryObservationService(pool,service.learning,input.places.correctFromObservation.bind(input.places));
  const route=(method:"get"|"post",path:string,permission:RockdevPermissionKey,handler:(request:FastifyRequest,reply:FastifyReply,actor:RockdevActor)=>Promise<unknown>,bodyLimit=8*1024**2)=>{
    server[method](path,{bodyLimit},async(request,reply)=>authorize(request,reply,permission,async actor=>{
      try{return await handler(request,reply,actor);}catch(error){return domainError(error,reply);}
    }));
  };
  route("get","/v5/rockdev/search","rockdev.view",async(request,_reply,actor)=>search.search(actor.topomareUserId,request.query));
  route("get","/v5/rockdev/search/offline","rockdev.view",async(request,_reply,actor)=>search.offlineRegion(actor.topomareUserId,request.query));
  route('post','/v5/rockdev/detector/scanning/control','rockdev.admin',async(request,_reply,actor)=>controlDiscoveryScans(pool,actor.topomareUserId,request.body));
  route('post','/v5/rockdev/detector/scanning/cells','rockdev.admin',async(request,_reply,actor)=>requestManualDiscoveryScans(pool,actor.topomareUserId,request.body));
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
  route("get","/v5/rockdev/detector/status","rockdev.view",async()=>service.status());
  route('get','/v5/rockdev/detector/progress','rockdev.view',async(_request,reply)=>reply.header('cache-control','private, no-store').send(await discoveryProgress(pool)));
  route('get','/v7/rockdev/detector/coverage','rockdev.view',async(request,reply)=>{
    reply.header('cache-control','private, no-store');return cameraRead(reply,signal=>discoveryScanCoverage(pool,request.query,undefined,signal));
  });
  route("get","/v6/rockdev/detector/candidates/map","rockdev.view",async(request,reply)=>cameraRead(reply,signal=>service.map(request.query,signal)));
  route("get","/v6/rockdev/detector/candidates/:id","rockdev.view",async(request,reply)=>
    await service.candidate(Id.parse(request.params).id)??reply.code(404).send({error:"candidate_missing"}));
  route("post","/v7/rockdev/detector/candidates/:id/review","rockdev.location.create",async(request,_reply,actor)=>
    input.places.reviewDiscoveryCandidate(actor.topomareUserId,Id.parse(request.params).id,request.body));
  route("get","/v6/rockdev/detector/places/:id/source","rockdev.view",async request=>
    (await pool.query('SELECT candidate_id "candidateId",object_id "objectId" FROM rockdev.discovery_place_reviews WHERE place_id=$1',[Id.parse(request.params).id])).rows[0]??null);
  route("post","/v5/rockdev/detector/sources","rockdev.admin",async(request,_reply,actor)=>service.register(DiscoverySourceRegistrationSchema.parse(request.body),actor.topomareUserId));
  route("post","/v5/rockdev/detector/objects","rockdev.view",async(request,_reply,actor)=>observations.createObject(actor.topomareUserId,request.body));
  route("post","/v5/rockdev/detector/observations","rockdev.view",async(request,_reply,actor)=>observations.observe(actor.topomareUserId,request.body));
  route("get","/v5/rockdev/detector/objects/:id/observations","rockdev.view",async request=>observations.observations(Id.parse(request.params).id));
  route("post","/v5/rockdev/detector/objects/:id/evidence","rockdev.view",async(request,_reply,actor)=>
    evidence.createEvidenceIntent(actor.topomareUserId,Id.parse(request.params).id,RockdevDetectorEvidenceIntentRequestSchema.parse(request.body)));
  route("post","/v5/rockdev/detector/evidence/:id/complete","rockdev.view",async(request,_reply,actor)=>
    evidence.completeEvidence(actor.topomareUserId,Id.parse(request.params).id,z.object({}).strict().parse(request.body)));
  route("get","/v5/rockdev/detector/scenes","rockdev.view",async request=>{
    const q=z.object({...GeographicBoundsSchema.innerType().shape,modality:Modality.optional()}).strict().parse(request.query);
    return service.learning.scenes(q,q.modality);
  });
  route("get","/v5/rockdev/detector/scenes/:id","rockdev.view",async(request,reply)=>
    await service.learning.scene(SceneId.parse(request.params).id)??reply.code(404).send({error:"scene_missing"}));
  route("get","/v5/rockdev/detector/scenes/:id/preview","rockdev.view",async(request,reply)=>{
    const scene=await service.learning.scene(SceneId.parse(request.params).id);
    if(!scene?.preview)return reply.code(404).send({error:"preview_unavailable"});
    if(scene.preview.mediaType!=="image/png")discoveryFail("preview_type","preview must be a worker-generated PNG");
    const path=await service.learning.artifacts.verify(scene.preview);
    reply.type("image/png");return reply.send(createReadStream(path));
  });
  route("post","/v5/rockdev/detector/scenes/:id/annotations","rockdev.view",async(request,_reply,actor)=>
    service.learning.annotate(actor.topomareUserId,SceneId.parse(request.params).id,request.body));
  route("post","/v5/rockdev/detector/scenes/:id/mark","rockdev.view",async(request,_reply,actor)=>{
    const id=SceneId.parse(request.params).id;
    const b=z.object({requestId:UuidSchema,expectedSceneRevision:z.number().int().nonnegative(),box:DiscoveryPixelBoxSchema,
      kind:DiscoveryLearnedKindSchema,presence:z.boolean(),objectId:UuidSchema.optional(),boulderId:UuidSchema.optional(),
      expectedObjectRevision:z.number().int().nonnegative().optional(),notes:z.string().max(4000).default("")}).strict().parse(request.body);
    return discoveryTransaction(pool,async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const sha=discoveryDigest({actor:actor.topomareUserId,id,request:b});
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-mark:${b.requestId}`]);
      const replay=(await client.query<{request_sha256:string;response:unknown}>("SELECT request_sha256,response FROM rockdev.discovery_annotation_commands WHERE id=$1",[b.requestId])).rows[0];
      if(replay){if(replay.request_sha256!==sha)discoveryFail("mark_conflict","request ID identifies a different source annotation");return replay.response;}
      const scene=await service.learning.scene(id,client);
      if(!scene)discoveryFail("scene_missing","source scene is unavailable");
      if(scene.revision!==b.expectedSceneRevision)discoveryFail("annotation_revision","source scene changed; reload its annotations");
      if(b.box[2]>scene.scene.window.width||b.box[3]>scene.scene.window.height)discoveryFail("annotation_bounds","box is outside the source window");
      const [a,bb,c,d,e,f]=scene.transform;
      const xy=(x:number,y:number)=>{const column=x+scene.scene.window.column,row=y+scene.scene.window.row;return [a*column+bb*row+c,d*column+e*row+f] as [number,number];};
      const ring=[xy(b.box[0],b.box[1]),xy(b.box[2],b.box[1]),xy(b.box[2],b.box[3]),xy(b.box[0],b.box[3]),xy(b.box[0],b.box[1])];
      const geometry=(await client.query<{footprint:unknown;location:unknown}>(`SELECT ST_AsGeoJSON(g)::jsonb footprint,ST_AsGeoJSON(ST_PointOnSurface(g))::jsonb location
        FROM (SELECT ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1),$2::int),4326) g) q`,[JSON.stringify({type:"Polygon",coordinates:[ring]}),Number(scene.nativeCrs.slice(5))])).rows[0]!;
      const object=b.objectId?{objectId:b.objectId}:await observations.createObject(actor.topomareUserId,{requestId:b.requestId,kind:b.kind,
        location:geometry.location,footprint:geometry.footprint,...(b.boulderId?{boulderId:b.boulderId}:{})},client);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-observation:${object.objectId}`]);
      const physical=(await client.query<{initial_kind:string}>("SELECT initial_kind FROM rockdev.discovery_objects WHERE id=$1",[object.objectId])).rows[0];
      if(physical?.initial_kind==='CLIFF_TO_APRON')discoveryFail("search_area_annotation","Rockfall predictions identify search areas, not objects to teach");
      const current=(await client.query<{id:string;revision:number;presence:string;kind:string;method:string}>(`SELECT id,revision,presence,method,observation->>'kind' kind
        FROM rockdev.discovery_effective_observations WHERE object_id=$1`,[object.objectId])).rows[0];
      const revision=(await client.query<{revision:number}>("SELECT coalesce(max(revision),0)::int revision FROM rockdev.discovery_observations WHERE object_id=$1",[object.objectId])).rows[0]!.revision;
      if(b.expectedObjectRevision!==undefined&&revision!==b.expectedObjectRevision)discoveryFail("observation_revision","object was reviewed; reload its current observation");
      // A second modality can independently annotate the same current fact without invalidating the first modality.
      // Changing presence or kind creates a new immutable object revision and invalidates dependent training snapshots.
      const observed=current&&current.method!=="PLACE_STAGE"&&current.kind===b.kind&&current.presence===(b.presence?"PRESENT":"ABSENT")
        ? {observationId:current.id,revision:current.revision}
        : await observations.observe(actor.topomareUserId,{requestId:b.requestId,objectId:object.objectId,expectedRevision:revision,
          method:scene.scene.modality==="VISUAL"?"IMAGERY":"TERRAIN",presence:b.presence?"PRESENT":"ABSENT",kind:b.kind,
          location:geometry.location,footprint:geometry.footprint,sceneId:id,notes:b.notes,observedAt:new Date().toISOString()},client);
      const annotation={observationId:observed.observationId,objectId:object.objectId,revision:observed.revision,kind:b.kind,presence:b.presence,box:b.box};
      const annotations=scene.scene.annotations.filter(a=>a.objectId!==object.objectId).concat(annotation);
      const saved=await service.learning.annotate(actor.topomareUserId,id,{requestId:b.requestId,expectedRevision:scene.revision,
        fullyReviewed:false,reviewedRegions:scene.scene.reviewedRegions,annotations},client);
      const response={...saved,objectId:object.objectId,objectRevision:observed.revision};
      await client.query(`INSERT INTO rockdev.discovery_annotation_commands(id,actor_user_id,request_sha256,response) VALUES($1,$2,$3,$4)`,
        [b.requestId,actor.topomareUserId,sha,JSON.stringify(response)]);
      return response;
    });
  });
  route("post","/v5/rockdev/detector/scan-area","rockdev.view",async(request,_reply,actor)=>{
    const bounds=GeographicBoundsSchema.parse(request.body);
    if((bounds.east-bounds.west)*(bounds.north-bounds.south)>0.01)discoveryFail("scan_area_bound","choose a study area smaller than approximately100km²");
    const sources=await pool.query<{manifest:unknown;modality:string;territory:string;geometry:unknown}>(`SELECT manifest,modality,territory,
      ST_AsGeoJSON(ST_Envelope(ST_Intersection(geography,ST_MakeEnvelope($1,$2,$3,$4,4326))))::jsonb geometry
      FROM rockdev.discovery_sources WHERE ST_Intersects(geography,ST_MakeEnvelope($1,$2,$3,$4,4326)) ORDER BY created_at DESC LIMIT 32`,
      [bounds.west,bounds.south,bounds.east,bounds.north]);
    let queued=0;
    for(const source of sources.rows) {const result=await service.register({source:DiscoveryRasterSourceSchema.parse(source.manifest),modality:source.modality,territory:source.territory,geography:source.geometry,priority:100},actor.topomareUserId);queued+=result.queued;}
    return {queued,sourceCount:sources.rows.length,message:sources.rows.length?"Source windows and discovery work queued.":"Native analysis sources are not registered for this area yet."};
  });
  route("get","/v5/rockdev/detector/geology/reference","rockdev.view",async()=>discoveryGeologyReference());
  route("post","/v5/rockdev/detector/geology/snapshots","rockdev.admin",async(request,_reply,actor)=>
    importDiscoveryGeologySnapshot(pool,request.body,actor.topomareUserId),32*1024**2);
  route("get","/v5/rockdev/detector/learning/history","rockdev.admin",async()=>service.learning.history());
  for(const action of ["train","pause","rollback"] as const)route("post",`/v5/rockdev/detector/learning/${action}`,"rockdev.admin",async(request,_reply,actor)=>{
    if(action==="pause") {const b=z.object({modality:Modality,paused:z.boolean()}).strict().parse(request.body);return service.learning.control(actor.topomareUserId,b.modality,b.paused);}
    const b=z.object({modality:Modality}).strict().parse(request.body);
    return action==="train"?service.learning.freeze(b.modality,actor.topomareUserId):service.learning.rollback(actor.topomareUserId,b.modality);
  });
  route("post","/v5/rockdev/detector/area-exclusions","rockdev.admin",async(request,_reply,actor)=>{
    const b=z.object({id:UuidSchema,geography:RockdevGeoJsonPolygonSchema,reason:z.string().min(10).max(4000),supersedesId:UuidSchema.optional(),active:z.boolean().default(true)}).strict().parse(request.body);
    await pool.query(`INSERT INTO rockdev.discovery_area_exclusions(id,geography,reason,actor_user_id,supersedes_id,active)
      VALUES($1,ST_GeomFromGeoJSON($2),$3,$4,$5,$6)`,[b.id,JSON.stringify(b.geography),b.reason,actor.topomareUserId,b.supersedesId??null,b.active]);
    return {recorded:true,id:b.id};
  });
  for(const action of ["claim","heartbeat","failed","publish","register-source","register-scene","raw-touch","raw-missing","priority-refresh","retention-work","retention-authorize","retention-removed"] as const)server.post(`/internal/v6/rockdev/discovery/${action}`,{bodyLimit:64*1024**2},async(request,reply)=>{
    reply.header("cache-control","no-store");
    if(!input.serviceAuthorized(request))return reply.code(401).send({error:"invalid_service_credential"});
    try {
      if(action==="priority-refresh")return advancePriorityEvaluation(pool,request.body);
      if(action==='retention-work')return scratchRetentionWork(pool,request.body);
      if(action==='retention-authorize')return authorizeScratchRetention(pool,request.body);
      if(action==='retention-removed')return recordScratchRemoval(pool,request.body);
      if(action==="claim"){z.object({}).strict().parse(request.body);return await service.claim()??reply.code(204).send();}
      if(action==="publish")return await service.publish(request.body);
      if(action==="register-source")return await service.register(request.body,null);
      if(action==="register-scene")return await service.learning.registerScene(request.body);
      if(action==="raw-missing") {const b=z.object({sourceManifestSha256:Sha256Schema,fileName:z.string().max(200)}).strict().parse(request.body);return await new NationalRawAssetsService(pool).missing(b.sourceManifestSha256,b.fileName);}
      if(action==="raw-touch") {const b=z.object({sourceManifestSha256:Sha256Schema,fileNames:z.array(z.string().max(200)).max(200)}).strict().parse(request.body);await new NationalRawAssetsService(pool).touch(b.sourceManifestSha256,b.fileNames);return {recorded:true};}
      if(action==="failed") {const b=z.object({jobId:UuidSchema,leaseId:UuidSchema,code:z.string().min(1).max(120)}).strict().parse(request.body);return await service.failed(b.jobId,b.leaseId,b.code);}
      const b=z.object({jobId:UuidSchema,leaseId:UuidSchema,progress:DiscoveryWorkerProgressSchema.optional()}).strict().parse(request.body);return {active:await service.heartbeat(b.jobId,b.leaseId,b.progress)};
    }catch(error){return domainError(error,reply);}
  });
}
