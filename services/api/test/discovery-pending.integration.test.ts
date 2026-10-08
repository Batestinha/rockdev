import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('queued detection admission',()=>{
  it('finds runnable work despite slow maintenance reads and respects leases and retry delays',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const id=randomUUID(),hash=discoveryDigest(id);
      // Raster map publication was retired; use an eligible maintenance job.
      await c.query("INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory) VALUES($1,$2,'REFRESH_PRIORITIES','{}',$2,'MAINLAND')",[id,hash]);
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      const constrained={...pool,query:async(sql:string,values?:unknown[])=>{
        if(sql.includes('discovery_receipts')||sql.includes('discovery_context_target'))throw Error('Maintenance read exceeded the scheduler deadline');
        return pool.query(sql,values);
      }} as typeof pool;
      await c.query('SET LOCAL ROLE rockdev_api');
      await expect(new DiscoveryService(constrained).pending()).resolves.toBe(true);
      await c.query("UPDATE rockdev.discovery_jobs SET retry_after=clock_timestamp()+interval '1 hour' WHERE id=$1",[id]);
      await expect(new DiscoveryService(pool).pending()).resolves.toBe(false);
      await c.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',retry_after='epoch',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",[id,randomUUID()]);
      await expect(new DiscoveryService(pool).pending()).resolves.toBe(false);
      await c.query("UPDATE rockdev.discovery_jobs SET lease_until=clock_timestamp()-interval '1 minute' WHERE id=$1",[id]);
      await expect(new DiscoveryService(constrained).pending()).resolves.toBe(true);
    });
  });
});
