import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  DiscoveryRasterSourceSchema, DiscoveryTrainingSnapshotSchema,
  type DiscoveryArtifact, type GeologicalAssessment, type GeologicalEvidence,
} from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../src/database.js";
import { createServer } from "../src/server.js";
import { DiscoveryEvidenceService } from "../src/rockdev/discovery-evidence-service.js";
import { DiscoveryObservationService } from "../src/rockdev/discovery-observation-service.js";
import { DiscoveryService } from "../src/rockdev/discovery-service.js";
import { RockdevPlaceService } from "../src/rockdev/place-service.js";
import type { RockdevMediaGateway } from "../src/rockdev/photo-service.js";
import {applyUseFeedback} from "../src/rockdev/discovery-use-feedback.js";
import { pendingHumanFindSources, queueHumanFindSources } from "../src/rockdev/discovery-human-finds.js";
import { pendingDiscoveryReconciliation, reconcileDiscoveryScans } from "../src/rockdev/discovery-scan-reconciliation.js";
import { discoveryDigest, discoveryUuid } from "../src/rockdev/discovery-support.js";
import { discoveryScanConfiguration } from "../src/rockdev/discovery-scan-policy.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const headers={authorization:"Bearer isolated-discovery-http-fixture"};
const empty={fullyReviewed:false,reviewedRegions:[],annotations:[]};
const metricBounds=[30720,-25088,31232,-24576] as const;

async function polygon(c:PoolClient,bounds:readonly number[]) {
  return (await c.query("SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g",[...bounds])).rows[0].g;
}
async function point(c:PoolClient,x:number,y:number) {
  return (await c.query("SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),3763),4326))::jsonb g",[x,y])).rows[0].g;
}
function http(pool:DatabasePool,actor:string,gateway?:RockdevMediaGateway) {
  // Only the external Platform authorization decision is a fixture. Every
  // discovery handler, transaction, evidence record and spatial query is real.
  const access={runAuthorized:async(_request:unknown,operation:(actor:unknown)=>Promise<unknown>)=>operation({topomareUserId:actor})};
  const server=createServer({pool,access:access as never,catalogProposals:{} as never,
    catalogEvidenceToken:"isolated-catalog-evidence-service-token-000001",
    rockdevMediaGateway:gateway,featureFlags:{spatialEpoch:true,dgtAcquisition:false,discovery:true}});
  server.log.level="silent";return server;
}
async function source(c:PoolClient,service:DiscoveryService,modality:"LIDAR"|"VISUAL",bounds:readonly number[]=metricBounds) {
  const manifest=DiscoveryRasterSourceSchema.parse({sourceId:`isolated-${modality}-${randomUUID()}`,sourceVersion:"fixture-v1",
    nativeCrs:"EPSG:3763",resolutionMetres:modality==="LIDAR"?.5:.25,license:"Isolated fixture",attribution:"Fixture",
    analysisAllowed:true,assets:[{fileName:"source.tif",sha256:discoveryDigest(randomUUID()),byteSize:128,metricBounds:bounds}]});
  const geography=await polygon(c,bounds);
  const result=await service.register({source:manifest,modality,territory:"MAINLAND",geography,priority:0},null);
  return {manifest,geography,...result};
}
async function artifact(root:string,identity="fixture"):Promise<DiscoveryArtifact> {
  // Inert bytes exercise content-addressed artifact verification; raster
  // decoding itself is covered by the native/learning Python tests.
  const bytes=Buffer.from(`isolated retained source-window bytes: ${identity}`);
  const sha256=createHash("sha256").update(bytes).digest("hex"),key=`discovery/artifacts/sha256/${sha256.slice(0,2)}/${sha256}`;
  const path=join(root,key);await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);
  return {key,sha256,byteSize:bytes.length,mediaType:"application/octet-stream"};
}
async function scene(c:PoolClient,service:DiscoveryService,root:string,modality:"LIDAR"|"VISUAL",
  retainedSource?:Awaited<ReturnType<typeof source>>,bounds:readonly number[]=[30784,-24896,30912,-24768]) {
  const registered=retainedSource??await source(c,service,modality),sceneId=`scene-${randomUUID()}`;
  const resolution=registered.manifest.resolutionMetres;
  await service.learning.registerScene({scene:{sceneId,areaId:"assigned-by-server",spatialGroup:"assigned-by-server",partition:"TRAIN",
    modality,sourceId:registered.manifest.sourceId,sourceSha256:registered.sourceManifestSha256,
    annotationSha256:discoveryDigest(empty),raster:await artifact(root,`${registered.manifest.sourceId}:${bounds}`),
    window:{column:0,row:0,width:Math.round((bounds[2]!-bounds[0]!)/resolution),height:Math.round((bounds[3]!-bounds[1]!)/resolution)},...empty},
    nativeCrs:"EPSG:3763",transform:[resolution,0,bounds[0],0,-resolution,bounds[3]],bounds:await polygon(c,bounds)});
  return (await service.learning.scene(sceneId))!;
}

