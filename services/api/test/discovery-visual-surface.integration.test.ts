import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { DiscoveryNativeRunSchema, DiscoveryScanPayloadSchema, type DiscoveryNativeRun, type DiscoveryScanPayload } from "@topomare/rockdev-contracts";
import { DiscoveryService } from "../src/rockdev/discovery-service.js";
import { DiscoveryObservationService } from "../src/rockdev/discovery-observation-service.js";
import { DiscoveryEvidenceService } from "../src/rockdev/discovery-evidence-service.js";
import type { RockdevMediaGateway } from "../src/rockdev/photo-service.js";
import { refreshDiscoveryContexts } from "../src/rockdev/discovery-context-service.js";
import { discoveryVisualSurfaceExclusions, publishDiscoverySurfaceHypotheses, validateDiscoverySurfaceRun } from "../src/rockdev/discovery-visual-surface-context.js";
import { discoveryDigest } from "../src/rockdev/discovery-support.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,sha="a".repeat(64);
const bounds:[number,number,number,number]=[30720,-25088,31232,-24576];
async function polygon(c:PoolClient,box:readonly number[]) {
  return (await c.query("SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g",[...box])).rows[0].g;
}
async function candidate(c:PoolClient,box:readonly number[]) {
  const footprint=await polygon(c,box),location=(await c.query("SELECT ST_AsGeoJSON(ST_Centroid(ST_GeomFromGeoJSON($1)))::jsonb g",[JSON.stringify(footprint)])).rows[0].g;
  return {stableKey:randomUUID(),kind:"BOULDER" as const,location,footprint,base:null,sourceFace:null,
    score:.7,reasonCodes:["ISOLATED_SURFACE_FIXTURE"],reviewFlags:[],metrics:{heightMetres:3,heightUncertaintyMetres:null,
      faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:3,
      areaSquareMetres:(box[2]!-box[0]!)*(box[3]!-box[1]!)}};
}
function preparation(id:string,visual:boolean) {
  return {source:{sourceId:id,sourceVersion:"v1",nativeCrs:"EPSG:3763",resolutionMetres:visual?.25:.5,license:"fixture",
    attribution:"Isolated fixture",analysisAllowed:true,assets:[{fileName:"fixture.tif",sha256:sha,byteSize:100,metricBounds:bounds}]},
    sourceManifestSha256:sha,cell:{bounds,haloMetres:256}};
}
function payload(id=randomUUID(),terrain=true) {
  return DiscoveryScanPayloadSchema.parse({...(terrain?{terrain:preparation(`terrain-${id}`,false)}:{}),imagery:preparation(`visual-${id}`,true),
    configuration:{bootstrapPolicy:"aerial-rock-v2"}});
}
function run(p:DiscoveryScanPayload,visual:boolean,candidates:DiscoveryNativeRun["candidates"]=[],surfaces:DiscoveryNativeRun["surfaceHypotheses"]=[]) {
  const source=visual?p.imagery!:p.terrain!;
  return DiscoveryNativeRunSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-native-run.v1",modality:visual?"VISUAL":"LIDAR",
    engine:visual?"OWL_VIT":"GEOMETRY",sourceEvidence:{sourceId:source.source.sourceId,sourceSha256:source.sourceManifestSha256,
      crs:source.source.nativeCrs,resolutionMetres:source.source.resolutionMetres,metricBounds:source.cell.bounds,coreBounds:source.cell.bounds},
    candidates,...(visual?{surfaceHypotheses:surfaces}:{}),statistics:visual?{modelVersion:"owlvit-cbc355fb364588351c5d51c7f74465e8e7ec6f72-aerial-rock-v2",
      complete:true,windowsCompleted:1,windowsTotal:1,windowPixels:256,overlapPixels:128,scoreThreshold:.03,objectExtentPolicy:"individual-object-extent-v1"}:{}});
}
async function issue(c:PoolClient,p:DiscoveryScanPayload,older=false) {
  const jobId=randomUUID(),leaseId=randomUUID(),workSha256=discoveryDigest({jobId,p});
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,lease_id,lease_until,queued_at)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','RUNNING',$4,clock_timestamp()+interval '5 minutes',
      clock_timestamp()-CASE WHEN $5 THEN interval '1 day' ELSE interval '0 days' END)`,[jobId,workSha256,JSON.stringify(p),leaseId,older]);
  return {jobId,leaseId,workSha256};
}
function receipt(runs:DiscoveryNativeRun[]) {
  return {schemaVersion:1,contract:"topomare.rockdev.discovery-scan-receipt.v1",status:"COMPLETED",runs,artifacts:[],
    imageDigest:`sha256:${sha}`,resources:{wallSeconds:1,peakRssMiB:100,cpuThreads:1}};
}
async function publish(c:PoolClient,service:DiscoveryService,p:DiscoveryScanPayload,runs:DiscoveryNativeRun[],older=false) {
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  const issued=await issue(c,p,older);
  await service.publish({...issued,receipt:receipt(runs)});
  return {...issued,rows:(await c.query<{id:string;object_id:string;stable_key:string}>(
    "SELECT id,object_id,stable_key FROM rockdev.discovery_candidates WHERE job_id=$1 ORDER BY stable_key",[issued.jobId])).rows};
}
const surface=(footprint:unknown,options:Record<string,unknown>={})=>({stableKey:randomUUID(),kind:"BUILDING",footprint,score:.6,rockScore:.1,reviewFlags:[],...options});

describe.skipIf(!file)("source-bound visual surface review context (isolated PostGIS)",()=>{
  it("excludes an actual roof match while preserving neighboring and nested small rocks and immutable query evidence",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),p=payload(),roof=await candidate(c,[30800,-25000,30812,-24988]);
      const nested=await candidate(c,[30802,-24998,30805,-24995]),neighbor=await candidate(c,[30814,-25000,30817,-24997]);
      const visual=run(p,true,[],[surface(roof.footprint) as never]),terrain=run(p,false,[roof,nested,neighbor]);
      const {rows,jobId}=await publish(c,service,p,[terrain,visual]);
      const byKey=(key:string)=>rows.find(r=>r.stable_key===key)!;
      expect((await service.candidate(byKey(roof.stableKey).id))?.exclusionReasons[0]).toMatch(/^VISUAL_SURFACE_REVIEW_BUILDING:/u);
      expect((await service.candidate(byKey(roof.stableKey).id))?.excluded).toBe(true);
      for(const item of [nested,neighbor])expect((await service.candidate(byKey(item.stableKey).id))?.excluded).toBe(false);
      const retained=(await c.query("SELECT * FROM rockdev.discovery_visual_surface_hypotheses WHERE job_id=$1",[jobId])).rows[0];
      expect(retained).toMatchObject({source_id:p.imagery!.source.sourceId,source_sha256:sha,run_sha256:discoveryDigest(visual),
        score:.6,rock_score:.1,hypothesis:visual.surfaceHypotheses![0]});
      expect((await c.query("SELECT presence FROM rockdev.discovery_observations WHERE object_id=ANY($1::uuid[])",[rows.map(r=>r.object_id)])).rowCount).toBe(0);
      expect((await service.candidate(byKey(roof.stableKey).id))?.geologicalDecision).toBe("NO_VETO");
      await c.query("SET LOCAL ROLE rockdev_api");
      expect(await discoveryVisualSurfaceExclusions(c,roof.footprint,{allowInferred:true})).toHaveLength(1);
      await c.query("RESET ROLE");
      await c.query("SAVEPOINT immutable_surface");
      await expect(c.query("UPDATE rockdev.discovery_visual_surface_hypotheses SET score=.8 WHERE id=$1",[retained.id])).rejects.toThrow(/immutable/iu);
      await c.query("ROLLBACK TO SAVEPOINT immutable_surface");
    });
  },30_000);

  it("ignores incomplete/stale imagery, unrelated sources and unresolved extents, and clears old context after an empty replacement",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),p=payload(),shape=await candidate(c,[30800,-25000,30804,-24996]);
      const first=await publish(c,service,p,[run(p,false,[shape]),run(p,true,[],[surface(shape.footprint) as never])]);
      const object=first.rows[0]!;
      const replacement:DiscoveryScanPayload={imagery:p.imagery!,configuration:p.configuration};
      const pending=await issue(c,replacement),pendingRun=run(replacement,true,[],[surface(shape.footprint,{kind:"ROAD_SURFACE"}) as never]);
      const receiptId=randomUUID(),pendingReceipt=receipt([pendingRun]);
      await c.query("INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,$4,true)",
        [receiptId,pending.jobId,discoveryDigest(pendingReceipt),JSON.stringify(pendingReceipt)]);
      await publishDiscoverySurfaceHypotheses(c,pending.jobId,receiptId,0,replacement,pendingRun);
      expect((await c.query("SELECT id FROM rockdev.discovery_current_visual_surfaces WHERE job_id=$1",[pending.jobId])).rowCount).toBe(0);
      expect((await discoveryVisualSurfaceExclusions(c,shape.footprint,{allowInferred:true}))[0]).toMatch(/BUILDING/u);
      expect(await discoveryVisualSurfaceExclusions(c,shape.footprint,{allowInferred:true,reviewFlags:["OBJECT_EXTENT_UNRESOLVED"]})).toEqual([]);
      const other=payload(randomUUID(),false);await publish(c,service,other,[run(other,true)]);
      expect(await discoveryVisualSurfaceExclusions(c,shape.footprint,{allowInferred:true})).toHaveLength(1);
      await publish(c,service,replacement,[run(replacement,true)]);
      await refreshDiscoveryContexts(c,{objectIds:[object.object_id]});
      expect(await discoveryVisualSurfaceExclusions(c,shape.footprint,{allowInferred:true})).toEqual([]);
      expect((await service.candidate(object.id))?.excluded).toBe(false);
      await publish(c,service,replacement,[run(replacement,true,[],[surface(shape.footprint) as never])],true);
      expect(await discoveryVisualSurfaceExclusions(c,shape.footprint,{allowInferred:true})).toEqual([]);
      await publish(c,service,replacement,[run(replacement,true,[],[surface(shape.footprint,{reviewFlags:["OBJECT_EXTENT_UNRESOLVED"]}) as never])]);
      expect(await discoveryVisualSurfaceExclusions(c,shape.footprint,{allowInferred:true})).toEqual([]);
      expect((await c.query("SELECT id FROM rockdev.discovery_visual_surface_hypotheses WHERE job_id=$1",[first.jobId])).rowCount).toBe(1);
    });
  },30_000);

  it("retires bootstrap surface context on learned visual model activation without deleting its evidence",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),p=payload(),shape=await candidate(c,[30800,-25000,30804,-24996]);
      const first=await publish(c,service,p,[run(p,false,[shape]),run(p,true,[],[surface(shape.footprint) as never])]);
      const snapshot=randomUUID(),modelSha=discoveryDigest(randomUUID());
      await c.query("INSERT INTO rockdev.discovery_training_snapshots(id,modality,snapshot_sha256,snapshot) VALUES($1,'VISUAL',$2,'{}')",[snapshot,discoveryDigest(snapshot)]);
      await c.query(`INSERT INTO rockdev.discovery_models(model_sha256,snapshot_id,modality,artifact,receipt_id)
        SELECT $1,$2,'VISUAL','{}',id FROM rockdev.discovery_receipts WHERE job_id=$3 AND completed`,[modelSha,snapshot,first.jobId]);
      await c.query("INSERT INTO rockdev.discovery_model_activations(id,modality,model_sha256,reason) VALUES($1,'VISUAL',$2,'Isolated learned-model fixture')",[randomUUID(),modelSha]);
      expect(await discoveryVisualSurfaceExclusions(c,shape.footprint,{allowInferred:true})).toEqual([]);
      await refreshDiscoveryContexts(c,{objectIds:[first.rows[0]!.object_id]});
      expect((await service.candidate(first.rows[0]!.id))?.excluded).toBe(false);
      expect((await c.query("SELECT id FROM rockdev.discovery_visual_surface_hypotheses WHERE job_id=$1",[first.jobId])).rowCount).toBe(1);
    });
  },30_000);

  it("lets a verified human presence override only inferred surfaces, keeping verified mapped structure exclusions",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),p=payload(),shape=await candidate(c,[30800,-25000,30804,-24996]);
      const first=await publish(c,service,p,[run(p,false,[shape]),run(p,true,[],[surface(shape.footprint) as never])]);
      const object=first.rows[0]!,actor=randomUUID(),observedAt=new Date(Date.now()-1000).toISOString(),photoSha=discoveryDigest(randomUUID());
      const gateway:RockdevMediaGateway={authorizeUpload:async()=>({uploadUrl:"https://protected-media.invalid/fixture",uploadMethod:"PUT",requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/${photoSha.slice(0,2)}/${photoSha}`,sha256:photoSha,byteSize:100,mimeType:"image/jpeg",width:64,height:64,
          canonicalPixelSha256:discoveryDigest("pixels"),pixelDecoderSha256:discoveryDigest("decoder"),verifiedAt:observedAt}),
        authorizeRead:async()=>{throw new Error("not exercised");}};
      const photos=new DiscoveryEvidenceService(pool,gateway),observations=new DiscoveryObservationService(pool,service.learning);
      const intent=await photos.createEvidenceIntent(actor,object.object_id,{mutationId:randomUUID(),fileName:"field.jpg",sha256:photoSha,byteSize:100,
        mimeType:"image/jpeg",width:64,height:64,capturedAt:observedAt});
      const {evidenceId}=await photos.completeEvidence(actor,intent.evidenceUploadId,{});
      await observations.observe(actor,{requestId:randomUUID(),objectId:object.object_id,expectedRevision:0,method:"FIELD",presence:"PRESENT",kind:"BOULDER",
        location:shape.location,footprint:shape.footprint,observedAt,evidenceId,gps:{location:shape.location,accuracyMetres:4,observedAt}});
      expect((await service.candidate(object.id))).toMatchObject({excluded:false,status:"UNREVIEWED",geologicalDecision:"NO_VETO",exclusionReasons:[]});
      const mapped=randomUUID();
      await c.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count)
        VALUES($1,'https://example.org/fixture',$2,clock_timestamp(),'fixture','fixture','{}',0)`,[mapped,discoveryDigest(mapped)]);
      await c.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
        VALUES($1,'verified-roof','BUILDING',ST_Multi(ST_GeomFromGeoJSON($2)),'{"uncertain":false,"verifiedFootprint":true}')`,[mapped,JSON.stringify(shape.footprint)]);
      await c.query("UPDATE rockdev.geographic_search_snapshots SET active=true WHERE snapshot_id=$1",[mapped]);
      await refreshDiscoveryContexts(c,{objectIds:[object.object_id]});
      const current=await service.candidate(object.id);
      expect(current?.excluded).toBe(true);expect(current?.exclusionReasons).toEqual([
        `ARTIFICIAL_BUILDING:${mapped}:verified-roof`,`ARTIFICIAL_ANCHOR_BUILDING:${mapped}:verified-roof`]);
    });
  },30_000);

  it("rejects wrong engines, policies, score ratios, repeated identities and geometry outside the issued ownership",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),p=payload(),shape=await candidate(c,[30800,-25000,30804,-24996]);
      const valid=run(p,true,[],[surface(shape.footprint) as never]);
      for(const mutate of [
        (r:DiscoveryNativeRun)=>{r.engine="VISUAL_DETECTOR";},
        (r:DiscoveryNativeRun)=>{r.modality="LIDAR";},
        (r:DiscoveryNativeRun)=>{r.statistics.modelVersion="owlvit-old-policy";},
        (r:DiscoveryNativeRun)=>{r.surfaceHypotheses![0]!.score=.09;},
        (r:DiscoveryNativeRun)=>{r.surfaceHypotheses![0]!.rockScore=.31;},
        (r:DiscoveryNativeRun)=>{r.surfaceHypotheses!.push(r.surfaceHypotheses![0]!);},
      ]){const changed=structuredClone(valid);mutate(changed);expect(()=>validateDiscoverySurfaceRun(p,changed)).toThrow();}
      const visualOnly:DiscoveryScanPayload={imagery:p.imagery!,configuration:p.configuration};
      for(const box of [[31300,-25000,31304,-24996],[30600,-25200,31200,-24600],[30100,-25000,31300,-24996]]) {
        const bad=run(visualOnly,true,[],[surface(await polygon(c,box)) as never]);
        await expect(publish(c,service,visualOnly,[bad])).rejects.toMatchObject({code:"surface_geometry"});
      }
      expect((await c.query("SELECT id FROM rockdev.discovery_visual_surface_hypotheses WHERE source_id=$1",[p.imagery!.source.sourceId])).rowCount).toBe(0);
    });
  },30_000);
});
