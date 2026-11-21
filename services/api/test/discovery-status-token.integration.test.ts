import {readFile} from 'node:fs/promises';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {STATUS_EXTRA_TABLES,STATUS_STATE_TABLES,STATUS_TABLE_FAMILIES,STATUS_TOKEN_SQL} from '../src/rockdev/discovery-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
/** The text of one method (two-space indent) or top-level function, from its declaration to its closing brace. */
async function body(path:string,start:string,end:string){const text=await readFile(new URL(path,import.meta.url),'utf8'),from=text.indexOf(start);
  if(from<0)throw Error(`${start} not found in ${path}`);const to=text.indexOf(end,from);return text.slice(from,to<0?undefined:to);}
// Every rockdev relation or function a status read names, then everything those reach: SQL function bodies and view rules.
const CLOSURE=`WITH RECURSIVE walk(oid,kind,name) AS (
  SELECT c.oid,c.relkind::text,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace AND n.nspname='rockdev' WHERE c.relname=ANY($1::text[])
  UNION SELECT p.oid,'f',p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace AND n.nspname='rockdev' WHERE p.proname=ANY($1::text[])
  UNION SELECT x.oid,x.kind,x.name FROM walk w CROSS JOIN LATERAL (
    SELECT c.oid,c.relkind::text kind,c.relname name FROM pg_proc p, regexp_matches(p.prosrc,'rockdev\\.([a-z0-9_]+)','g') m(g)
      JOIN pg_class c ON c.relname=m.g[1] JOIN pg_namespace n ON n.oid=c.relnamespace AND n.nspname='rockdev' WHERE w.kind='f' AND p.oid=w.oid
    UNION SELECT q.oid,'f',q.proname FROM pg_proc p, regexp_matches(p.prosrc,'rockdev\\.([a-z0-9_]+)','g') m(g)
      JOIN pg_proc q ON q.proname=m.g[1] JOIN pg_namespace n ON n.oid=q.pronamespace AND n.nspname='rockdev' WHERE w.kind='f' AND p.oid=w.oid
    UNION SELECT c.oid,c.relkind::text,c.relname FROM pg_rewrite r JOIN pg_depend d ON d.classid='pg_rewrite'::regclass AND d.objid=r.oid
      JOIN pg_class c ON c.oid=d.refobjid WHERE w.kind IN ('v','m') AND r.ev_class=w.oid AND c.oid<>w.oid
    UNION SELECT q.oid,'f',q.proname FROM pg_rewrite r JOIN pg_depend d ON d.classid='pg_rewrite'::regclass AND d.objid=r.oid AND d.refclassid='pg_proc'::regclass
      JOIN pg_proc q ON q.oid=d.refobjid JOIN pg_namespace n ON n.oid=q.pronamespace AND n.nspname='rockdev' WHERE w.kind IN ('v','m') AND r.ev_class=w.oid
  ) x)
SELECT DISTINCT name FROM walk WHERE kind IN ('r','p','m') ORDER BY name`;

// 11-21: past its minute the status re-reads only when the write counters of these tables change, so a table it depends on
// and the token misses would leave a status stale for up to 30 minutes.
describe.skipIf(!file)('detector status change token',()=>{
  it('covers every table the status read reaches through its functions and views',async()=>discoveryDatabaseFixture(file!,async c=>{
    const sources=[await body('../src/rockdev/discovery-service.ts','  private async readStatus','\n  }\n'),
      await body('../src/rockdev/discovery-learning-service.ts','  async status()','\n  }\n'),
      await body('../src/rockdev/discovery-learning-service.ts','  private async eligibleScenes','\n  }\n'),
      await body('../src/rockdev/discovery-point-learning.ts','export async function pointLearningStatus','\n}\n')];
    const seeds=[...new Set(sources.flatMap(text=>[...text.matchAll(/rockdev\.([a-z0-9_]+)/gu)].map(m=>m[1]!)))];
    expect(seeds).toContain('discovery_candidate_base_read');
    const reached=(await c.query<{name:string}>(CLOSURE,[seeds])).rows.map(r=>r.name);
    // The walk itself works: it reaches the candidates through the base read and the boulders through the reviewed objects.
    expect(reached).toEqual(expect.arrayContaining(['discovery_candidates','discovery_jobs','boulders']));
    const families=new RegExp(STATUS_TABLE_FAMILIES,'u');
    const covered=[...STATUS_EXTRA_TABLES,...STATUS_STATE_TABLES] as readonly string[];
    expect(reached.filter(name=>!families.test(name)&&!covered.includes(name))).toEqual([]);
    // The replica's heartbeat row is covered by the values the read depends on, not by its write counter.
    expect(STATUS_TOKEN_SQL).toContain('rockdev.climbing_cache_state');expect(STATUS_TOKEN_SQL).toContain('rockdev.core_learning_ready()');
    // The token itself runs as the api role does.
    await c.query('SET LOCAL ROLE rockdev_api');
    expect((await c.query<{token:string}>(STATUS_TOKEN_SQL,[STATUS_TABLE_FAMILIES,STATUS_EXTRA_TABLES])).rows[0]!.token).toMatch(/^\d+:[^:]*:[^:]*:[^:]*$/u);
  }));
});
