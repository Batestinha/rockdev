import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,it,expect} from 'vitest';
import type {PoolClient} from 'pg';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {pendingDiscoveryContextRefresh,refreshDiscoveryContexts} from '../src/rockdev/discovery-context-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function scan(c:PoolClient,sourceId=randomUUID(),queuedAt='2026-01-01') {
  const id=randomUUID();
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,queued_at,completed_at)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',$4,clock_timestamp())`,
  [id,discoveryDigest(id),{terrain:{source:{sourceId,nativeCrs:'EPSG:3763'},cell:{bounds:[0,0,512,512]}}},queuedAt]);
  return {id,sourceId};
}
async function evidence(c:PoolClient,job:Awaited<ReturnType<typeof scan>>,count:number) {
  const seed=randomUUID();
  await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
    SELECT md5($1||n)::uuid,'BOULDER',ST_SetSRID(ST_MakePoint(-9,38),4326),ST_MakeEnvelope(-9,38,-8.9999,38.0001,4326)
    FROM generate_series(1,$2::int) n`,[seed,count]);
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
    SELECT md5('candidate'||$1||n)::uuid,o.id,$3,n::text,'BOULDER','LIDAR','GEOMETRY',$4,$5,o.location,o.footprint,.7,
      jsonb_build_object('retainedEvidence',repeat(md5(n::text),32)),false
    FROM generate_series(1,$2::int) n JOIN rockdev.discovery_objects o ON o.id=md5($1||n)::uuid`,[seed,count,job.id,job.sourceId,'a'.repeat(64)]);
  return (await c.query<{id:string;object_id:string}>('SELECT id,object_id FROM rockdev.discovery_candidates WHERE job_id=$1 ORDER BY id',[job.id])).rows;
}
async function parity(c:PoolClient) {
  const {rows}=await c.query(`WITH expected AS (SELECT candidate_id,object_id,observation_id,context_epoch FROM rockdev.discovery_context_targets),
    actual AS (SELECT * FROM rockdev.discovery_context_target_ids)
    SELECT * FROM ((SELECT * FROM expected EXCEPT SELECT * FROM actual) UNION ALL (SELECT * FROM actual EXCEPT SELECT * FROM expected)) differences`);
  expect(rows).toEqual([]);
}
async function assess(c:PoolClient) {
  await c.query(`INSERT INTO rockdev.discovery_context_assessments(id,object_id,candidate_id,observation_id,context_epoch,kind,geology,geological_gate,exclusion_reasons,excluded,score_adjustment,source_state)
    SELECT gen_random_uuid(),object_id,candidate_id,observation_id,context_epoch,'BOULDER','{}','{}','{}',false,0,'{}'
    FROM rockdev.discovery_context_target_ids ON CONFLICT DO NOTHING`);
}
describe.skipIf(!file)('context admission identities (isolated PostGIS)',()=>{
  it('backfills immutable keys, captures runtime inserts and prevents projection writes',async()=>{
    await discoveryDatabaseFixture(file!,async(c)=>{
      await evidence(c,await scan(c),3);await assess(c);
      // Reapply only the new migration in this rolled-back isolated transaction
      // to exercise its backfill against already existing assessment evidence.
      await c.query(`DROP TRIGGER discovery_context_assessment_keys_capture ON rockdev.discovery_context_assessments;
        DROP FUNCTION rockdev.capture_discovery_context_assessment_key();
        DROP TABLE rockdev.discovery_context_assessment_keys`);
      await c.query(await readFile(new URL('../../../db/migrations/262_discovery_context_assessment_keys.sql',import.meta.url),'utf8'));
      const keys=()=>c.query(`SELECT * FROM (
        (SELECT id,candidate_id,observation_id,context_epoch FROM rockdev.discovery_context_assessments
         EXCEPT SELECT assessment_id,candidate_id,observation_id,context_epoch FROM rockdev.discovery_context_assessment_keys)
        UNION ALL
        (SELECT assessment_id,candidate_id,observation_id,context_epoch FROM rockdev.discovery_context_assessment_keys
         EXCEPT SELECT id,candidate_id,observation_id,context_epoch FROM rockdev.discovery_context_assessments)) differences`);
      expect((await keys()).rows).toEqual([]);
      await c.query("INSERT INTO rockdev.discovery_context_epochs(source_kind) VALUES('BOOTSTRAP')");
      await c.query('SET LOCAL ROLE rockdev_api');await assess(c);await c.query('RESET ROLE');
      expect((await keys()).rows).toEqual([]);
      await c.query('SAVEPOINT denied_projection_write');await c.query('SET LOCAL ROLE rockdev_api');
      await expect(c.query('DELETE FROM rockdev.discovery_context_assessment_keys')).rejects.toMatchObject({code:'42501'});
      await c.query('ROLLBACK TO SAVEPOINT denied_projection_write');
      await c.query('SAVEPOINT immutable_projection');
      await expect(c.query('UPDATE rockdev.discovery_context_assessment_keys SET context_epoch=context_epoch')).rejects.toThrow();
      await c.query('ROLLBACK TO SAVEPOINT immutable_projection');
      // Prove admission has no dependency on the large full evidence heap.
      await c.query('REVOKE SELECT ON rockdev.discovery_context_assessments FROM rockdev_api');
      await c.query('SET LOCAL ROLE rockdev_api');expect(await pendingDiscoveryContextRefresh(c)).toBe(false);
    });
  },30_000);
  it('preserves review identity, scan supersession, human fallback and removal semantics',async()=>{
    await discoveryDatabaseFixture(file!,async(c)=>{
      const first=await scan(c),rows=await evidence(c,first,4);
      await parity(c);expect(await pendingDiscoveryContextRefresh(c)).toBe(true);
      await assess(c);expect(await pendingDiscoveryContextRefresh(c)).toBe(false);
      const observed=randomUUID(),actor=randomUUID();
      await c.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
        VALUES($1,$2,1,$3,$4,'{}','UNCERTAIN','REVIEW',clock_timestamp())`,[observed,rows[0]!.object_id,actor,discoveryDigest(observed)]);
      await parity(c);expect(await pendingDiscoveryContextRefresh(c)).toBe(true); // NULL does not match a human observation.
      await assess(c);expect(await pendingDiscoveryContextRefresh(c)).toBe(false);
      const secondObservation=randomUUID();
      await c.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
        VALUES($1,$2,2,$3,$4,'{}','UNCERTAIN','REVIEW',clock_timestamp())`,[secondObservation,rows[0]!.object_id,actor,discoveryDigest(secondObservation)]);
      await parity(c);expect(await pendingDiscoveryContextRefresh(c)).toBe(true);
      await assess(c);expect(await pendingDiscoveryContextRefresh(c)).toBe(false);
      await scan(c,first.sourceId,'2026-01-02'); // Empty newer scan: retain only the human-reviewed object's evidence.
      await parity(c);expect((await c.query('SELECT object_id FROM rockdev.discovery_context_target_ids')).rows).toEqual([{object_id:rows[0]!.object_id}]);
      await c.query(`INSERT INTO rockdev.discovery_candidate_removals(object_id,boundary_snapshot_id,reason,retained_candidate_ids)
        SELECT $1,id,'Isolated removed candidate regression',$2 FROM rockdev.discovery_boundary_snapshots
        WHERE dataset='ARRABIDA' ORDER BY created_at DESC LIMIT 1`,[rows[0]!.object_id,[rows[0]!.id]]);
      await parity(c);expect((await c.query('SELECT * FROM rockdev.discovery_context_target_ids')).rows).toEqual([]);
    });
  },30_000);
  it('checks an already-assessed 40,000-object queue within the scheduler deadline, then notices a new epoch',async()=>{
    await discoveryDatabaseFixture(file!,async(c)=>{
      const started=performance.now();
      const job=await scan(c);await evidence(c,job,40_000);
      // Historical epochs must not make the admission read grow with all past assessments.
      for(let n=0;n<3;n++){
        await c.query("INSERT INTO rockdev.discovery_context_epochs(source_kind) VALUES('BOOTSTRAP')");await assess(c);
      }
      console.info(`Context admission fixture prepared in ${Math.round(performance.now()-started)}ms; query deadline remains 1500ms`);
      // Check both stale estimates after a large import and fresh statistics.
      // The regression was a nested anti-join scanning the assessed CTE for
      // every target, not merely a slow index lookup.
      await c.query('SET LOCAL ROLE rockdev_api');await c.query("SET LOCAL statement_timeout='1500ms'");
      for(let n=0;n<3;n++)expect(await pendingDiscoveryContextRefresh(c)).toBe(false);
      // The key comparison gets room in memory for this transaction only (temp-file spills, 2026-11-10).
      expect((await c.query<{work_mem:string}>('SHOW work_mem')).rows[0]!.work_mem).toBe('32MB');
      expect((await refreshDiscoveryContexts(c,{limit:1})).refreshed).toBe(0);
      await c.query('RESET ROLE');await c.query("SET LOCAL statement_timeout='0'");
      await c.query('ANALYZE rockdev.discovery_candidates');await c.query('ANALYZE rockdev.discovery_context_assessments');
      await c.query("SET LOCAL statement_timeout='1500ms'");expect(await pendingDiscoveryContextRefresh(c)).toBe(false);
      await c.query("INSERT INTO rockdev.discovery_context_epochs(source_kind) VALUES('BOOTSTRAP')");
      await c.query('SET LOCAL ROLE rockdev_api');expect(await pendingDiscoveryContextRefresh(c)).toBe(true);
      expect((await refreshDiscoveryContexts(c,{limit:1})).refreshed).toBe(1);
      expect(await pendingDiscoveryContextRefresh(c)).toBe(true); // Bounded batch is not a false all-done signal.
    });
  },240_000); // Allow fixture/trigger population on a constrained host; query checks stay at 1500ms.
});
