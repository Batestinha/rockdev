import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {DiscoveryService,pendingRunnableDiscoveryWork} from '../src/rockdev/discovery-service.js';
import {queueNativeFixture} from './native-scanner-fixture.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('queued detection admission',()=>{
  it('finds runnable work despite slow maintenance reads and respects leases and retry delays',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {jobs}=await queueNativeFixture(c,pool);
      expect(jobs).toHaveLength(1);
      const id=jobs[0]!.id;
      const constrained={...pool,query:async(sql:string,values?:unknown[])=>{
        if(sql.includes('discovery_receipts')||sql.includes('discovery_context_target'))throw Error('Maintenance read exceeded the scheduler deadline');
        return pool.query(sql,values);
      }} as typeof pool;
      await c.query('SET LOCAL ROLE rockdev_api');
      await expect(new DiscoveryService(constrained).pending()).resolves.toBe(true);
      await c.query("UPDATE rockdev.discovery_jobs SET retry_after=clock_timestamp()+interval '1 hour' WHERE id=$1",[id]);
      await expect(pendingRunnableDiscoveryWork(pool)).resolves.toBe(false);
      await c.query("UPDATE rockdev.discovery_jobs SET state='RUNNING',retry_after='epoch',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1",[id,randomUUID()]);
      await expect(pendingRunnableDiscoveryWork(pool)).resolves.toBe(false);
      await c.query("UPDATE rockdev.discovery_jobs SET lease_until=clock_timestamp()-interval '1 minute' WHERE id=$1",[id]);
      await expect(new DiscoveryService(constrained).pending()).resolves.toBe(true);
      await c.query("UPDATE rockdev.national_processing_control SET paused=true WHERE territory='MAINLAND'");
      await expect(pendingRunnableDiscoveryWork(pool)).resolves.toBe(false);
    });
  },60_000);
});
