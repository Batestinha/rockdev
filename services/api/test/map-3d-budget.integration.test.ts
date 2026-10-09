import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {afterAll,beforeAll,beforeEach,describe,it,expect} from 'vitest';
import type {Map3DBaselineRequest,Map3DProvider} from '@topomare/rockdev-contracts';
import {Map3DBudgetService} from '../src/rockdev/map-3d-budget-service.js';
const exec=promisify(execFile);
const enabled=process.env.ROCKDEV_MAP3D_ISOLATED==='1';
describe.skipIf(!enabled)('v2 provider budgets in a real isolated PostgreSQL server',()=>{
  const container='rockdev-map3d-budget-'+randomUUID();
  let owner:pg.Pool,api:pg.Pool,service:Map3DBudgetService,created=false;
  const actor={topomareUserId:randomUUID(),credentialKind:'BROWSER_SESSION' as const};
  const sessionId=randomUUID();
  let period:{start:Date;end:Date;cutoff:Date;days:number};
  beforeAll(async()=>{
    // Exact ownership receipt; no shared volumes, builds, daemon-wide cleanup
    // or service database. A failed suite removes only this named container.
    console.info(JSON.stringify({resource:'container',name:container,owner:'map-3d-budget.integration.test',removal:'afterAll'}));
    await exec('docker',['create','--name',container,'--memory','512m','--memory-swap','512m','--cpus','1','--pids-limit','128',
      '--tmpfs','/var/lib/postgresql/data','-p','127.0.0.1::5432','-e','POSTGRES_USER=rockdev_owner',
      '-e','POSTGRES_PASSWORD=isolated-map3d-test-only','-e','POSTGRES_DB=rockdev_map3d_test',
      'postgis/postgis@sha256:894f570c0cf0664ed5576a8fd5d5bfb8fb1b19d592885b686c3a88c8bd90c41f']);created=true;
    await exec('docker',['start',container]);
    const {stdout}=await exec('docker',['port',container,'5432/tcp']);
    const port=Number(stdout.trim().match(/^127\.0\.0\.1:(\d+)$/)?.[1]);if(!port)throw Error('Isolated localhost binding required');
    const connectionString=`postgresql://rockdev_owner:isolated-map3d-test-only@127.0.0.1:${port}/rockdev_map3d_test`;
    owner=new pg.Pool({connectionString,max:2});
    let ready=false;for(let i=0;i<60;i++){try{await owner.query('SELECT 1');ready=true;break;}catch{await new Promise(r=>setTimeout(r,250));}}
    if(!ready)throw Error('Isolated PostgreSQL did not start');
    await owner.query('CREATE SCHEMA rockdev; CREATE ROLE rockdev_api NOLOGIN; GRANT USAGE ON SCHEMA rockdev TO rockdev_api');
    for(const file of ['111_google_3d_load_allowances.sql','273_map_3d_provider_budgets.sql']){
      await owner.query(await readFile(new URL('../../../db/migrations/'+file,import.meta.url),'utf8'));
    }
    api=new pg.Pool({connectionString,options:'-c role=rockdev_api',max:20});service=new Map3DBudgetService(api);
  },60000);
  afterAll(async()=>{await api?.end();await owner?.end();if(created){await exec('docker',['rm','--force',container]);console.info(JSON.stringify({removed:container}));}},20000);
  beforeEach(async()=>{
    await owner.query('TRUNCATE rockdev.map_3d_runtime_bindings,rockdev.map_3d_admissions,rockdev.map_3d_development_sessions,rockdev.map_3d_budget_state,rockdev.map_3d_baselines,rockdev.google_3d_load_allowances');
    period=(await owner.query(`WITH p AS (SELECT clock_timestamp() AT TIME ZONE 'America/Los_Angeles' AS now)
      SELECT date_trunc('month',now) AT TIME ZONE 'America/Los_Angeles' AS start,
        (date_trunc('month',now)+interval '1 month') AT TIME ZONE 'America/Los_Angeles' AS "end",
        clock_timestamp() AS cutoff,
        ((date_trunc('month',now)+interval '1 month')::date-now::date)::int AS days FROM p`)).rows[0];
  });
  const baseline=(provider:Map3DProvider='google-maps',extra:Partial<Map3DBaselineRequest>={}):Map3DBaselineRequest=>({
    requestId:randomUUID(),provider,scope:'isolated-fixture-only',periodStart:period.start.toISOString(),periodEnd:period.end.toISOString(),
    timeZone:'America/Los_Angeles',monthlyLimit:period.days*2,reportedUsage:0,reportCutoff:period.cutoff.toISOString(),
    unreportedExternalUsage:0,provenance:'Owned isolated PostgreSQL test fixture, no live provider',includesHistoricalRockdevUsage:true,...extra});
  const start=(provider:Map3DProvider='google-maps')=>({provider,requestId:randomUUID(),sessionId,selectionRevision:1});
  it('fails closed without verification and never spends on status reads',async()=>{
    expect(await service.status('google-maps')).toMatchObject({verified:false,allowed:false});
    await expect(service.reserve(actor,start())).rejects.toMatchObject({code:'budget_unverified'});
    await service.baseline(actor.topomareUserId,baseline());
    for(let i=0;i<3;i++)expect(await service.status('google-maps')).toMatchObject({availableToday:2,monthlyUsed:0});
    expect((await owner.query('SELECT count(*)::int AS n FROM rockdev.map_3d_admissions')).rows[0].n).toBe(0);
  });
  it('admits exactly the final two daily credits across independent instances and actors',async()=>{
    await service.baseline(actor.topomareUserId,baseline());
    const other=new Map3DBudgetService(api);
    const results=await Promise.allSettled(Array.from({length:20},(_,i)=>(i%2?service:other).reserve({...actor,topomareUserId:randomUUID()},start())));
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(2);
    expect(await service.status('google-maps')).toMatchObject({availableToday:0,monthlyUsed:2,reason:'DAILY_LIMIT'});
  },15000);
  it('uses independent provider balances, not accounts, and replays one reservation idempotently',async()=>{
    await service.baseline(actor.topomareUserId,baseline());await service.baseline(actor.topomareUserId,baseline('cesium-ion'));
    const request=start();await Promise.all(Array.from({length:10},()=>service.reserve(actor,request)));
    expect(await service.status('google-maps')).toMatchObject({monthlyUsed:1,availableToday:1});
    expect(await service.status('cesium-ion')).toMatchObject({monthlyUsed:0,availableToday:2});
    await expect(service.reserve(actor,{...request,selectionRevision:2})).rejects.toMatchObject({code:'admission_conflict'});
    const dispatched=await Promise.allSettled([service.dispatchOnce(actor.topomareUserId,request.requestId),service.dispatchOnce(actor.topomareUserId,request.requestId)]);
    expect(dispatched.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  });
  it('requires an explicit actor/session/credential-bound development grant; admin browsing is normal',async()=>{
    await service.baseline(actor.topomareUserId,baseline());
    await service.reserve(actor,start());await service.reserve(actor,start());
    await expect(service.reserve(actor,start())).rejects.toMatchObject({code:'budget_limit'});
    const grant=await service.createDevelopmentSession(actor.topomareUserId,{requestId:randomUUID(),subjectId:actor.topomareUserId,
      sessionId,expiresAt:new Date(Date.now()+3600000).toISOString(),credentialKind:actor.credentialKind,
      maximumStarts:2,purpose:'Explicit isolated browser development run'});
    expect(await service.developmentStatus(actor,{...grant,sessionId})).toMatchObject({active:true,remainingStarts:2});
    expect(await service.developmentStatus({...actor,credentialKind:'BEARER'},{...grant,sessionId})).toMatchObject({active:false,remainingStarts:0});
    await expect(service.reserve({...actor,topomareUserId:randomUUID()},{...start(),...grant})).rejects.toMatchObject({code:'development_session_invalid'});
    await expect(service.reserve(actor,{...start(),...grant,sessionId:randomUUID()})).rejects.toMatchObject({code:'development_session_invalid'});
    await service.reserve(actor,{...start(),...grant});await service.reserve(actor,{...start(),...grant});
    expect(await service.developmentStatus(actor,{...grant,sessionId})).toMatchObject({active:false,remainingStarts:0});
    await expect(service.reserve(actor,{...start(),...grant})).rejects.toMatchObject({code:'development_session_limit'});
    expect(await service.status('google-maps')).toMatchObject({monthlyUsed:4,developmentUsed:2,availableToday:0});
  });
  it('never lets development exceed monthly free balance, across both provider locks',async()=>{
    await service.baseline(actor.topomareUserId,baseline('google-maps',{monthlyLimit:1}));
    await service.baseline(actor.topomareUserId,baseline('cesium-ion',{monthlyLimit:1}));
    const grant=await service.createDevelopmentSession(actor.topomareUserId,{requestId:randomUUID(),subjectId:actor.topomareUserId,
      sessionId,expiresAt:new Date(Date.now()+3600000).toISOString(),credentialKind:actor.credentialKind,
      maximumStarts:1,purpose:'Cross-provider concurrency test grant'});
    const results=await Promise.allSettled([service.reserve(actor,{...start(),...grant}),service.reserve(actor,{...start('cesium-ion'),...grant})]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    await service.revokeDevelopmentSession(grant.developmentSessionId);
    await expect(service.reserve(actor,{...start(),...grant})).rejects.toMatchObject({code:'development_session_invalid'});
  });
  it('deduplicates baseline overlap and does not refund failed/uncertain starts on a lower report',async()=>{
    await service.baseline(actor.topomareUserId,baseline());await service.reserve(actor,start());
    const input=baseline('google-maps',{reportCutoff:new Date().toISOString(),reportedUsage:0});
    await service.baseline(actor.topomareUserId,input);await service.baseline(actor.topomareUserId,input);
    expect(await service.status('google-maps')).toMatchObject({monthlyUsed:1,availableToday:1});
    await expect(service.baseline(actor.topomareUserId,baseline('google-maps',{scope:'a different billing scope'}))).rejects.toMatchObject({code:'baseline_scope_or_cutoff_conflict'});
  });
  it('a development grant cannot spend the final monthly credit twice or use another credential kind',async()=>{
    await service.baseline(actor.topomareUserId,baseline('cesium-ion',{monthlyLimit:1}));
    const grant=await service.createDevelopmentSession(actor.topomareUserId,{requestId:randomUUID(),subjectId:actor.topomareUserId,
      sessionId,expiresAt:new Date(Date.now()+3600000).toISOString(),credentialKind:actor.credentialKind,
      maximumStarts:5,purpose:'Isolated final monthly credit concurrency check'});
    await expect(service.reserve({...actor,credentialKind:'BEARER'},{...start('cesium-ion'),...grant})).rejects.toMatchObject({code:'development_session_invalid'});
    const results=await Promise.allSettled(Array.from({length:8},()=>service.reserve(actor,{...start('cesium-ion'),...grant})));
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(await service.status('cesium-ion')).toMatchObject({monthlyRemaining:0,monthlyUsed:1,developmentUsed:1,reason:'MONTHLY_LIMIT'});
    expect(await service.developmentStatus(actor,{...grant,sessionId})).toMatchObject({active:true,remainingStarts:4});
  });
  it('fails closed at period expiry without carrying yesterday’s bank or auto-verifying a reset',async()=>{
    const input=baseline();await service.baseline(actor.topomareUserId,input);
    // Only the isolated owner simulates a past period. API has no such privilege.
    await owner.query("UPDATE rockdev.map_3d_baselines SET period_start=now()-interval '1 day',report_cutoff=now()-interval '2 seconds',period_end=now()-interval '1 second' WHERE request_id=$1",[input.requestId]);
    expect(await service.status('google-maps')).toMatchObject({verified:false,allowed:false,availableToday:0});
    await expect(service.reserve(actor,start())).rejects.toMatchObject({code:'budget_unverified'});
    expect((await owner.query('SELECT count(*)::int AS n FROM rockdev.map_3d_admissions')).rows[0].n).toBe(0);
  });
  it('never accepts a baseline that raises the established free monthly caps',async()=>{
    await expect(service.baseline(actor.topomareUserId,baseline('cesium-ion',{monthlyLimit:1001}))).rejects.toMatchObject({code:'free_allowance_exceeded'});
    await expect(service.baseline(actor.topomareUserId,baseline('google-maps',{monthlyLimit:5001}))).rejects.toMatchObject({code:'free_allowance_exceeded'});
    const input=baseline('cesium-ion');await service.baseline(actor.topomareUserId,input);
    await expect(owner.query('UPDATE rockdev.map_3d_baselines SET monthly_limit=1001 WHERE request_id=$1',[input.requestId])).rejects.toMatchObject({code:'23514'});
  });
  it('does not replenish an expired baseline with an overlapping replacement period',async()=>{
    const input=baseline('cesium-ion');await service.baseline(actor.topomareUserId,input);await service.reserve(actor,start('cesium-ion'));
    await owner.query("UPDATE rockdev.map_3d_baselines SET report_cutoff=clock_timestamp()-interval '2 seconds',period_end=clock_timestamp()-interval '1 second' WHERE request_id=$1",[input.requestId]);
    expect(await service.status('cesium-ion')).toMatchObject({verified:false,allowed:false});
    await expect(service.baseline(actor.topomareUserId,baseline('cesium-ion'))).rejects.toMatchObject({code:'baseline_period_overlap'});
    expect((await owner.query('SELECT monthly_used FROM rockdev.map_3d_budget_state WHERE provider=$1',['cesium-ion'])).rows[0].monthly_used).toBe(1);
  });
  it('counts old unattributed post-report starts conservatively against both providers',async()=>{
    await owner.query('INSERT INTO rockdev.google_3d_load_allowances(reserved_at,actor_id) VALUES(clock_timestamp(),$1)',[actor.topomareUserId]);
    await service.baseline(actor.topomareUserId,baseline());await service.baseline(actor.topomareUserId,baseline('cesium-ion'));
    expect((await service.status('google-maps')).monthlyUsed).toBe(1);expect((await service.status('cesium-ion')).monthlyUsed).toBe(1);
  });
  it('rejects UTC Google periods and future reports, preserving prior evidence',async()=>{
    await expect(service.baseline(actor.topomareUserId,baseline('google-maps',{timeZone:'UTC'}))).rejects.toMatchObject({code:'invalid_provider_calendar'});
    await expect(service.baseline(actor.topomareUserId,baseline('google-maps',{reportCutoff:new Date(Date.now()+60000).toISOString()}))).rejects.toMatchObject({code:'invalid_provider_period'});
  });
  it('does not permit legacy writers, ledger deletion, or reservation refunds under API privileges',async()=>{
    await expect(api.query('INSERT INTO rockdev.google_3d_load_allowances(reserved_at,actor_id) VALUES(now(),$1)',[actor.topomareUserId])).rejects.toThrow(/permission denied/);
    await expect(api.query('DELETE FROM rockdev.map_3d_admissions')).rejects.toThrow(/permission denied/);
    await expect(api.query('UPDATE rockdev.map_3d_admissions SET reserved_at=now()')).rejects.toThrow(/permission denied/);
    await expect(api.query('DELETE FROM rockdev.map_3d_baselines')).rejects.toThrow(/permission denied/);
  });
});
