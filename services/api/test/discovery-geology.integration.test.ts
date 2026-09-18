import { randomUUID } from "node:crypto";
import { type PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import {
  assessGeologicalMapUnit, GeologicalAssessmentSchema, DiscoveryNativeRunSchema,
  type GeologicalAssessment, type GeologicalEvidence, type DiscoveryNativeRun,
} from "@topomare/rockdev-contracts";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";
import { DiscoveryService } from "../src/rockdev/discovery-service.js";
import { discoveryArtificialExclusions, discoveryGeology } from "../src/rockdev/discovery-geology-service.js";
import { discoveryDigest } from "../src/rockdev/discovery-support.js";
import { discoveryScanConfiguration } from "../src/rockdev/discovery-scan-policy.js";

const file = process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const sha = "a".repeat(64);

const isolated = (run: (client: PoolClient, service: DiscoveryService) => Promise<void>) =>
  discoveryDatabaseFixture(file!, (client, pool) => run(client, new DiscoveryService(pool)));

async function polygon(client: PoolClient, bounds: number[]) {
  return (await client.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb geometry`, bounds)).rows[0].geometry;
}
async function point(client: PoolClient, x: number, y: number) {
  return (await client.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),3763),4326))::jsonb geometry`, [x,y])).rows[0].geometry;
}
function observedUnsuitable(target: "OBJECT" | "SOURCE_FACE" | "BASE" = "OBJECT"): GeologicalAssessment {
  const evidence: GeologicalEvidence = {evidenceId:"observed-material",sourceId:"isolated-survey",sourceSha256:sha,
    method:"FIELD_OBSERVATION",scope:"OBJECT",strength:"STRONG",description:"Complete footprint material observation; fine sediment only, no coherent blocks.",
    observedAt:"2026-09-14T00:00:00Z",scaleDenominator:null,uncertainty:"Explicitly surveyed footprint."};
  return {lithologies:[],contexts:[{kind:"VERIFIED_UNSUITABLE_ONLY",suitability:"UNSUITABLE",target,
    completeMaterialCharacterization:true,evidence:[evidence]}],behavior:[],composition:"SINGLE",coverage:"COVERED",conflictingObjectEvidence:false};
}

