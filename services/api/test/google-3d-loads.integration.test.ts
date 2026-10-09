import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {afterAll,beforeAll,beforeEach,describe,expect,it} from 'vitest';
import {Google3DLoadService} from '../src/rockdev/google-3d-load-service.js';

const file=process.env.ROCKDEV_GOOGLE_3D_TEST_DATABASE_FILE;
// The old shared UTC 150/4500 policy is no longer an admission authority.
// Its immutable ledger remains readable for v2 baseline reconciliation.
// Current quota/concurrency behavior is in map-3d-budget.integration.test.ts.
describe.skipIf(!file)('retired Google 3D admission writer in migrated PostgreSQL',()=>{
  let owner:pg.Pool,api:pg.Pool;
  beforeAll(async()=>{
    const url=new URL((await readFile(file!,'utf8')).trim()),runnerPort=process.env.ROCKDEV_GOOGLE_3D_TEST_DATABASE_PORT;
    const dedicated=url.port==='55488'&&url.pathname==='/rockdev_google_3d_test';
    const isolatedRunner=runnerPort&&url.port===runnerPort&&url.pathname==='/rockdev';
    if(url.hostname!=='127.0.0.1'||!(dedicated||isolatedRunner))throw Error('Dedicated Google 3D test database required');
    owner=new pg.Pool({connectionString:url.toString(),max:2});
    api=new pg.Pool({connectionString:url.toString(),options:'-c role=rockdev_api',max:2});
    expect((await owner.query("SELECT to_regclass('rockdev.map_3d_admissions') AS ledger")).rows[0].ledger).not.toBeNull();
  });
  beforeEach(async()=>{await owner.query('TRUNCATE rockdev.google_3d_load_allowances');});
  afterAll(async()=>{await api?.end();await owner?.end();});
  it('preserves historical reads without admitting another legacy start',async()=>{
    await owner.query('INSERT INTO rockdev.google_3d_load_allowances(reserved_at,actor_id) VALUES(now(),$1)',[randomUUID()]);
    const service=new Google3DLoadService(api);
    expect(await service.status()).toEqual({allowed:true});
    await expect(service.reserve(randomUUID())).rejects.toThrow(/permission denied/);
    expect((await api.query('SELECT count(*)::int AS n FROM rockdev.google_3d_load_allowances')).rows[0].n).toBe(1);
  });
  it('cannot bypass the new admission service using independent legacy instances',async()=>{
    const results=await Promise.allSettled(Array.from({length:4},()=>new Google3DLoadService(api).reserve(randomUUID())));
    expect(results.every(result=>result.status==='rejected')).toBe(true);
    expect((await owner.query('SELECT count(*)::int AS n FROM rockdev.google_3d_load_allowances')).rows[0].n).toBe(0);
  });
  it('cannot refund or rewrite historical reservations',async()=>{
    await expect(api.query('DELETE FROM rockdev.google_3d_load_allowances')).rejects.toThrow(/permission denied/);
    await expect(api.query('UPDATE rockdev.google_3d_load_allowances SET reserved_at=now()')).rejects.toThrow(/permission denied/);
  });
});
