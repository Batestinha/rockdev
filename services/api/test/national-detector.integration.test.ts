import {readFile} from "node:fs/promises";
import {randomUUID,createHash} from "node:crypto";
import pg from "pg";
import {describe,it,expect} from "vitest";
import {CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION,type NationalDetectorWork,NationalDetectorRunSchema} from "@topomare/rockdev-contracts";
import {NationalDetectorService,nationalDigest} from "../src/rockdev/national-detector-service.js";

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)("national grid scheduling and provenance (isolated PostgreSQL)",()=>{
  it("needs no places, respects pause/rotation, resumes stages and rejects changed inputs and stale leases",async()=>{
    const url=new URL((await readFile(file!,"utf8")).trim());
    if(url.hostname!=="127.0.0.1"||url.port!=="55437"||url.pathname!=="/rockdev")throw Error("isolated fixture required");
    const pool=new pg.Pool({connectionString:url.toString(),max:2}),service=new NationalDetectorService(pool);
    const suffix=randomUUID();const actor=randomUUID();
    try {
      await pool.query("UPDATE rockdev.national_processing_control SET paused=true");
      const before=Number((await pool.query("SELECT count(*) n FROM rockdev.development_place_containers")).rows[0].n);
      const setup=async(territory:"MAINLAND"|"MADEIRA",crs:3763|5016)=>{
        const coverage=(await pool.query("SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(0,0,2000,2000,$1),4326))::jsonb g",[crs])).rows[0].g;
        const source={schemaVersion:1,contract:"topomare.rockdev.national-detector-source.v1",sourceId:`fixture-${territory}-${suffix}`,
          sourceVersion:"v1",territory,title:"Isolated source",acquiredAt:null,product:"DTM",nativeCrs:`EPSG:${crs}`,
          verticalDatum:territory==="MAINLAND"?"Cascais":"Funchal",resolutionMetres:0.5,coverage,license:"CC BY 4.0",attribution:"Fixture",
          metadataUrl:"https://example.org/isolated-fixture",analysisAllowed:true,sampleVerifiedAt:new Date().toISOString(),
          assets:[{fileName:"fixture.tif",sha256:"a".repeat(64),byteSize:100,metricBounds:[0,0,2000,2000],downloadUrl:null}],
          access:{fileName:"access.geojson",sha256:"b".repeat(64),byteSize:100,snapshotAt:new Date().toISOString(),crs:"EPSG:4326"}};
        const profile={profileId:randomUUID(),sourceManifestSha256:nationalDigest(source),geography:coverage,algorithm:"CLIFF_TOE_APRON_GRID_V2",
          algorithmSha256:"c".repeat(64),configuration:CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION,configurationSha256:nationalDigest(CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION)};
        expect((await service.register(source,profile,actor)).queued).toBe(1);
        expect((await service.register(source,profile,actor)).queued).toBe(0);
        await expect(service.register({...source,title:"changed"},{...profile,sourceManifestSha256:nationalDigest({...source,title:"changed"})},actor)).rejects.toThrow("different immutable inputs");
        return {source,profile};
      };
      await setup("MAINLAND",3763);await setup("MADEIRA",5016);
      expect(await service.pending()).toBe(false);expect(await service.claim()).toBeUndefined();
      await pool.query("UPDATE rockdev.national_processing_control SET paused=false,priority=CASE WHEN territory='MADEIRA' THEN 99 ELSE 0 END,last_claim_at='epoch' WHERE territory IN ('MAINLAND','MADEIRA')");
      const island=(await service.claim())!;expect(island.source.territory).toBe("MADEIRA");
      const mainland=(await service.claim())!;expect(mainland.source.territory).toBe("MAINLAND");
      expect(await service.heartbeat(mainland.jobId,randomUUID())).toBe(false);
      const advance=async(w:NationalDetectorWork,stage:"ACQUIRE"|"PREPARE"|"SCAN"|"PUBLISH",run?:unknown)=>{
        const artifacts=stage==="ACQUIRE"?[...w.source.assets,w.source.access].map(({fileName,sha256,byteSize})=>({fileName,sha256,byteSize})):
          stage==="PREPARE"?["analysis.tif","aoi.geojson","access.geojson","configuration.json"].map(fileName=>({fileName,sha256:"d".repeat(64),byteSize:10})):
          [{fileName:"run.json",sha256:createHash("sha256").update(JSON.stringify(run)).digest("hex"),byteSize:Buffer.byteLength(JSON.stringify(run))}];
        const identity={jobId:w.jobId,stage,artifacts};
        const receipt={...identity,leaseId:w.leaseId,receiptSha256:nationalDigest(identity)};
        expect((await service.advance(receipt)).replayed).toBe(false);
        expect((await service.advance(receipt)).replayed).toBe(true);
        await expect(service.advance({...receipt,receiptSha256:"0".repeat(64)})).rejects.toThrow("digest is invalid");
      };
      await advance(mainland,"ACQUIRE");await advance(mainland,"PREPARE");
      await service.failed(mainland.jobId,mainland.leaseId,"isolated-resume");
      await pool.query("UPDATE rockdev.national_detector_jobs SET retry_after='epoch' WHERE id=$1",[mainland.jobId]);
      const resumed=(await service.claim())!;expect(resumed.jobId).toBe(mainland.jobId);expect(resumed.stage).toBe("SCAN");expect(resumed.leaseId).not.toBe(mainland.leaseId);
      const run=NationalDetectorRunSchema.parse({schemaVersion:1,contract:"topomare.rockdev.national-detector-run.v1",jobId:resumed.jobId,jobKey:resumed.jobKey,
        algorithmSha256:resumed.profile.algorithmSha256,sourceManifestSha256:resumed.profile.sourceManifestSha256,
        profileDigest:resumed.profile.configurationSha256,candidates:[],generatedAt:new Date().toISOString()});
      await advance(resumed,"SCAN",run);
      await expect(service.publish(run,mainland.leaseId)).rejects.toThrow("current lease");
      expect((await service.publish(run,resumed.leaseId)).replayed).toBe(false);
      expect((await service.publish(run,resumed.leaseId)).replayed).toBe(true);
      await advance(resumed,"PUBLISH",run);
      expect((await service.status()).latestRunId).toBe(resumed.jobId);
      expect((await service.candidates({west:-32,south:29,east:-6,north:43,limit:100,offset:0})).candidates).toEqual([]);
      expect(Number((await pool.query("SELECT count(*) n FROM rockdev.development_place_containers")).rows[0].n)).toBe(before);
      await pool.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MADEIRA'");
      expect(await service.heartbeat(island.jobId,island.leaseId)).toBe(false);
    }finally{await pool.query("UPDATE rockdev.national_processing_control SET paused=true");await pool.end();}
  },30000);
});
