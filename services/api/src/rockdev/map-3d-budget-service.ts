import {createHash,randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {canonicalJson,MAP_3D_MONTHLY_DEFAULTS,Map3DBaselineRequestSchema,Map3DDevelopmentRequestSchema,
  Map3DStartRequestSchema,Map3DDevelopmentBindingSchema,type Map3DDevelopmentStatus,type Map3DBudgetStatus,type Map3DProvider} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {RockdevActor} from '../platform-rockdev-authorization-provider.js';
import {consumeBudget,providerDay,releaseDailyBudget,type DailyBank} from './map-3d-budget-policy.js';

type State={provider:Map3DProvider;baseline_id:string;monthly_used:number;bank:number;last_release_day:string|null;
  today_release:number;carried_balance:number;scope:string;period_start:Date;period_end:Date;time_zone:string;
  monthly_limit:number;report_cutoff:Date;next_release:Date;development_used:number};
const digest=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
const bankState=(s:State):DailyBank=>({bank:s.bank,lastReleaseDay:s.last_release_day,
  todayRelease:s.today_release,carriedBalance:s.carried_balance});
export class Map3DBudgetError extends Error {
  constructor(readonly code:string,readonly status=409,readonly budget?:Map3DBudgetStatus){super(code);}
}

/** Global provider budgets, NOT per-account or per-user quotas. No provider
 * credential, browser key, endpoint URL or billing response is persisted here. */
export class Map3DBudgetService {
  constructor(private readonly pool:DatabasePool){}
  private async locked<T>(provider:Map3DProvider,work:(client:PoolClient,now:Date)=>Promise<T>):Promise<T>{
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout='5s'");
      await client.query("SET LOCAL statement_timeout='8s'");
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['rockdev.map-3d.v2:'+provider]);
      const {rows:[clock]}=await client.query<{now:Date}>('SELECT clock_timestamp() AS now');
      const value=await work(client,clock!.now);await client.query('COMMIT');return value;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
  /** Provider allowances reset monthly, so an ended period starts the next one on the same calendar
   * (limit, scope, time zone) without waiting for an administrator. Usage of the new month is what this
   * deployment recorded locally; a later verified baseline for the same month can still raise it. */
  private async rollOver(client:PoolClient,provider:Map3DProvider,now:Date){
    for(let months=0;months<24;months++){
      const {rows:[ended]}=await client.query<{request_id:string;actor_id:string;scope:string;time_zone:string;monthly_limit:number;
        period_end:Date;next_end:Date}>(`SELECT b.request_id,b.actor_id,b.scope,b.time_zone,b.monthly_limit,b.period_end,
        ((date_trunc('month',b.period_end AT TIME ZONE b.time_zone)+interval '1 month') AT TIME ZONE b.time_zone) AS next_end
        FROM rockdev.map_3d_budget_state s JOIN rockdev.map_3d_baselines b ON b.request_id=s.baseline_id
        WHERE s.provider=$1 AND b.period_end<=$2`,[provider,now]);
      if(!ended)return;
      const requestId=randomUUID(),start=ended.period_end,end=ended.next_end;
      const {rows:[counts]}=await client.query<{local:number;legacy:number}>(`SELECT
        (SELECT count(*)::int FROM rockdev.map_3d_admissions WHERE provider=$1 AND reserved_at>=$2 AND reserved_at<$3) AS local,
        (SELECT count(*)::int FROM rockdev.google_3d_load_allowances WHERE reserved_at>=$2 AND reserved_at<$3) AS legacy`,
      [provider,start,end]);
      await client.query(`INSERT INTO rockdev.map_3d_baselines(request_id,provider,actor_id,fingerprint,scope,
        period_start,period_end,time_zone,monthly_limit,reported_usage,report_cutoff,unreported_external_usage,provenance)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$6,0,$10)`,[requestId,provider,ended.actor_id,
        digest({rollover:ended.request_id,start:start.toISOString()}),ended.scope,start,end,ended.time_zone,ended.monthly_limit,
        'automatic-monthly-rollover:'+ended.request_id]);
      await client.query(`UPDATE rockdev.map_3d_budget_state SET baseline_id=$2,monthly_used=$3,bank=0,last_release_day=NULL,
        today_release=0,carried_balance=0 WHERE provider=$1`,[provider,requestId,counts!.local+counts!.legacy]);
    }
  }
  private async read(client:PoolClient,provider:Map3DProvider,now:Date):Promise<State|undefined>{
    await this.rollOver(client,provider,now);
    const {rows:[state]}=await client.query<State>(`SELECT s.*,b.scope,b.period_start,b.period_end,b.time_zone,
      b.monthly_limit,b.report_cutoff,
      ((($2::timestamptz AT TIME ZONE b.time_zone)::date+1)::timestamp AT TIME ZONE b.time_zone) AS next_release,
      (SELECT count(*)::int FROM rockdev.map_3d_admissions a WHERE a.provider=s.provider
        AND a.reserved_at>=b.period_start AND a.reserved_at<b.period_end
        AND a.development_session_id IS NOT NULL) AS development_used
      FROM rockdev.map_3d_budget_state s JOIN rockdev.map_3d_baselines b ON b.request_id=s.baseline_id
      WHERE s.provider=$1`,[provider,now]);
    if(!state||now<state.period_start||now>=state.period_end)return undefined;
    const next=releaseDailyBudget(bankState(state),Math.max(0,state.monthly_limit-state.monthly_used),
      providerDay(now,state.time_zone),providerDay(state.period_end,state.time_zone));
    await this.writeBank(client,provider,next,state.monthly_used);
    return {...state,bank:next.bank,last_release_day:next.lastReleaseDay,
      today_release:next.todayRelease,carried_balance:next.carriedBalance};
  }
  private async writeBank(client:PoolClient,provider:Map3DProvider,bank:DailyBank,used:number){
    await client.query(`UPDATE rockdev.map_3d_budget_state SET monthly_used=$2,bank=$3,last_release_day=$4,
      today_release=$5,carried_balance=$6 WHERE provider=$1`,
    [provider,used,bank.bank,bank.lastReleaseDay,bank.todayRelease,bank.carriedBalance]);
  }
  private statusOf(provider:Map3DProvider,state?:State):Map3DBudgetStatus {
    if(!state)return {provider,verified:false,allowed:false,reason:'UNVERIFIED',monthlyLimit:MAP_3D_MONTHLY_DEFAULTS[provider],
      monthlyUsed:0,monthlyRemaining:0,todayRelease:0,carriedBalance:0,availableToday:0,developmentUsed:0};
    const remaining=Math.max(0,state.monthly_limit-state.monthly_used);
    return {provider,verified:true,allowed:remaining>0&&state.bank>0,
      ...(!remaining?{reason:'MONTHLY_LIMIT' as const}:!state.bank?{reason:'DAILY_LIMIT' as const}:{}),
      monthlyLimit:state.monthly_limit,monthlyUsed:state.monthly_used,monthlyRemaining:remaining,
      todayRelease:state.today_release,carriedBalance:state.carried_balance,availableToday:state.bank,
      developmentUsed:state.development_used,periodStart:state.period_start.toISOString(),periodEnd:state.period_end.toISOString(),
      nextReleaseAt:state.next_release.toISOString(),timeZone:state.time_zone,scope:state.scope,reportCutoff:state.report_cutoff.toISOString()};
  }
  status(provider:Map3DProvider){return this.locked(provider,async(client,now)=>this.statusOf(provider,await this.read(client,provider,now)));}

  async baseline(actorId:string,raw:unknown){
    const input=Map3DBaselineRequestSchema.parse(raw),fingerprint=digest({actorId,input});
    if(input.monthlyLimit>MAP_3D_MONTHLY_DEFAULTS[input.provider])throw new Map3DBudgetError('free_allowance_exceeded',400);
    return this.locked(input.provider,async(client,now)=>{
      const {rows:[existing]}=await client.query<{fingerprint:string}>('SELECT fingerprint FROM rockdev.map_3d_baselines WHERE request_id=$1',[input.requestId]);
      if(existing){if(existing.fingerprint!==fingerprint)throw new Map3DBudgetError('baseline_conflict');
        return this.statusOf(input.provider,await this.read(client,input.provider,now));}
      const start=new Date(input.periodStart),end=new Date(input.periodEnd),cutoff=new Date(input.reportCutoff);
      if(start>now||end<=now||cutoff>now||cutoff<start||end.getTime()-start.getTime()>35*86400000)
        throw new Map3DBudgetError('invalid_provider_period',400);
      // Allocation boundaries must agree with the verified provider calendar.
      const {rows:[calendar]}=await client.query<{midnights:boolean;google_month:boolean}>(`SELECT
        ($1::timestamptz AT TIME ZONE $3)::time='00:00:00'::time AND
        ($2::timestamptz AT TIME ZONE $3)::time='00:00:00'::time AS midnights,
        date_trunc('month',$1::timestamptz AT TIME ZONE $3)=$1::timestamptz AT TIME ZONE $3 AND
        ($1::timestamptz AT TIME ZONE $3)+interval '1 month'=$2::timestamptz AT TIME ZONE $3 AS google_month`,
      [start,end,input.timeZone]);
      if(!calendar?.midnights||(input.provider==='google-maps'&&(input.timeZone!=='America/Los_Angeles'||!calendar.google_month)))
        throw new Map3DBudgetError('invalid_provider_calendar',400);
      const previous=await this.read(client,input.provider,now);
      if(!previous){
        // Expiry blocks ordinary reads; it must not erase the prior calendar
        // for reconciliation. An overlapping "new month" could otherwise
        // discard already-spent local starts after a mistaken reset date.
        const {rows:[prior]}=await client.query<{period_end:Date}>(`SELECT b.period_end
          FROM rockdev.map_3d_budget_state s JOIN rockdev.map_3d_baselines b ON b.request_id=s.baseline_id
          WHERE s.provider=$1`,[input.provider]);
        if(prior&&start<prior.period_end)throw new Map3DBudgetError('baseline_period_overlap');
      }
      if(previous&&(previous.scope!==input.scope||+previous.period_start!==+start||+previous.period_end!==+end||
        previous.time_zone!==input.timeZone||previous.report_cutoff>cutoff))throw new Map3DBudgetError('baseline_scope_or_cutoff_conflict');
      const {rows:[counts]}=await client.query<{local:number;legacy:number}>(`SELECT
        (SELECT count(*)::int FROM rockdev.map_3d_admissions WHERE provider=$1 AND reserved_at>$2 AND reserved_at<$3) AS local,
        (SELECT count(*)::int FROM rockdev.google_3d_load_allowances WHERE reserved_at>$2 AND reserved_at<$3) AS legacy`,
      [input.provider,cutoff,end]);
      // A delayed or lower dashboard reading NEVER refunds an uncertain start.
      // Old un-attributed reservations after the report cutoff count against
      // both providers until a subsequent report reconciles that interval.
      const used=Math.max(previous?.monthly_used??0,input.reportedUsage+input.unreportedExternalUsage+counts!.local+counts!.legacy);
      await client.query(`INSERT INTO rockdev.map_3d_baselines(request_id,provider,actor_id,fingerprint,scope,
        period_start,period_end,time_zone,monthly_limit,reported_usage,report_cutoff,unreported_external_usage,provenance)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,[input.requestId,input.provider,actorId,fingerprint,input.scope,
        start,end,input.timeZone,input.monthlyLimit,input.reportedUsage,cutoff,input.unreportedExternalUsage,input.provenance]);
      const bank=previous?bankState(previous):{bank:0,lastReleaseDay:null,todayRelease:0,carriedBalance:0};
      await client.query(`INSERT INTO rockdev.map_3d_budget_state(provider,baseline_id,monthly_used,bank,last_release_day,today_release,carried_balance)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(provider) DO UPDATE SET baseline_id=$2,monthly_used=$3,
        bank=$4,last_release_day=$5,today_release=$6,carried_balance=$7`,
      [input.provider,input.requestId,used,bank.bank,bank.lastReleaseDay,bank.todayRelease,bank.carriedBalance]);
      return this.statusOf(input.provider,await this.read(client,input.provider,now));
    });
  }

  async createDevelopmentSession(actorId:string,raw:unknown){
    const input=Map3DDevelopmentRequestSchema.parse(raw),fingerprint=digest({actorId,input});
    const {rows:[row]}=await this.pool.query<{request_id:string;fingerprint:string}>(`
      INSERT INTO rockdev.map_3d_development_sessions(request_id,actor_id,subject_id,session_id,fingerprint,
        credential_kind,purpose,maximum_starts,expires_at)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 WHERE $9::timestamptz>clock_timestamp()
        AND $9::timestamptz<=clock_timestamp()+interval '24 hours'
      ON CONFLICT(request_id) DO NOTHING RETURNING request_id,fingerprint`,[input.requestId,actorId,input.subjectId,
      input.sessionId,fingerprint,input.credentialKind,input.purpose,input.maximumStarts,input.expiresAt]);
    const saved=row??(await this.pool.query<{request_id:string;fingerprint:string}>(
      'SELECT request_id,fingerprint FROM rockdev.map_3d_development_sessions WHERE request_id=$1',[input.requestId])).rows[0];
    if(!saved||saved.fingerprint!==fingerprint)throw new Map3DBudgetError('development_session_conflict');
    return {developmentSessionId:saved.request_id};
  }
  async revokeDevelopmentSession(id:string){
    await this.pool.query('UPDATE rockdev.map_3d_development_sessions SET revoked_at=clock_timestamp() WHERE request_id=$1 AND revoked_at IS NULL',[id]);
  }
  /** This only advertises eligibility; reserve revalidates under the grant
   * row lock before every start. It never turns a client flag into authority. */
  async developmentStatus(actor:Pick<RockdevActor,'topomareUserId'|'credentialKind'>,raw:unknown):Promise<Map3DDevelopmentStatus>{
    const input=Map3DDevelopmentBindingSchema.parse(raw);
    const {rows:[session]}=await this.pool.query<{expires_at:Date;remaining:number}>(`SELECT expires_at,
      greatest(0,maximum_starts-(SELECT count(*)::int FROM rockdev.map_3d_admissions WHERE development_session_id=s.request_id)) AS remaining
      FROM rockdev.map_3d_development_sessions s WHERE request_id=$1 AND subject_id=$2 AND session_id=$3
        AND credential_kind=$4 AND revoked_at IS NULL AND expires_at>clock_timestamp()`,
    [input.developmentSessionId,actor.topomareUserId,input.sessionId,actor.credentialKind]);
    return session?{active:session.remaining>0,remainingStarts:session.remaining,expiresAt:session.expires_at.toISOString()}:
      {active:false,remainingStarts:0};
  }
  async reserve(actor:Pick<RockdevActor,'topomareUserId'|'credentialKind'>,raw:unknown,binding=''){
    const input=Map3DStartRequestSchema.parse(raw),fingerprint=digest({actorId:actor.topomareUserId,kind:actor.credentialKind,input,binding});
    return this.locked(input.provider,async(client,now)=>{
      const {rows:[existing]}=await client.query<{fingerprint:string}>('SELECT fingerprint FROM rockdev.map_3d_admissions WHERE request_id=$1',[input.requestId]);
      if(existing){if(existing.fingerprint!==fingerprint)throw new Map3DBudgetError('admission_conflict');return {requestId:input.requestId,replayed:true};}
      const state=await this.read(client,input.provider,now),status=this.statusOf(input.provider,state);
      if(!state)throw new Map3DBudgetError('budget_unverified',428,status);
      let development=false;
      if(input.developmentSessionId){
        const {rows:[session]}=await client.query<{subject_id:string;session_id:string;credential_kind:string;expires_at:Date;revoked_at:Date|null;maximum_starts:number}>(
          'SELECT * FROM rockdev.map_3d_development_sessions WHERE request_id=$1 FOR UPDATE',[input.developmentSessionId]);
        if(!session||session.subject_id!==actor.topomareUserId||session.session_id!==input.sessionId||
          session.credential_kind!==actor.credentialKind||session.expires_at<=now||session.revoked_at)
          throw new Map3DBudgetError('development_session_invalid',403);
        const {rows:[count]}=await client.query<{n:number}>('SELECT count(*)::int AS n FROM rockdev.map_3d_admissions WHERE development_session_id=$1',[input.developmentSessionId]);
        if(count!.n>=session.maximum_starts)throw new Map3DBudgetError('development_session_limit',429);
        development=true;
      }
      if(status.monthlyRemaining<1||(!development&&!status.allowed))throw new Map3DBudgetError('budget_limit',429,status);
      const bank=consumeBudget(bankState(state),status.monthlyRemaining,development);
      await client.query(`INSERT INTO rockdev.map_3d_admissions(request_id,provider,actor_id,session_id,fingerprint,baseline_id,development_session_id,reserved_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[input.requestId,input.provider,actor.topomareUserId,input.sessionId,fingerprint,
        state.baseline_id,input.developmentSessionId??null,now]);
      await this.writeBank(client,input.provider,bank,state.monthly_used+1);
      return {requestId:input.requestId,replayed:false};
    });
  }
  /** A response lost after dispatch remains spent. Replaying an idempotency key
   * must never re-fetch a paid root or construct another native Google map. */
  async dispatchOnce(actorId:string,id:string){
    const {rowCount}=await this.pool.query(`UPDATE rockdev.map_3d_admissions SET dispatched_at=clock_timestamp()
      WHERE request_id=$1 AND actor_id=$2 AND dispatched_at IS NULL
        AND reserved_at>clock_timestamp()-interval '2 minutes'`,[id,actorId]);
    if(rowCount!==1)throw new Map3DBudgetError('admission_already_dispatched');
  }
}