describe.skipIf(!file)("current discovery geology and identity (isolated PostGIS)", () => {
  it("retains mapped and observed geology as context without applying a post-scan veto", async () => {
    await isolated(async client => {
      const id=randomUUID(), geometry=await polygon(client,[30000,-25000,30100,-24900]);
      const assessment=assessGeologicalMapUnit({unitId:id,sourceId:id,sourceSha256:sha,
        description:"Arenitos, calcários e margas; depósitos de praia",representativeLithology:"sandstone",scaleDenominator:1_000_000});
      await client.query(`INSERT INTO rockdev.geology_snapshots(snapshot_id,source_id,source_version,source_sha256,metadata,active)
        VALUES($1,$1,'test-v1',$2,'{"scaleDenominator":1000000}',true)`,[id,sha]);
      await client.query(`INSERT INTO rockdev.geology_units(snapshot_id,unit_id,geometry,properties)
        VALUES($1,'beach',ST_Multi(ST_GeomFromGeoJSON($2)),$3)`,[id,JSON.stringify(geometry),JSON.stringify({assessment})]);
      const object=await polygon(client,[30010,-24990,30014,-24986]);
      const mapped=await discoveryGeology(client,object,"BOULDER");
      expect(mapped.gate.decision).toBe("NO_VETO"); expect(mapped.gate.scoreContribution).toBe(0);
      expect(mapped.assessment.lithologies.map(r=>r.id).sort()).toEqual(["limestone","marl","sandstone"]);
      expect(mapped.assessment.contexts.some(c=>c.kind==="BEACH")).toBe(true);
      expect(mapped.rankingAdjustment).toBe(0);
      expect((await discoveryGeology(client,object,"BOULDER",observedUnsuitable())).gate.decision).toBe("NO_VETO");
      expect((await discoveryGeology(client,object,"BOULDER",{...observedUnsuitable(),conflictingObjectEvidence:true})).gate.decision).toBe("NO_VETO");
      expect((await discoveryGeology(client,object,"BOULDER",{...observedUnsuitable(),composition:"MIXED"})).gate.decision).toBe("NO_VETO");
      expect((await discoveryGeology(client,object,"LOW_CLIFF",observedUnsuitable("BASE"))).gate.decision).toBe("NO_VETO");
      expect((await discoveryGeology(client,object,"LOW_CLIFF",observedUnsuitable("SOURCE_FACE"))).gate.decision).toBe("NO_VETO");
      expect((await discoveryGeology(client,object,"CLIFF_TO_APRON",observedUnsuitable("BASE"))).gate.decision).toBe("NO_VETO");
      expect((await discoveryGeology(client,object,"CLIFF_TO_APRON",observedUnsuitable("SOURCE_FACE"))).gate.decision).toBe("NO_VETO");
      expect((await discoveryGeology(client,object,"CLIFF_TO_APRON",{...observedUnsuitable("SOURCE_FACE"),composition:"MIXED"})).gate.decision).toBe("NO_VETO");
      expect((await discoveryGeology(client,await polygon(client,[30150,-24990,30154,-24986]),"BOULDER")).assessment.coverage).toBe("MISSING");
      expect(GeologicalAssessmentSchema.safeParse({...observedUnsuitable(),contexts:[{...observedUnsuitable().contexts[0],suitability:"SUITABLE"}]}).success).toBe(false);
    });
  },30_000);

  it("publishes connected apron ground below a tall cliff while retaining source and landing artificial exclusions", async () => {
    await isolated(async(client,service)=>{
      await client.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      await client.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
      const snapshot=randomUUID();
      await client.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,'https://example.org/isolated-connected-apron-fixture',$2,clock_timestamp(),'fixture','Fixture','{}',0,true)`,[snapshot,sha]);
      // The apron is an L-shaped connected patch. A street in its concavity
      // must not turn the bounding rectangle into the tested opportunity area.
      const ring=[[30800,-25000],[30816,-25000],[30816,-24996],[30804,-24996],[30804,-24984],[30800,-24984],[30800,-25000]];
      const footprint=(await client.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1),3763),4326))::jsonb g`,
        [JSON.stringify({type:"Polygon",coordinates:[ring]})])).rows[0].g;
      const face=await polygon(client,[30797,-25000,30800,-24984]),landing=await point(client,30802,-24990);
      for(const [name,kind,bounds] of [
        ["beside-apron","ROAD_SURFACE",[30804,-24996,30816,-24984]],
        ["crossing-apron","ROAD_SURFACE",[30808,-25000,30812,-24996]],
        ["retaining-wall","ARTIFICIAL_STRUCTURE",[30832,-25000,30835,-24984]],
      ] as const) await client.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
        VALUES($1,$2,$3,ST_Multi(ST_GeomFromGeoJSON($4)),'{}')`,[snapshot,name,kind,JSON.stringify(await polygon(client,[...bounds]))]);
      expect(await discoveryArtificialExclusions(client,footprint,"CLIFF_TO_APRON",face,footprint,landing)).toEqual([]);
      expect(await discoveryArtificialExclusions(client,footprint,"CLIFF_TO_APRON",face,footprint,await point(client,30810,-24998)))
        .toContain(`ARTIFICIAL_LANDING_ROAD_SURFACE:${snapshot}:crossing-apron`);
      expect(await discoveryArtificialExclusions(client,footprint,"CLIFF_TO_APRON",await polygon(client,[30832,-25000,30835,-24984]),footprint,landing))
        .toContain(`ARTIFICIAL_ARTIFICIAL_STRUCTURE:${snapshot}:retaining-wall`);

      const bounds:[number,number,number,number]=[30720,-25088,31232,-24576],sourceId=`apron-${randomUUID()}`;
      const payload={terrain:{source:{sourceId,sourceVersion:"v1",nativeCrs:"EPSG:3763",resolutionMetres:.5,
        license:"Fixture",attribution:"Fixture",analysisAllowed:true,assets:[{fileName:"fixture.tif",sha256:sha,byteSize:100,metricBounds:bounds}]},
        cell:{bounds,haloMetres:256},sourceManifestSha256:sha},configuration:{...discoveryScanConfiguration}};
      const native=DiscoveryNativeRunSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-native-run.v1",modality:"LIDAR",engine:"GEOMETRY",
        sourceEvidence:{sourceId,sourceSha256:sha,crs:"EPSG:3763",resolutionMetres:.5,metricBounds:bounds,coreBounds:bounds},
        candidates:[{stableKey:"connected-gentle-apron",kind:"CLIFF_TO_APRON",location:landing,footprint,base:footprint,sourceFace:face,
          metrics:{heightMetres:22.8,heightUncertaintyMetres:.5,faceSlopeDegrees:60,baseMeanSlopeDegrees:6.2,baseP90SlopeDegrees:12,
            baseMaxStepMetres:.4,prominenceMetres:null,areaSquareMetres:112},score:.4,
          reasonCodes:["CONNECTED_GENTLE_APRON","ROUGHNESS_RANKING_ONLY"],reviewFlags:["ROCK_MATERIAL_UNVERIFIED"]}],
        statistics:{minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:10,
          minimumLowCliffHeightMetres:2,maximumLowCliffHeightMetres:10,
          apronMinimumSourceHeightExclusiveMetres:20,apronPolicy:"connected-gentle-base-v1"}});
      const id=randomUUID(),lease=randomUUID(),workSha=discoveryDigest({id,payload});
      await client.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,lease_id,lease_until)
        VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','RUNNING',$4,clock_timestamp()+interval '5 minutes')`,[id,workSha,JSON.stringify(payload),lease]);
      await service.publish({jobId:id,leaseId:lease,workSha256:workSha,receipt:{schemaVersion:1,contract:"topomare.rockdev.discovery-scan-receipt.v1",status:"COMPLETED",
        runs:[native],artifacts:[],imageDigest:`sha256:${sha}`,resources:{wallSeconds:1,peakRssMiB:100,cpuThreads:1}}});
      const row=(await client.query("SELECT id,object_id FROM rockdev.discovery_candidates WHERE job_id=$1",[id])).rows[0];
      const resolved=await service.candidate(row.id);
      expect(resolved).toMatchObject({candidateKind:"CLIFF_TO_APRON",excluded:false,exclusionReasons:[],geologicalDecision:"NO_VETO",
        metrics:{heightMetres:22.8,baseMeanSlopeDegrees:6.2},base:footprint,sourceFace:face});
      expect(resolved?.footprint.coordinates[0]).toHaveLength(7);
      const [longitude,latitude]=landing.coordinates;
      expect((await service.map({west:longitude-.001,south:latitude-.001,east:longitude+.001,north:latitude+.001})).candidates)
        .toContainEqual(expect.objectContaining({objectId:row.object_id,candidateKind:"CLIFF_TO_APRON"}));
    });
  },30_000);

  it("rejects an apron landing in a verified street and an obstructed short-face base without excluding adjacent ground", async () => {
    await isolated(async client => {
      const id=randomUUID();
      // This change is transaction-local and rolled back with the immutable fixtures.
      await client.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
      await client.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,'https://example.org/isolated-geographic-fixture',$2,clock_timestamp(),'fixture','Fixture','{}',0,true)`,[id,sha]);
      for (const [name,bounds,uncertain] of [["street",[30000,-25000,30004,-24990],false],
        ["building",[30010,-25000,30014,-24990],false],["estimated-road",[30020,-25000,30024,-24990],true]] as const) {
        await client.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
          VALUES($1,$2,$3,ST_Multi(ST_GeomFromGeoJSON($4)),$5)`,[id,name,name==="building"?"BUILDING":"ROAD_SURFACE",
          JSON.stringify(await polygon(client,[...bounds])),JSON.stringify({uncertain})]);
      }
      const face=await polygon(client,[29990,-24999,29994,-24996]);
      const footprint=await polygon(client,[29998,-25001,30006,-24993]);
      const street=await polygon(client,[30000,-24999,30003,-24996]);
      const landing=await point(client,30002,-24997);
      const apron=await discoveryArtificialExclusions(client,footprint,"CLIFF_TO_APRON",face,street,landing);
      expect(apron.some(r=>r.startsWith("ARTIFICIAL_LANDING_ROAD_SURFACE:"))).toBe(true);
      const base=await discoveryArtificialExclusions(client,face,"LOW_CLIFF",face,street);
      expect(base.some(r=>r.startsWith("ARTIFICIAL_BASE_ROAD_SURFACE:"))).toBe(true);
      const beside=await polygon(client,[30005,-24999,30008,-24996]);
      expect(await discoveryArtificialExclusions(client,beside,"BOULDER",null)).toEqual([]);
      const estimated=await polygon(client,[30020,-24999,30023,-24996]);
      expect(await discoveryArtificialExclusions(client,estimated,"BOULDER",null)).toEqual([]);
      const building=await polygon(client,[30010,-24999,30013,-24996]);
      expect((await discoveryArtificialExclusions(client,building,"BOULDER",null))[0]).toMatch(/^ARTIFICIAL_BUILDING:/);
    });
  },30_000);

  it("rejects joint structure coverage and an artificial object anchor without rejecting uncertain or adjacent ground", async () => {
    await isolated(async client => {
      await client.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
      const snapshot=randomUUID();
      await client.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,'https://example.org/isolated-structure-fixture',$2,clock_timestamp(),'fixture','Fixture','{}',0,true)`,[snapshot,sha]);
      for(const [name,kind,bounds,uncertain] of [
        ["west-building","BUILDING",[30000,-25000,30004.5,-24990],false],
        ["east-building","BUILDING",[30005.5,-25000,30010,-24990],false],
        ["anchor-road","ROAD_SURFACE",[30020,-25000,30022,-24990],false],
        ["uncertain-building","BUILDING",[30040,-25000,30042,-24990],true],
      ] as const) await client.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
        VALUES($1,$2,$3,ST_Multi(ST_GeomFromGeoJSON($4)),$5)`,[snapshot,name,kind,JSON.stringify(await polygon(client,[...bounds])),JSON.stringify({uncertain})]);
      const joint=await polygon(client,[30000,-25000,30010,-24990]);
      const jointReasons=await discoveryArtificialExclusions(client,joint,"BOULDER",null,null,await point(client,30005,-24995));
      expect(jointReasons).toContain(`ARTIFICIAL_BUILDING:${snapshot}:west-building`);
      expect(jointReasons).toContain(`ARTIFICIAL_BUILDING:${snapshot}:east-building`);
      const coarse=await polygon(client,[30016,-25000,30026,-24990]);
      expect(await discoveryArtificialExclusions(client,coarse,"BOULDER",null,null,await point(client,30021,-24995)))
        .toContain(`ARTIFICIAL_ANCHOR_ROAD_SURFACE:${snapshot}:anchor-road`);
      expect(await discoveryArtificialExclusions(client,coarse,"BOULDER",null,null,await point(client,30024,-24995))).toEqual([]);
      expect(await discoveryArtificialExclusions(client,await polygon(client,[30036,-25000,30046,-24990]),"BOULDER",null,null,await point(client,30041,-24995))).toEqual([]);
    });
  },30_000);

  it("publishes nearby separate objects, associates overlapping evidence, and rejects unsupported or unbound receipts", async () => {
    await isolated(async(client,service)=>{
      await client.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      const sourceId=`fixture-${randomUUID()}`,bounds:[number,number,number,number]=[30720,-25088,31232,-24576];
      const payload={terrain:{source:{sourceId,sourceVersion:"v1",nativeCrs:"EPSG:3763",resolutionMetres:.5,
        license:"fixture",attribution:"Fixture",analysisAllowed:true,assets:[{fileName:"fixture.tif",sha256:sha,byteSize:100,metricBounds:bounds}]},
        cell:{bounds,haloMetres:256},sourceManifestSha256:sha},configuration:{}};
      const candidate=async(key:string,x:number)=>({stableKey:key,kind:"BOULDER" as const,location:await point(client,x+1.5,-24998.5),
        footprint:await polygon(client,[x,-25000,x+3,-24997]),base:null,sourceFace:null,
        metrics:{heightMetres:3,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,
          baseMaxStepMetres:null,prominenceMetres:3,areaSquareMetres:9},score:.7,reasonCodes:["ISOLATED_FIXTURE"],reviewFlags:["ROCK_MATERIAL_UNVERIFIED"]});
      const run:DiscoveryNativeRun=DiscoveryNativeRunSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-native-run.v1",modality:"LIDAR",engine:"GEOMETRY",
        sourceEvidence:{sourceId,sourceSha256:sha,crs:"EPSG:3763",resolutionMetres:.5,metricBounds:bounds,coreBounds:bounds},
        candidates:[await candidate("one",30800),await candidate("two",30805)],statistics:{}});
      const issue=async(r:DiscoveryNativeRun,issuedPayload:Record<string,unknown>=payload)=>{
        const id=randomUUID(),lease=randomUUID(),workSha=discoveryDigest({id,payload:issuedPayload});
        await client.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,lease_id,lease_until)
          VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','RUNNING',$4,clock_timestamp()+interval '5 minutes')`,[id,workSha,JSON.stringify(issuedPayload),lease]);
        return {jobId:id,leaseId:lease,workSha256:workSha,receipt:{schemaVersion:1,contract:"topomare.rockdev.discovery-scan-receipt.v1",status:"COMPLETED",
          runs:[r],artifacts:[],imageDigest:`sha256:${sha}`,resources:{wallSeconds:1,peakRssMiB:100,cpuThreads:1}}};
      };
      const first=await issue(run);expect((await service.publish(first)).replayed).toBe(false);
      expect((await service.publish(first)).replayed).toBe(true);
      const second=await issue({...run,candidates:[await candidate("same-physical-one",30800.2)]});
      await service.publish(second);
      const rows=(await client.query("SELECT id,object_id FROM rockdev.discovery_candidates WHERE job_id=ANY($1::uuid[])",[ [first.jobId,second.jobId] ])).rows;
      expect(rows).toHaveLength(3);expect(new Set(rows.map(r=>r.object_id)).size).toBe(2);
      const resolved=await service.candidate(rows[0].id);expect(resolved?.geologicalDecision).toBe("NO_VETO");
      expect(resolved?.score).toBe(.7);

      // A newer independent visual detection adds evidence without erasing
      // measured terrain quantities or changing the physical object identity.
      await client.query(`INSERT INTO rockdev.discovery_model_activations(id,modality,reason) VALUES($1,'VISUAL','Isolated bootstrap fixture')`,[randomUUID()]);
      const visualBase=await candidate("visual-one",30800.2);
      const visualCandidate={...visualBase,metrics:{...visualBase.metrics,heightMetres:null,prominenceMetres:null}};
      const visualPayload={configuration:payload.configuration,imagery:payload.terrain};
      const visualStatistics={windowPixels:256,overlapPixels:128,objectExtentPolicy:"individual-object-extent-v1",scoreThreshold:.03,
        complete:true,windowsCompleted:1,windowsTotal:1,modelVersion:"owlvit-cbc355fb364588351c5d51c7f74465e8e7ec6f72-aerial-rock-v2"};
      const visual=await issue({...run,modality:"VISUAL",engine:"OWL_VIT",statistics:visualStatistics,candidates:[{...visualCandidate,score:.9}]},visualPayload);
      await service.publish(visual);
      const visualRow=(await client.query("SELECT id,object_id FROM rockdev.discovery_candidates WHERE job_id=$1",[visual.jobId])).rows[0];
      const fused=await service.candidate(visualRow.id);
      expect(fused?.metrics.heightMetres).toBe(3);expect(fused?.metrics.prominenceMetres).toBe(3);
      expect(fused?.modalities.toSorted()).toEqual(["LIDAR","VISUAL"]);expect(fused?.score).toBe(.9);

      const corners=await Promise.all([point(client,bounds[0],bounds[1]),point(client,bounds[2],bounds[3])]);
      const viewport={west:Math.min(...corners.map(p=>p.coordinates[0]))-.001,south:Math.min(...corners.map(p=>p.coordinates[1]))-.001,
        east:Math.max(...corners.map(p=>p.coordinates[0]))+.001,north:Math.max(...corners.map(p=>p.coordinates[1]))+.001};
      const short=await candidate("unverified-short-face",30820);
      const shortReceipt=await issue({...run,modality:"VISUAL",engine:"OWL_VIT",statistics:visualStatistics,candidates:[{...short,kind:"LOW_CLIFF",
        metrics:{...short.metrics,heightMetres:null,prominenceMetres:null}}]},visualPayload);
      await service.publish(shortReceipt);
      const shortRow=(await client.query("SELECT id,object_id FROM rockdev.discovery_candidates WHERE job_id=$1",[shortReceipt.jobId])).rows[0];
      expect((await service.map(viewport)).candidates.some(c=>c.objectId===shortRow.object_id)).toBe(false);
      expect((await service.map({...viewport,includeExcluded:"true"})).candidates.some(c=>c.objectId===shortRow.object_id)).toBe(true);
      expect((await service.candidate(shortRow.id))?.exclusionReasons).toContain("SHORT_CLIFF_HEIGHT_AND_BASE_UNVERIFIED");

      // Current human assessment and correction are exercised with real
      // verified field-photo bindings in discovery-context.integration.test.ts.

      const changed=await issue({...run,sourceEvidence:{...run.sourceEvidence,sourceSha256:"b".repeat(64)}});
      await expect(service.publish(changed)).rejects.toMatchObject({code:"scan_source_binding"});
      expect((await client.query("SELECT count(*)::int n FROM rockdev.discovery_receipts WHERE job_id=$1",[changed.jobId])).rows[0].n).toBe(0);
      await expect(service.publish({...first,receipt:{...first.receipt,runs:[{...run,candidates:[{...run.candidates[0],kind:"SAND"}]}]}})).rejects.toThrow();
      const stale=await issue(run);
      await expect(service.publish({...stale,leaseId:randomUUID()})).rejects.toMatchObject({code:"lease_lost"});
      const crossed=await polygon(client,[30800,-25000,30804,-24996]);
      [crossed.coordinates[0][1],crossed.coordinates[0][2]]=[crossed.coordinates[0][2],crossed.coordinates[0][1]];
      const badBase=await issue({...run,candidates:[{...run.candidates[0]!,base:crossed}]});
      await expect(service.publish(badBase)).rejects.toMatchObject({code:"candidate_geometry"});
      const distantFace=await issue({...run,candidates:[{...run.candidates[0]!,sourceFace:await polygon(client,[40000,-25000,40003,-24997])}]});
      await expect(service.publish(distantFace)).rejects.toMatchObject({code:"candidate_geometry"});
      const edge=await candidate("east-boundary",bounds[2]-1.5);
      const nativeX=Number((await client.query("SELECT ST_X(ST_Transform(ST_GeomFromGeoJSON($1),3763)) x",[JSON.stringify(edge.location)])).rows[0].x);
      const edgeBounds:[number,number,number,number]=[bounds[0],bounds[1],nativeX,bounds[3]];
      const onBoundary=await issue({...run,candidates:[edge],sourceEvidence:{...run.sourceEvidence,coreBounds:edgeBounds}}, {...payload,terrain:{...payload.terrain,cell:{...payload.terrain.cell,bounds:edgeBounds}}});
      await expect(service.publish(onBoundary)).rejects.toMatchObject({code:"candidate_geometry"});
    });
  },30_000);
});