describe.skipIf(!file)("discovery observations and human learning sources (isolated PostGIS)",()=>{
  it("removes source-marking, scene-review and manual-training HTTP workflows",async()=>{
    await discoveryDatabaseFixture(file!,async(_c,pool)=>{
      const server=http(pool,randomUUID());
      try {
        for(const path of ["objects","scenes/fixture/mark","scenes/fixture/annotations","scan-area","learning/train","observations",`objects/${randomUUID()}/evidence`,`evidence/${randomUUID()}/complete`]){
          const response=await server.inject({method:"POST",url:`/v5/rockdev/detector/${path}`,headers,payload:{}});
          expect(response.statusCode,path).toBe(404);
        }
      }finally{await server.close();}
    });
  });

  it("binds scene geometry to native pixels and source identity under the runtime API role",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-discovery-scene-binding-test-"));
    vi.stubEnv("ROCKDEV_DISCOVERY_DATA_ROOT",root);
    try {await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query("SET LOCAL ROLE rockdev_api");
      const service=new DiscoveryService(pool),valid=await scene(c,service,root,"VISUAL");
      const {revision:_,...registration}=valid;
      const mutations:Array<[string,(input:typeof registration)=>void]>=[
        ["scene_transform_binding",input=>{input.transform[0]=0;}],
        ["scene_transform_binding",input=>{input.transform[4]=.25;}],
        ["scene_geometry_binding",input=>{input.transform[2]+=1;}],
        ["scene_geometry_binding",input=>{input.scene.window.column=1;}],
        ["scene_geometry_binding",input=>{input.scene.window.width-=1;}],
        ["scene_source_binding",input=>{input.scene.sourceId="different-source";}],
        ["scene_source_binding",input=>{input.nativeCrs="EPSG:5014";}],
      ];
      for(const [code,mutate] of mutations) {
        const input=structuredClone(registration);input.scene.sceneId=`invalid-${randomUUID()}`;mutate(input);
        await expect(service.learning.registerScene(input,undefined,true)).rejects.toMatchObject({code});
        expect((await c.query("SELECT id FROM rockdev.discovery_scenes WHERE id=$1",[input.scene.sceneId])).rowCount).toBe(0);
      }
      expect((await service.learning.scene(valid.scene.sceneId))?.scene.window.width).toBe(512);
      await c.query("RESET ROLE");
    });} finally {vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
  },30_000);

  it("preserves historical field evidence binding and observation reads after retiring writes",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),photoSha=discoveryDigest(randomUUID()),observedAt=new Date(Date.now()-1000).toISOString();
      const gateway:RockdevMediaGateway={
        authorizeUpload:async()=>({uploadUrl:"https://protected-media.invalid/isolated-upload",uploadMethod:"PUT",requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/${photoSha.slice(0,2)}/${photoSha}`,sha256:photoSha,byteSize:100,
          mimeType:"image/jpeg",width:64,height:64,canonicalPixelSha256:discoveryDigest("decoded fixture pixels"),
          pixelDecoderSha256:discoveryDigest("fixture decoder"),verifiedAt:observedAt}),
        authorizeRead:async()=>{throw new Error("not exercised");},
      };
      const server=http(pool,actor,gateway);
      const evidenceService = new DiscoveryEvidenceService(pool,gateway);
      const observations = new DiscoveryObservationService(pool,new DiscoveryService(pool).learning);
      try {
        const location=await point(c,31000,-25000),footprint=await polygon(c,[30998,-25002,31002,-24998]);
        const objectId=randomUUID();
        await c.query("INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,'BOULDER',ST_GeomFromGeoJSON($2),ST_GeomFromGeoJSON($3))",[objectId,JSON.stringify(location),JSON.stringify(footprint)]);
        const upload=await evidenceService.createEvidenceIntent(actor,objectId,{mutationId:randomUUID(),fileName:"field.jpg",sha256:photoSha,
          byteSize:100,mimeType:"image/jpeg",width:64,height:64,capturedAt:observedAt});
        const completed=await evidenceService.completeEvidence(actor,upload.evidenceUploadId,{});
        const evidenceId=completed.evidenceId;
        expect(completed.blobSha256).toBe(photoSha);
        expect(await evidenceService.completeEvidence(actor,upload.evidenceUploadId,{})).toMatchObject({evidenceId,replayed:true});
        const evidence:GeologicalEvidence={evidenceId,sourceId:`field:${evidenceId}`,sourceSha256:photoSha,method:"FIELD_OBSERVATION",
          scope:"OBJECT",strength:"STRONG",description:"Complete footprint examined: fine sediment only, no coherent rock blocks.",
          observedAt,scaleDenominator:null,uncertainty:"Directly inspected exposed footprint."};
        const assessment:GeologicalAssessment={lithologies:[],contexts:[{kind:"VERIFIED_UNSUITABLE_ONLY",suitability:"UNSUITABLE",
          target:"OBJECT",completeMaterialCharacterization:true,evidence:[evidence]}],behavior:[],composition:"SINGLE",coverage:"COVERED",conflictingObjectEvidence:false};
        const observation={requestId:randomUUID(),objectId,expectedRevision:0,method:"FIELD",presence:"ABSENT",kind:"BOULDER",location,footprint,
          observedAt,evidenceId,gps:{location,accuracyMetres:4,observedAt},geologicalAssessment:assessment};
        const invalidEvidence=[{...evidence,sourceSha256:discoveryDigest("different photo")},{...evidence,sourceId:"an-unbound-survey"},
          {...evidence,evidenceId:randomUUID()},{...evidence,observedAt:new Date(Date.parse(observedAt)-1).toISOString()},
          {...evidence,scope:"UNIT"},{...evidence,method:"OBJECT_ANALYSIS"}];
        for(const invalid of invalidEvidence) {
          await expect(observations.observe(actor,{...observation,requestId:randomUUID(),geologicalAssessment:{...assessment,
            contexts:[{...assessment.contexts[0],evidence:[invalid]}]}})).rejects.toMatchObject({code:"geological_evidence_binding"});
        }
        expect((await c.query("SELECT id FROM rockdev.discovery_observations WHERE object_id=$1",[objectId])).rowCount).toBe(0);
        const foreignObject=randomUUID();
        await c.query("INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,'BOULDER',ST_GeomFromGeoJSON($2),ST_GeomFromGeoJSON($3))",[foreignObject,JSON.stringify(location),JSON.stringify(footprint)]);
        await expect(observations.observe(actor,{...observation,requestId:randomUUID(),objectId:foreignObject})).rejects.toMatchObject({code:"field_evidence_binding"});
        await expect(observations.observe(actor,{...observation,requestId:randomUUID(),gps:{...observation.gps,location:await point(c,31200,-25000)}})).rejects.toMatchObject({code:"gps_distance"});
        await expect(observations.observe(randomUUID(),observation)).rejects.toMatchObject({code:"field_evidence_binding"});
        const accepted=await observations.observe(actor,observation);
        expect(accepted).toMatchObject({objectId,revision:1,replayed:false});
        const assessed=(await c.query("SELECT geological_gate,excluded FROM rockdev.discovery_object_assessments WHERE observation_id=$1",[observation.requestId])).rows[0];
        expect(assessed.geological_gate).toMatchObject({decision:"NO_VETO",scoreContribution:0});expect(assessed.excluded).toBe(false);
        expect((await c.query("SELECT presence FROM rockdev.discovery_observations WHERE id=$1",[observation.requestId])).rows[0].presence).toBe("ABSENT");
        expect(await observations.observe(actor,observation)).toMatchObject({revision:1,replayed:true});
        const mixed=await observations.observe(actor,{...observation,requestId:randomUUID(),expectedRevision:1,presence:"UNCERTAIN",
          geologicalAssessment:{...assessment,composition:"MIXED",conflictingObjectEvidence:true}});
        expect((await c.query("SELECT geological_gate FROM rockdev.discovery_object_assessments WHERE observation_id=$1",[mixed.observationId])).rows[0].geological_gate)
          .toMatchObject({decision:"NO_VETO",scoreContribution:0});
        const history = await server.inject({method:"GET",url:`/v5/rockdev/detector/objects/${objectId}/observations`,headers});
        expect(history.statusCode,history.body).toBe(200);
        expect(history.body).toContain(evidenceId);
      } finally {await server.close();}
    });
  },30_000);

  it("queues both source modalities for manual boulders and refreshes feedback after relocation",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-discovery-human-find-test-"));
    vi.stubEnv("ROCKDEV_DISCOVERY_DATA_ROOT",root);
    try {await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),service=new DiscoveryService(pool),sha=discoveryDigest(randomUUID());
      if(!(await c.query("SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2")).rowCount)
        await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-fixture',$2)",[sha,actor]);
      const places=new RockdevPlaceService(pool,{check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:actor})} as never);
      const found=await places.createBoulder(actor,{mutationId:randomUUID(),name:"Human discovered fixture block",parentPlaceId:null,
        expectedParentAggregateRevision:null,location:await point(c,30803,-24787),positionSource:"MANUAL"});
      const unlocated=await places.createBoulder(actor,{mutationId:randomUUID(),name:"Unlocated fixture block",parentPlaceId:null,expectedParentAggregateRevision:null});
      const lidar=await source(c,service,"LIDAR"),visual=await source(c,service,"VISUAL");
      await c.query("UPDATE rockdev.national_processing_control SET paused=true");
      const queue=()=>queueHumanFindSources(c,(request,client,cause)=>service.register(request,null,client,cause));
      expect(await pendingHumanFindSources(c)).toBe(false);expect(await queue()).toBe(0);
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      expect(await pendingHumanFindSources(c)).toBe(true);expect(await queue()).toBe(2);
      const rows=(await c.query("SELECT * FROM rockdev.discovery_human_find_sources WHERE boulder_id=$1",[found.place.placeId])).rows;
      expect(rows).toHaveLength(2);expect(new Set(rows.map(row=>row.object_id)).size).toBe(1);
      expect(rows.map(row=>row.source_sha256).sort()).toEqual([lidar.sourceManifestSha256,visual.sourceManifestSha256].sort());
      expect((await c.query("SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1",[unlocated.place.placeId])).rowCount).toBe(0);
      expect((await c.query("SELECT id FROM rockdev.discovery_observations WHERE object_id=$1",[rows[0].object_id])).rowCount).toBe(1);
      const jobs=(await c.query("SELECT payload FROM rockdev.discovery_jobs WHERE priority=90 AND payload->'configuration'->>'preserveScenes'='true'")).rows;
      expect(jobs).toHaveLength(2);expect(jobs.some(row=>row.payload.terrain)).toBe(true);expect(jobs.some(row=>row.payload.imagery)).toBe(true);
      expect(jobs.every(row=>row.payload.configuration.humanFindBoulderId===found.place.placeId&&
        row.payload.configuration.humanFindGeometryRevision===found.place.geometryRevision)).toBe(true);
      // A later correction inside this same grid cell must issue fresh work,
      // even when both modalities have already completed their original scan.
      await c.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp() WHERE priority=90");
      expect(await pendingHumanFindSources(c)).toBe(false);expect(await queue()).toBe(0);
      const reviewed=await scene(c,service,root,"LIDAR",lidar),server=http(pool,actor);
      try {
      await applyUseFeedback(c,service.learning);
      const marked=(await service.learning.scene(reviewed.scene.sceneId))!;
      const snapshot=DiscoveryTrainingSnapshotSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-training-snapshot.v1",
        snapshotId:randomUUID(),cutoffAt:new Date().toISOString(),modality:"LIDAR",candidateKinds:["BOULDER"],scenes:[marked.scene]});
      const snapshotSha=discoveryDigest(snapshot),trainingJob=randomUUID(),workSha=discoveryDigest(randomUUID());
      await c.query("INSERT INTO rockdev.discovery_training_snapshots(id,modality,snapshot_sha256,snapshot) VALUES($1,'LIDAR',$2,$3)",
        [snapshot.snapshotId,snapshotSha,JSON.stringify(snapshot)]);
      await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory)
        VALUES($1,$2,'TRAIN',$3,$2,'MAINLAND')`,[trainingJob,workSha,JSON.stringify({snapshot,snapshotSha256:snapshotSha,
          configuration:{epochs:1,seed:1,learningRate:.001,maxSeconds:30,maxStepsPerRun:1}})]);
      expect((await c.query("SELECT object_id FROM rockdev.discovery_snapshot_objects WHERE snapshot_id=$1",[snapshot.snapshotId])).rows)
        .toEqual([{object_id:rows[0].object_id}]);
      expect(await service.learning.isStale(snapshot)).toBe(false);
      await c.query("UPDATE rockdev.boulders SET location=location,aggregate_revision=aggregate_revision+1 WHERE id=$1",[found.place.placeId]);
      expect((await c.query("SELECT id FROM rockdev.discovery_boulder_changes WHERE object_id=$1",[rows[0].object_id])).rowCount).toBe(0);
      const positioned=await places.positionBoulder(actor,found.place.placeId,{mutationId:randomUUID(),
        expectedAggregateRevision:found.place.aggregateRevision+1,expectedGeometryRevision:found.place.geometryRevision,
        location:await point(c,30883,-24787),positionSource:"MANUAL",reason:"Corrected the recorded block position from field GPS."});
      expect((await c.query("SELECT revision FROM rockdev.discovery_effective_observations WHERE object_id=$1",[rows[0].object_id])).rows).toEqual([{revision:2}]);
      expect(await service.learning.isStale(snapshot)).toBe(true);
      expect((await c.query("SELECT state,failure_code FROM rockdev.discovery_jobs WHERE id=$1",[trainingJob])).rows[0])
        .toEqual({state:"CANCELLED",failure_code:"recorded_boulder_corrected"});
      expect((await c.query("SELECT id FROM rockdev.discovery_scene_annotations WHERE scene_id=$1",[reviewed.scene.sceneId])).rowCount).toBe(1);
      expect((await c.query("SELECT id FROM rockdev.discovery_training_snapshots WHERE id=$1",[snapshot.snapshotId])).rowCount).toBe(1);
      await applyUseFeedback(c,service.learning);
      expect((await service.learning.scene(reviewed.scene.sceneId))!.scene.annotations[0]).toMatchObject({objectId:rows[0].object_id,revision:2});
      expect((await c.query("SELECT revision FROM rockdev.discovery_observations WHERE object_id=$1 ORDER BY revision",[rows[0].object_id])).rows)
        .toEqual([{revision:1},{revision:2}]);
      expect((await c.query("SELECT revision,presence FROM rockdev.discovery_effective_observations WHERE object_id=$1",[rows[0].object_id])).rows)
        .toEqual([{revision:2,presence:"PRESENT"}]);
      expect(await service.learning.isStale(snapshot)).toBe(true);
      expect(await pendingHumanFindSources(c)).toBe(true);expect(await queue()).toBe(2);
      const rescan=(await c.query(`SELECT state,payload FROM rockdev.discovery_jobs WHERE priority=90
        AND payload->'configuration'->>'humanFindBoulderId'=$1`,[found.place.placeId])).rows;
      expect(rescan.filter(job=>job.state==='COMPLETED')).toHaveLength(2);
      expect(rescan.filter(job=>job.state==='QUEUED'&&job.payload.configuration.humanFindGeometryRevision===positioned.place.geometryRevision),
        JSON.stringify(rescan.map(job=>({state:job.state,revision:job.payload.configuration.humanFindGeometryRevision})))).toHaveLength(2);
      const revised=(await c.query("SELECT geometry_revision,object_id FROM rockdev.discovery_human_find_sources WHERE boulder_id=$1",[found.place.placeId])).rows;
      expect(revised).toHaveLength(4);expect(new Set(revised.map(row=>Number(row.geometry_revision)))).toEqual(new Set([found.place.geometryRevision,positioned.place.geometryRevision]));
      expect(new Set(revised.map(row=>row.object_id)).size).toBe(1);
      await c.query("SAVEPOINT immutable_human_source");
      await expect(c.query("DELETE FROM rockdev.discovery_human_find_sources WHERE boulder_id=$1",[found.place.placeId])).rejects.toThrow("immutable");
      await c.query("ROLLBACK TO SAVEPOINT immutable_human_source");
      } finally {await server.close();}
    });} finally {vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
  },30_000);

  it("assigns geographic partitions at registration and enforces 100 m separation across their boundary",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-discovery-geographic-split-test-"));
    vi.stubEnv("ROCKDEV_DISCOVERY_DATA_ROOT",root);
    try {await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const partition=(x:number)=>{const bucket=parseInt(discoveryDigest(`EPSG:3763:${x}:-5`).slice(0,8),16)%100;
        return bucket<70?"TRAIN":bucket<85?"VALIDATION":"TEST";};
      let x=0;while(x<100&&(partition(x)!=="TRAIN"||partition(x+1)==="TRAIN"))x++;
      expect(x).toBeLessThan(100);
      const boundary=(x+1)*5000,service=new DiscoveryService(pool);
      const registered=await source(c,service,"LIDAR",[boundary-512,-25088,boundary+512,-24576]);
      const left=await scene(c,service,root,"LIDAR",registered,[boundary-129,-24896,boundary-1,-24768]);
      expect(left.scene.partition).toBe("TRAIN");expect(left.scene.areaId).toBe(left.scene.spatialGroup);
      await expect(scene(c,service,root,"LIDAR",registered,[boundary+1,-24896,boundary+129,-24768]))
        .rejects.toMatchObject({code:"spatial_partition_conflict"});
      const separated=await scene(c,service,root,"LIDAR",registered,[boundary+128,-24896,boundary+256,-24768]);
      expect(separated.scene.partition).toBe(partition(x+1));expect(separated.scene.partition).not.toBe("TRAIN");
      expect((await c.query("SELECT id FROM rockdev.discovery_scenes WHERE source_sha256=$1",[registered.sourceManifestSha256])).rowCount).toBe(2);
    });} finally {vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
  },30_000);

  it("replaces obsolete model-bound scan work once and preserves independent modality work",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),lidar=await source(c,service,"LIDAR"),visual=await source(c,service,"VISUAL");
      const prior=(await c.query("SELECT id,payload FROM rockdev.discovery_jobs WHERE payload->'imagery'->'source'->>'sourceId'=$1",[visual.manifest.sourceId])).rows[0];
      await c.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",[prior.id,randomUUID()]);
      const activation=randomUUID();
      // A null model is the supported rollback-to-bootstrap activation; its
      // revision must still supersede scans bound to the previous activation.
      await c.query("INSERT INTO rockdev.discovery_model_activations(id,modality,reason) VALUES($1,'VISUAL','Isolated rollback fixture')",[activation]);
      expect(await pendingDiscoveryReconciliation(c)).toBe(true);
      expect(await reconcileDiscoveryScans(c)).toBe(1);
      expect((await c.query("SELECT state FROM rockdev.discovery_jobs WHERE id=$1",[prior.id])).rows[0]?.state).toBe("RUNNING");
      await c.query("UPDATE rockdev.discovery_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[prior.id]);
      expect(await reconcileDiscoveryScans(c)).toBe(0);
      const visualJobs=(await c.query("SELECT id,state,lease_id,payload FROM rockdev.discovery_jobs WHERE payload->'imagery'->'source'->>'sourceId'=$1",[visual.manifest.sourceId])).rows;
      expect(visualJobs).toHaveLength(2);
      expect(visualJobs.find(row=>row.id===prior.id)).toMatchObject({state:"CANCELLED",lease_id:null});
      const replacement=visualJobs.find(row=>row.id!==prior.id)!;
      expect(replacement).toMatchObject({state:"QUEUED",payload:{configuration:{modelRevision:activation},models:{}}});
      expect(replacement.payload.imagery).toEqual(prior.payload.imagery);
      expect((await c.query("SELECT state FROM rockdev.discovery_jobs WHERE payload->'terrain'->'source'->>'sourceId'=$1",[lidar.manifest.sourceId])).rows)
        .toEqual([{state:"QUEUED"}]);
      expect(await pendingDiscoveryReconciliation(c)).toBe(false);expect(await reconcileDiscoveryScans(c)).toBe(0);
    });
  },30_000);

  it.each(["LIDAR","VISUAL"] as const)("rescans completed %s source cells once when inference policy changes without rewriting old evidence",async modality=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),registered=await source(c,service,modality);
      const prior=(await c.query(`SELECT id,payload FROM rockdev.discovery_jobs
        WHERE coalesce(payload->'imagery'->'source'->>'sourceId',payload->'terrain'->'source'->>'sourceId')=$1`,[registered.manifest.sourceId])).rows[0];
      const oldPayload={...prior.payload,configuration:{...prior.payload.configuration,policyVersion:"discovery-v5.6",preserveScenes:true}};
      // A retained completed old job is immutable history; reconciliation must
      // issue a new request and keep the old one available until it completes.
      const oldSha=discoveryDigest({kind:"SCAN",payload:oldPayload}),oldId=discoveryUuid(oldSha);
      await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority,state,completed_at)
        VALUES($1,$2,'SCAN',$3,$2,'MAINLAND',0,'COMPLETED',clock_timestamp())`,[oldId,oldSha,JSON.stringify(oldPayload)]);
      expect(await pendingDiscoveryReconciliation(c)).toBe(true);
      expect(await reconcileDiscoveryScans(c)).toBe(1);
      const jobs=(await c.query(`SELECT id,state,payload FROM rockdev.discovery_jobs
        WHERE coalesce(payload->'imagery'->'source'->>'sourceId',payload->'terrain'->'source'->>'sourceId')=$1`,[registered.manifest.sourceId])).rows;
      expect(jobs).toHaveLength(3);
      expect(jobs.find(row=>row.id===oldId)).toMatchObject({state:"COMPLETED",payload:oldPayload});
      const replacement=jobs.find(row=>row.id!==prior.id&&row.id!==oldId)!;
      expect(replacement).toMatchObject({state:"QUEUED",payload:{configuration:{...discoveryScanConfiguration,preserveScenes:true}}});
      expect(replacement.payload.configuration).toMatchObject({policyVersion:"discovery-v5.8",minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:10,
        maximumLowCliffHeightMetres:10,minimumRockfallSourceHeightExclusiveMetres:20});
      expect(replacement.payload.imagery).toEqual(oldPayload.imagery);
      expect(replacement.payload.terrain).toEqual(oldPayload.terrain);
      expect(await pendingDiscoveryReconciliation(c)).toBe(false);
      expect(await reconcileDiscoveryScans(c)).toBe(0);
    });
  },30_000);
});
