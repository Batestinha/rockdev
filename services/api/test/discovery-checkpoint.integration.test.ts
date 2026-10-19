import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {DiscoveryScanReceiptSchema} from "@topomare/rockdev-contracts";
import {DiscoveryService} from "../src/rockdev/discovery-service.js";
import {discoveryDigest} from "../src/rockdev/discovery-support.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";

import {queueNativeFixture} from './native-scanner-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("discovery checkpoint executable identity (isolated PostGIS)",()=>{
  it("resumes only a checkpoint produced by this worker image and preserves earlier immutable receipts",async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      const oldImage=`sha256:${discoveryDigest("previous executable")}`,newImage=`sha256:${discoveryDigest("current executable")}`;
      const service=new DiscoveryService(pool,{imageDigest:newImage});
      const {jobs}=await queueNativeFixture(c,pool,service);
      expect(jobs).toHaveLength(1);
      const job=jobs[0]!;
      const sha=discoveryDigest("retained checkpoint"),checkpoint={key:`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:100,mediaType:"application/json"};
      const receipt=DiscoveryScanReceiptSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-scan-receipt.v1",
        status:"CHECKPOINT",checkpoint,runs:[],artifacts:[],imageDigest:oldImage,resources:{wallSeconds:1,peakRssMiB:100,cpuThreads:1}});
      const receiptId=randomUUID();
      await c.query("INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,$4,false)",
        [receiptId,job.id,discoveryDigest(receipt),JSON.stringify(receipt)]);
      const reset=()=>c.query(`UPDATE rockdev.discovery_jobs SET state='QUEUED',lease_id=NULL,lease_until=NULL,checkpoint=$2 WHERE id=$1`,[job.id,JSON.stringify(checkpoint)]);
      await reset();
      const restarted=await service.claim('foreground');expect(restarted?.jobId).toBe(job.id);expect(restarted).not.toHaveProperty("checkpoint");
      expect((await c.query("SELECT checkpoint FROM rockdev.discovery_jobs WHERE id=$1",[job.id])).rows[0].checkpoint).toBeNull();
      expect((await c.query("SELECT receipt FROM rockdev.discovery_receipts WHERE id=$1",[receiptId])).rows[0].receipt).toEqual(receipt);
      await reset();
      const resumed=await new DiscoveryService(pool,{imageDigest:oldImage}).claim('foreground');
      expect(resumed?.jobId).toBe(job.id);expect(resumed?.checkpoint).toEqual(checkpoint);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_receipts WHERE job_id=$1",[job.id])).rows[0].n).toBe(1);
    });
  },60_000);
});
