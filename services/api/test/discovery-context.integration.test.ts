import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { DiscoveryNativeRunSchema, type DiscoveryNativeRun, type GeologicalAssessment, type GeologicalEvidence } from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../src/database.js";
import type { RockdevMediaGateway } from "../src/rockdev/photo-service.js";
import { DiscoveryService } from "../src/rockdev/discovery-service.js";
import { DiscoveryEvidenceService } from "../src/rockdev/discovery-evidence-service.js";
import { DiscoveryObservationService } from "../src/rockdev/discovery-observation-service.js";
import { discoveryGeology } from "../src/rockdev/discovery-geology-service.js";
import { importDiscoveryGeologySnapshot } from "../src/rockdev/discovery-geology-import.js";
import { pendingDiscoveryContextRefresh, refreshDiscoveryContexts } from "../src/rockdev/discovery-context-service.js";
import { discoveryDigest } from "../src/rockdev/discovery-support.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";
import { PRODUCTION_READINESS_QUERY } from "../../../scripts/lib/production-readiness.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const sha="a".repeat(64),bounds:[number,number,number,number]=[30720,-25088,31232,-24576];
async function polygon(c:PoolClient,box:readonly number[]) {
  return (await c.query("SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g",[...box])).rows[0].g;
}
async function point(c:PoolClient,x:number,y:number) {
  return (await c.query("SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),3763),4326))::jsonb g",[x,y])).rows[0].g;
}
async function currentEpoch(c:PoolClient) {
  return (await c.query("SELECT e.epoch::text epoch FROM rockdev.discovery_context_epochs e ORDER BY e.epoch DESC LIMIT 1")).rows[0].epoch as string;
}
async function candidate(c:PoolClient,x=30800) {
  return {stableKey:randomUUID(),kind:"BOULDER" as const,location:await point(c,x+1.5,-24998.5),
    footprint:await polygon(c,[x,-25000,x+3,-24997]),base:null,sourceFace:null,
    metrics:{heightMetres:3,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,
      baseMaxStepMetres:null,prominenceMetres:3,areaSquareMetres:9},score:.7,reasonCodes:["ISOLATED_CONTEXT_FIXTURE"],reviewFlags:["ROCK_MATERIAL_UNVERIFIED"]};
}
async function publish(c:PoolClient,service:DiscoveryService,candidates:DiscoveryNativeRun["candidates"],visual=false) {
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  const sourceId=`context-fixture-${randomUUID()}`;
  const source={source:{sourceId,sourceVersion:"v1",nativeCrs:"EPSG:3763",resolutionMetres:.5,license:"fixture",attribution:"Fixture",
    analysisAllowed:true,assets:[{fileName:"fixture.tif",sha256:sha,byteSize:100,metricBounds:bounds}]},cell:{bounds,haloMetres:256},sourceManifestSha256:sha};
  const payload={...(visual?{imagery:source}:{terrain:source}),configuration:{}},jobId=randomUUID(),leaseId=randomUUID(),workSha256=discoveryDigest({jobId,payload});
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,lease_id,lease_until)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','RUNNING',$4,clock_timestamp()+interval '5 minutes')`,[jobId,workSha256,JSON.stringify(payload),leaseId]);
  const run=DiscoveryNativeRunSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-native-run.v1",modality:visual?"VISUAL":"LIDAR",engine:visual?"OWL_VIT":"GEOMETRY",
    sourceEvidence:{sourceId,sourceSha256:sha,crs:"EPSG:3763",resolutionMetres:.5,metricBounds:bounds,coreBounds:bounds},candidates,
    statistics:visual?{windowPixels:256,overlapPixels:128,objectExtentPolicy:"individual-object-extent-v1",scoreThreshold:.03,
      complete:true,windowsCompleted:1,windowsTotal:1,modelVersion:"owlvit-cbc355fb364588351c5d51c7f74465e8e7ec6f72-aerial-rock-v2"}:{}});
  await service.publish({jobId,leaseId,workSha256,receipt:{schemaVersion:1,contract:"topomare.rockdev.discovery-scan-receipt.v1",status:"COMPLETED",
    runs:[run],artifacts:[],imageDigest:`sha256:${sha}`,resources:{wallSeconds:1,peakRssMiB:100,cpuThreads:1}}});
  return (await c.query<{id:string;object_id:string;stable_key:string}>("SELECT id,object_id,stable_key FROM rockdev.discovery_candidates WHERE job_id=$1 ORDER BY stable_key",[jobId])).rows;
}
async function mapContains(c:PoolClient,service:DiscoveryService,objectId:string) {
  const a=await point(c,bounds[0],bounds[1]),b=await point(c,bounds[2],bounds[3]);
  const page=await service.map({west:a.coordinates[0]-.001,south:a.coordinates[1]-.001,east:b.coordinates[0]+.001,north:b.coordinates[1]+.001});
  return page.candidates.some(item=>item.objectId===objectId);
}
async function geographicSnapshot(c:PoolClient,geometry:unknown,uncertain=false) {
  const id=randomUUID();
  await c.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count)
    VALUES($1,'https://example.org/context-fixture',$2,clock_timestamp(),'fixture','Fixture','{}',0)`,[id,discoveryDigest(id)]);
  await c.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
    VALUES($1,'recorded-structure','BUILDING',ST_Multi(ST_GeomFromGeoJSON($2)),$3)`,[id,JSON.stringify(geometry),JSON.stringify({uncertain,verifiedFootprint:!uncertain})]);
  return id;
}
async function activateGeographic(c:PoolClient,id:string) {
  await c.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
  await c.query("UPDATE rockdev.geographic_search_snapshots SET active=true WHERE snapshot_id=$1",[id]);
}
async function packet(c:PoolClient,sourceId:string,version:string,description="Arenitos e depósitos de praia") {
  return {snapshotId:`${sourceId}-${version}`,sourceId,sourceVersion:version,sourceSha256:discoveryDigest({sourceId,version,description}),
    metadata:{sourceUrl:"https://example.org/geological-source",metadataUrl:"https://example.org/geological-metadata",scaleDenominator:1_000_000,
      license:"Fixture only",attribution:"Isolated source fixture",acquiredAt:new Date().toISOString(),bounds:[-10,36,-6,43],
      pageReceipts:[{url:"https://example.org/geological-source/page",sha256:sha,byteSize:100}]},
    units:[{unitId:"test-unit",geometry:await polygon(c,[30700,-25100,31300,-24500]),
      properties:{original:{description},normalized:{unitName:description,representativeLithology:""}}}]};
}
async function fieldObservation(c:PoolClient,pool:DatabasePool,service:DiscoveryService,objectId:string,shape:Awaited<ReturnType<typeof candidate>>) {
  const actor=randomUUID(),photoSha=discoveryDigest(randomUUID()),observedAt=new Date(Date.now()-1000).toISOString();
  // Protected-media verification is the external fixture; all retained intents,
  // photo bindings, observations, assessments and context queries are real SQL.
  const gateway:RockdevMediaGateway={authorizeUpload:async()=>({uploadUrl:"https://protected-media.invalid/fixture",uploadMethod:"PUT",requiredHeaders:{}}),
    finalizeUpload:async()=>({objectKey:`sha256/${photoSha.slice(0,2)}/${photoSha}`,sha256:photoSha,byteSize:100,mimeType:"image/jpeg",width:64,height:64,
      canonicalPixelSha256:discoveryDigest("pixels"),pixelDecoderSha256:discoveryDigest("decoder"),verifiedAt:observedAt}),
    authorizeRead:async()=>{throw new Error("not exercised");}};
  const photos=new DiscoveryEvidenceService(pool,gateway),observations=new DiscoveryObservationService(pool,service.learning);
  const intent=await photos.createEvidenceIntent(actor,objectId,{mutationId:randomUUID(),fileName:"field.jpg",sha256:photoSha,byteSize:100,
    mimeType:"image/jpeg",width:64,height:64,capturedAt:observedAt});
  const {evidenceId}=await photos.completeEvidence(actor,intent.evidenceUploadId,{});
  const evidence:GeologicalEvidence={evidenceId,sourceId:`field:${evidenceId}`,sourceSha256:photoSha,method:"FIELD_OBSERVATION",scope:"OBJECT",strength:"STRONG",
    description:"Full footprint examined; fine sediment only and no coherent blocks.",observedAt,scaleDenominator:null,uncertainty:"Direct inspected footprint."};
  const assessment:GeologicalAssessment={lithologies:[],contexts:[{kind:"VERIFIED_UNSUITABLE_ONLY",suitability:"UNSUITABLE",target:"OBJECT",
    completeMaterialCharacterization:true,evidence:[evidence]}],behavior:[],composition:"SINGLE",coverage:"COVERED",conflictingObjectEvidence:false};
  const request={requestId:randomUUID(),objectId,expectedRevision:0,method:"FIELD",presence:"UNCERTAIN",kind:"BOULDER",location:shape.location,footprint:shape.footprint,
    observedAt,evidenceId,gps:{location:shape.location,accuracyMetres:4,observedAt},geologicalAssessment:assessment};
  await observations.observe(actor,request);
  return {actor,observations,request,assessment,evidenceId};
}

