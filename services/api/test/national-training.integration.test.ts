import {readFile} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import pg from "pg";
import {describe,it,expect} from "vitest";
import {CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION,NationalTrainingSnapshotSchema} from "@topomare/rockdev-contracts";
import {NationalDetectorService,nationalDigest} from "../src/rockdev/national-detector-service.js";
import {NationalTrainingService} from "../src/rockdev/national-training-service.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import type {AccessService} from "../src/access-service.js";
const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)("national manual evidence with restricted API role",()=>{
  it("finds standalone boulders by source geography, renews work and excludes later blocked evidence",async()=>{
    const url=new URL((await readFile(file!,"utf8")).trim());
    if(url.hostname!=="127.0.0.1"||url.port!=="55437"||url.pathname!=="/rockdev")throw Error("isolated database required");
    const owner=new pg.Pool({connectionString:url.toString(),max:1});
    const pool=new pg.Pool({connectionString:url.toString(),max:2,options:"-c role=rockdev_api"});
    const actor=randomUUID(),access={check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:actor})} as unknown as AccessService;
    const places=new RockdevPlaceService(pool,access),detector=new NationalDetectorService(pool),learning=new NationalTrainingService(pool);
    try{
      await owner.query("UPDATE rockdev.national_processing_control SET paused=true");
      const origin=102000+4000*Number((await owner.query("SELECT count(*) n FROM rockdev.national_source_releases WHERE source_id LIKE 'learning-%'")).rows[0].n);
      const coverage=(await owner.query("SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1::double precision,202000,$1::double precision+2000,204000,3763),4326))::jsonb g",[origin])).rows[0].g;
      const location=(await owner.query("SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point($1::double precision+1000,203000),3763),4326))::jsonb g",[origin])).rows[0].g;
      const source={schemaVersion:1,contract:"topomare.rockdev.national-detector-source.v1",sourceId:`learning-${randomUUID()}`,sourceVersion:"v1",territory:"MAINLAND",
        title:"Isolated learning",acquiredAt:null,product:"DTM",nativeCrs:"EPSG:3763",verticalDatum:"Cascais",resolutionMetres:.5,coverage,license:"CC BY 4.0",attribution:"Fixture",
        metadataUrl:"https://example.org/fixture",analysisAllowed:true,sampleVerifiedAt:new Date().toISOString(),
        assets:[{fileName:"dtm.tif",sha256:"a".repeat(64),byteSize:100,metricBounds:[origin,202000,origin+2000,204000],downloadUrl:null}],
        access:{fileName:"access.geojson",sha256:"b".repeat(64),byteSize:100,snapshotAt:new Date().toISOString(),crs:"EPSG:4326"}};
      const profile={profileId:randomUUID(),sourceManifestSha256:nationalDigest(source),geography:coverage,algorithm:"CLIFF_TOE_APRON_GRID_V2",algorithmSha256:"c".repeat(64),
        configuration:CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION,configurationSha256:nationalDigest(CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION)};
      await detector.register(source,profile,actor);
      const boulder=await places.createBoulder(actor,{mutationId:randomUUID(),name:"Independent national training fixture",parentPlaceId:null,expectedParentAggregateRevision:null,location,positionSource:"MANUAL"});
      expect(await learning.manualClaim()).toBeUndefined();
      await owner.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      expect(await learning.pending()).toBe(true);
      const work=(await learning.manualClaim())!;expect(work.boulderId).toBe(boulder.place.placeId);expect(work.work.cell.x).toBe(origin/2000);
      expect(await learning.heartbeat("manual",work.work.jobId,randomUUID())).toBe(false);
      expect(await learning.heartbeat("manual",work.work.jobId,work.work.leaseId)).toBe(true);
      const channels={slope:Array(256).fill(.5),roughness:Array(256).fill(.5),localRelief:Array(256).fill(.5),curvature:Array(256).fill(0)};
      const receipt={jobId:work.work.jobId,leaseId:work.work.leaseId,workSha256:nationalDigest(work),extractorSha256:"d".repeat(64),imageDigest:`sha256:${"e".repeat(64)}`,channels,eligibility:"INCLUDED"};
      await expect(learning.manualPublish({...receipt,workSha256:"f".repeat(64)})).rejects.toMatchObject({code:"manual_binding"});
      expect((await learning.manualPublish(receipt)).replayed).toBe(false);
      expect((await learning.manualPublish(receipt)).replayed).toBe(true);
      const items=await learning.items(profile.profileId);expect(items).toHaveLength(1);expect(items[0]!.sourceKind).toBe("MANUAL_BOULDER");
      const snapshot=NationalTrainingSnapshotSchema.parse({schemaVersion:1,contract:"topomare.rockdev.national-training-snapshot.v1",snapshotId:randomUUID(),
        profile,profileSha256:nationalDigest(profile),cutoffAt:new Date().toISOString(),items});
      expect(await learning.stale(snapshot)).toBe(false);
      await expect(learning.freeze(profile.profileId,actor)).rejects.toMatchObject({code:"training_not_ready"});
      await places.transition(actor,boulder.place.placeId,{mutationId:randomUUID(),expectedAggregateRevision:1,lifecycle:"BUSTED",reason:"Isolated stale-evidence test"});
      expect(await learning.items(profile.profileId)).toEqual([]);expect(await learning.stale(snapshot)).toBe(true);
      await expect(pool.query("UPDATE rockdev.national_manual_features SET channels='{}' WHERE job_id=$1",[work.work.jobId])).rejects.toThrow();
      await expect(owner.query("DELETE FROM rockdev.national_manual_features WHERE job_id=$1",[work.work.jobId])).rejects.toThrow("immutable");
      await expect(owner.query("UPDATE rockdev.national_manual_feature_jobs SET cell_x=0 WHERE id=$1",[work.work.jobId])).rejects.toThrow("immutable");
    }finally{await owner.query("UPDATE rockdev.national_processing_control SET paused=true");await pool.end();await owner.end();}
  },30000);
});