describe.skipIf(!file)("discovery context reassessment (isolated PostGIS)",()=>{
  it("executes current readiness and context refresh with the runtime API role",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),shape=await candidate(c),[row]=await publish(c,service,[shape]);
      await c.query("SET LOCAL ROLE rockdev_api");
      const readiness=(await c.query(PRODUCTION_READINESS_QUERY)).rows[0];
      expect(readiness).toMatchObject({role_name:"rockdev_api",required_schema_present:true,forbidden_authority_schema_present:false,
        can_create_in_database:false,can_create_in_schema:false,owns_database_object:false,map_pack_queued_or_building:0});
      const mapped=await geographicSnapshot(c,shape.footprint);await activateGeographic(c,mapped);
      expect(await pendingDiscoveryContextRefresh(c)).toBe(true);
      expect((await refreshDiscoveryContexts(c,{objectIds:[row!.object_id]})).refreshed).toBe(1);
      expect((await service.candidate(row!.id))?.exclusionReasons).toContain(`ARTIFICIAL_BUILDING:${mapped}:recorded-structure`);
      await c.query("RESET ROLE");
    });
  },30_000);

  it("reassesses activated urban footprints in bounded batches, restores corrections, and preserves native evidence",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
      const service=new DiscoveryService(pool),one=await candidate(c),two=await candidate(c,30810);
      const rows=await publish(c,service,[one,two]),objectIds=rows.map(r=>r.object_id),first=rows.find(r=>r.stable_key===one.stableKey)!;
      const counts=async()=>(await c.query(`SELECT (SELECT count(*)::int FROM rockdev.discovery_jobs) jobs,
        (SELECT count(*)::int FROM rockdev.discovery_receipts) receipts,(SELECT count(*)::int FROM rockdev.discovery_context_assessments) assessments,
        (SELECT count(*)::int FROM rockdev.discovery_context_epochs) epochs`)).rows[0];
      // Publication already assesses its objects. A newly activated distant
      // source requires a new context epoch without changing either object.
      const distant=await geographicSnapshot(c,await polygon(c,[31000,-25000,31003,-24997]));await activateGeographic(c,distant);
      const initial=await counts();expect(await pendingDiscoveryContextRefresh(c)).toBe(true);expect(await pendingDiscoveryContextRefresh(c)).toBe(true);
      expect(await counts()).toEqual(initial);
      await refreshDiscoveryContexts(c,{objectIds,limit:1});
      expect((await counts()).assessments-initial.assessments).toBe(1);
      expect((await refreshDiscoveryContexts(c,{objectIds,limit:1})).refreshed).toBe(1);
      expect((await refreshDiscoveryContexts(c,{objectIds})).refreshed).toBe(0);
      expect(await mapContains(c,service,first.object_id)).toBe(true);
      const oldEpoch=await currentEpoch(c),staged=await geographicSnapshot(c,one.footprint);
      expect(await currentEpoch(c)).toBe(oldEpoch);
      await activateGeographic(c,staged);expect(await currentEpoch(c)).not.toBe(oldEpoch);
      expect(await pendingDiscoveryContextRefresh(c)).toBe(true);
      expect((await refreshDiscoveryContexts(c,{objectIds})).refreshed).toBe(2);
      expect(await mapContains(c,service,first.object_id)).toBe(false);
      expect((await service.candidate(first.id))?.exclusionReasons).toContain(`ARTIFICIAL_BUILDING:${staged}:recorded-structure`);
      expect((await service.candidate(first.id))?.metrics.heightMetres).toBe(3);
      const corrected=await geographicSnapshot(c,one.footprint,true);
      await activateGeographic(c,corrected);await refreshDiscoveryContexts(c,{objectIds});
      expect(await mapContains(c,service,first.object_id)).toBe(true);
      expect((await service.candidate(first.id))?.exclusionReasons).toEqual([]);
      const after=await counts();expect(after.jobs).toBe(initial.jobs);expect(after.receipts).toBe(initial.receipts);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_context_assessments WHERE object_id=$1",[first.object_id])).rows[0].n).toBe(4);
      const unchanged=await currentEpoch(c);await c.query("UPDATE rockdev.geographic_search_snapshots SET active=active WHERE snapshot_id=$1",[corrected]);
      expect(await currentEpoch(c)).toBe(unchanged);
      await c.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
        VALUES($1,'verified-append','BUILDING',ST_Multi(ST_GeomFromGeoJSON($2)),'{"uncertain":false}')`,[corrected,JSON.stringify(one.footprint)]);
      expect(await currentEpoch(c)).not.toBe(unchanged);await refreshDiscoveryContexts(c,{objectIds});
      expect(await mapContains(c,service,first.object_id)).toBe(false);
    });
  },30_000);

  it("applies and restores explicit exclusions while retaining unresolved extents and short-cliff measurement requirements",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),normal=await candidate(c),unresolved={...await candidate(c,30810),reviewFlags:["OBJECT_EXTENT_UNRESOLVED"]};
      const rows=await publish(c,service,[normal,unresolved]);
      await c.query("INSERT INTO rockdev.discovery_model_activations(id,modality,reason) VALUES($1,'VISUAL','Isolated bootstrap fixture')",[randomUUID()]);
      const low=await candidate(c,30820),visual=await publish(c,service,[{...low,kind:"LOW_CLIFF",metrics:{...low.metrics,heightMetres:null,prominenceMetres:null}}],true);
      const objectIds=[...rows,...visual].map(r=>r.object_id),first=rows.find(r=>r.stable_key===normal.stableKey)!;
      await refreshDiscoveryContexts(c,{objectIds});
      const exclusion=randomUUID(),region=await polygon(c,[30790,-25010,30840,-24980]),actor=randomUUID();
      await c.query(`INSERT INTO rockdev.discovery_area_exclusions(id,geography,reason,actor_user_id)
        VALUES($1,ST_GeomFromGeoJSON($2),'Explicit inspected exclusion fixture',$3)`,[exclusion,JSON.stringify(region),actor]);
      await refreshDiscoveryContexts(c,{objectIds});expect(await mapContains(c,service,first.object_id)).toBe(false);
      expect((await service.candidate(first.id))?.exclusionReasons).toContain(`EXPLICIT_AREA_EXCLUSION:${exclusion}`);
      await c.query(`INSERT INTO rockdev.discovery_area_exclusions(id,geography,reason,actor_user_id,supersedes_id,active)
        VALUES($1,ST_GeomFromGeoJSON($2),'Restored after field inspection fixture',$3,$4,false)`,[randomUUID(),JSON.stringify(region),actor,exclusion]);
      await refreshDiscoveryContexts(c,{objectIds});expect(await mapContains(c,service,first.object_id)).toBe(true);
      const unresolvedRow=rows.find(r=>r.stable_key===unresolved.stableKey)!;
      expect(await mapContains(c,service,unresolvedRow.object_id)).toBe(false);
      expect((await service.candidate(unresolvedRow.id))?.exclusionReasons).toContain("OBJECT_EXTENT_UNRESOLVED");
      expect(await mapContains(c,service,visual[0]!.object_id)).toBe(false);
      expect((await service.candidate(visual[0]!.id))?.exclusionReasons).toContain("SHORT_CLIFF_HEIGHT_AND_BASE_UNVERIFIED");
      const history=(await c.query("SELECT * FROM rockdev.discovery_context_assessments WHERE object_id=$1 ORDER BY context_epoch",[first.object_id])).rows;
      // Completing the independent imagery scan also refreshes visual context
      // before the later explicit exclusion and its correction.
      expect(history.map(row=>row.excluded)).toEqual([false,false,true,false]);
      await c.query("SAVEPOINT immutable_context");
      await expect(c.query("UPDATE rockdev.discovery_context_assessments SET excluded=true WHERE id=$1",[history[0].id])).rejects.toThrow(/immutable/i);
      await c.query("ROLLBACK TO SAVEPOINT immutable_context");
      await c.query("SAVEPOINT wrong_context_binding");
      await expect(c.query(`INSERT INTO rockdev.discovery_context_assessments SELECT $1,$2,candidate_id,observation_id,context_epoch,kind,geology,geological_gate,
        exclusion_reasons,excluded,score_adjustment,source_state,created_at FROM rockdev.discovery_context_assessments WHERE id=$3`,
        [randomUUID(),unresolvedRow.object_id,history[0].id])).rejects.toThrow(/same physical candidate/i);
      await c.query("ROLLBACK TO SAVEPOINT wrong_context_binding");
    });
  },30_000);

  it("imports source-bound map descriptions without allowing them to invent a geological veto",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),shape=await candidate(c),[row]=await publish(c,service,[shape]);
      const sourceId=`fixture-geology-${randomUUID()}`,raw=await packet(c,sourceId,"v1");
      const malicious:GeologicalAssessment={lithologies:[],behavior:[],composition:"SINGLE",coverage:"COVERED",conflictingObjectEvidence:false,
        contexts:[{kind:"VERIFIED_UNSUITABLE_ONLY",suitability:"UNSUITABLE",target:"OBJECT",completeMaterialCharacterization:true,evidence:[{
          evidenceId:"invented-photo",sourceId:"invented-survey",sourceSha256:sha,method:"FIELD_OBSERVATION",scope:"OBJECT",strength:"STRONG",
          description:"Untrusted assessment property",observedAt:new Date().toISOString(),scaleDenominator:null,uncertainty:"Claimed certainty"}]}]};
      const input={...raw,units:raw.units.map(unit=>({...unit,properties:{...unit.properties,assessment:malicious}}))};
      const result=await importDiscoveryGeologySnapshot(pool,input);
      expect(result).toMatchObject({active:true,replayed:false,units:1});
      expect(await importDiscoveryGeologySnapshot(pool,input)).toMatchObject({replayed:true,contextEpoch:result.contextEpoch});
      await expect(importDiscoveryGeologySnapshot(pool,{...input,sourceSha256:"b".repeat(64)})).rejects.toMatchObject({code:"geology_snapshot_conflict"});
      await refreshDiscoveryContexts(c,{objectIds:[row!.object_id]});
      const current=await service.candidate(row!.id);
      expect(current?.geologicalDecision).toBe("NO_VETO");expect(current?.score).toBe(.7);
      expect(current?.geology.lithologies.some(item=>item.id==="sandstone")).toBe(true);
      expect(current?.geology.contexts.some(item=>item.kind==="BEACH")).toBe(true);
      expect(current?.geology.contexts.flatMap(item=>item.evidence).every(e=>e.method==="MAP_DESCRIPTION"&&e.sourceId===sourceId&&e.strength==="LIMITED")).toBe(true);
      // Even a direct operator import of spoofed unit properties is downgraded
      // at lookup; its containing map snapshot cannot authenticate a field visit.
      await c.query(`INSERT INTO rockdev.geology_units(snapshot_id,unit_id,geometry,properties)
        VALUES($1,'untrusted-extra',ST_Multi(ST_GeomFromGeoJSON($2)),$3)`,[raw.snapshotId,JSON.stringify(shape.footprint),JSON.stringify({assessment:malicious})]);
      expect((await discoveryGeology(c,shape.footprint,"BOULDER")).gate.decision).toBe("NO_VETO");
      const next=await packet(c,sourceId,"v2","Gesso e margas");await importDiscoveryGeologySnapshot(pool,next);
      await refreshDiscoveryContexts(c,{objectIds:[row!.object_id]});
      const poor=await service.candidate(row!.id);expect(poor?.geologicalDecision).toBe("NO_VETO");expect(await mapContains(c,service,row!.object_id)).toBe(true);
      expect(poor?.geology.lithologies.some(item=>item.treatment==="GENERALLY_POOR")).toBe(true);
      expect((await c.query("SELECT active FROM rockdev.geology_snapshots WHERE snapshot_id=$1",[raw.snapshotId])).rows[0].active).toBe(false);
    });
  },30_000);

  it("stages multipart geology without exposing incomplete source coverage",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const sourceId=`staged-geology-${randomUUID()}`,raw=await packet(c,sourceId,"v1");
      const before=(await c.query<{epoch:string}>("SELECT max(epoch)::text epoch FROM rockdev.discovery_context_epochs")).rows[0]!.epoch;
      const result=await importDiscoveryGeologySnapshot(pool,raw,null,undefined,false);
      expect(result).toMatchObject({active:false,replayed:false,units:1,contextEpoch:before});
      const retained=(await c.query<{active:boolean;fragments:string;epoch:string}>(`
        SELECT s.active,(SELECT count(*)::text FROM rockdev.scanning_geology_fragments WHERE snapshot_id=s.snapshot_id) fragments,
          (SELECT max(epoch)::text FROM rockdev.discovery_context_epochs) epoch
        FROM rockdev.geology_snapshots s WHERE s.snapshot_id=$1`,[raw.snapshotId])).rows[0]!;
      expect(retained).toEqual({active:false,fragments:"1",epoch:before});
    });
  },30_000);

  it("retains mapped talus when a verified observer records rock behaviour without a context",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query("UPDATE rockdev.geology_snapshots SET active=false WHERE active");
      const sourceId=`behaviour-map-${randomUUID()}`,shape=await candidate(c);
      await importDiscoveryGeologySnapshot(pool,await packet(c,sourceId,"v1","Sandstone with talus"));
      const evidence:GeologicalEvidence={evidenceId:"verified-behaviour",sourceId:"field:verified-behaviour",sourceSha256:sha,
        method:"FIELD_OBSERVATION",scope:"OBJECT",strength:"STRONG",description:"Observed massive rock at this object.",
        observedAt:new Date().toISOString(),scaleDenominator:null,uncertainty:"Visible exposed portion only."};
      const observed:GeologicalAssessment={lithologies:[],contexts:[],behavior:[{attribute:"MASSIVENESS",value:"HIGH",evidence}],
        composition:"SINGLE",coverage:"COVERED",conflictingObjectEvidence:false};
      const merged=await discoveryGeology(c,shape.footprint,"BOULDER",observed);
      expect(merged.gate).toMatchObject({decision:"NO_VETO",scoreContribution:0});
      expect(merged.assessment.contexts.map(context=>context.kind)).toEqual(["TALUS"]);
      expect(merged.assessment.contexts[0]!.evidence[0]).toMatchObject({sourceId,scope:"UNIT",strength:"LIMITED",method:"MAP_DESCRIPTION"});
      expect(merged.assessment.behavior[0]).toEqual(observed.behavior[0]);
      expect(merged.rankingAdjustment).toBeCloseTo(.16);
    });
  },30_000);

  it("retains field geology across map updates without using it as a post-scan exclusion",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const service=new DiscoveryService(pool),shape=await candidate(c),[row]=await publish(c,service,[shape]);
      const {actor,observations,request,assessment,evidenceId}=await fieldObservation(c,pool,service,row!.object_id,shape);
      await refreshDiscoveryContexts(c,{objectIds:[row!.object_id]});
      expect((await service.candidate(row!.id))?.geologicalDecision).toBe("NO_VETO");
      const sourceId=`field-map-${randomUUID()}`;await importDiscoveryGeologySnapshot(pool,await packet(c,sourceId,"v1","Granitos maciços com talus"));
      await refreshDiscoveryContexts(c,{objectIds:[row!.object_id]});
      const retained=await service.candidate(row!.id);
      expect(retained?.geologicalDecision).toBe("NO_VETO");expect(await mapContains(c,service,row!.object_id)).toBe(true);
      expect(retained?.geology.contexts.map(context=>context.kind)).toEqual(["VERIFIED_UNSUITABLE_ONLY","TALUS"]);
      expect(retained?.geology.contexts.flatMap(item=>item.evidence).map(item=>item.evidenceId)).toContain(evidenceId);
      const correction={...request,requestId:randomUUID(),expectedRevision:1,geologicalAssessment:{...assessment,composition:"MIXED",conflictingObjectEvidence:true}};
      await observations.observe(actor,correction);
      expect((await service.candidate(row!.id))?.geologicalDecision).toBe("NO_VETO");
      await refreshDiscoveryContexts(c,{objectIds:[row!.object_id]});
      expect((await service.candidate(row!.id))?.geologicalDecision).toBe("NO_VETO");expect(await mapContains(c,service,row!.object_id)).toBe(true);
      const history=(await c.query("SELECT observation_id,geological_gate FROM rockdev.discovery_context_assessments WHERE object_id=$1 ORDER BY created_at",[row!.object_id])).rows;
      expect(history.map(item=>item.geological_gate.decision)).toEqual(["NO_VETO","NO_VETO","NO_VETO","NO_VETO"]);
      expect(history.at(-1).observation_id).toBe(correction.requestId);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_observations WHERE object_id=$1",[row!.object_id])).rows[0].n).toBe(2);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_receipts WHERE job_id IN (SELECT job_id FROM rockdev.discovery_candidates WHERE object_id=$1)",[row!.object_id])).rows[0].n).toBe(1);
    });
  },30_000);
});
