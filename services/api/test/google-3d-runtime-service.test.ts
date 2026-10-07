import {describe,expect,it,vi} from 'vitest';
import {Google3DRuntimeService,GoogleRuntimeError} from '../src/rockdev/google-3d-runtime-service.js';
import type {Google3DLoadAllowance} from '@topomare/rockdev-contracts';

const actor='00000000-0000-4000-8000-000000000010';
const session='00000000-0000-4000-8000-000000000020';
const preferred='00000000-0000-4000-8000-000000000030';
const fallback='00000000-0000-4000-8000-000000000040';
const request=(id:string,previousAttemptId?:string)=>({requestId:id,sessionId:session,selectionRevision:7,
  ...(previousAttemptId?{previousAttemptId}:{})});
function fixture(){
  const attempts:any[]=[];
  const query=vi.fn(async(sql:string,parameters:unknown[]=[]):Promise<any>=>{
    if(sql.includes('SELECT * FROM rockdev.google_3d_attempts WHERE attempt_id'))
      return {rows:attempts.filter(value=>value.attempt_id===parameters[0])};
    if(sql.includes('WHERE actor_id=$1 AND session_id=$2'))
      return {rows:attempts.filter(value=>value.actor_id===parameters[0]&&value.session_id===parameters[1])};
    if(sql.includes('INSERT INTO rockdev.google_3d_attempts')){
      const row={attempt_id:parameters[0],actor_id:parameters[1],session_id:parameters[2],request_fingerprint:parameters[3],
        selection_revision:String(parameters[4]),account_id:parameters[5],credential_version:String(parameters[6]),
        validation_only:parameters[7],result:null,expires_at:new Date(Date.now()+300_000)};
      attempts.push(row);return {rows:[row]};
    }
    if(sql.includes('UPDATE rockdev.google_3d_attempts')){
      const row=attempts.find(value=>value.attempt_id===parameters[0]&&value.actor_id===parameters[1]);
      if(!row||row.result!==null&&row.result!==parameters[2])return {rows:[]};
      row.result=parameters[2];return {rows:[row]};
    }
    return {rows:[]};
  });
  const client={query,release:vi.fn()};
  const pool={connect:vi.fn(async()=>client),query};
  const accounts=[
    {accountId:fallback,provider:'google-maps' as const,label:'Fallback',enabled:true,revision:1,credentialVersion:2,
      maskedIdentifier:'fallback · …1234',updatedAt:new Date().toISOString(),lastValidation:null},
    {accountId:preferred,provider:'google-maps' as const,label:'Preferred',enabled:true,revision:1,credentialVersion:3,
      maskedIdentifier:'preferred · …5678',updatedAt:new Date().toISOString(),lastValidation:null},
  ];
  const providers={
    list:vi.fn(async()=>({provider:'google-maps' as const,revision:9,selectionRevision:7,preferredAccountId:preferred,accounts})),
    lease:vi.fn(async(input:any)=>({schemaVersion:2 as const,requestId:crypto.randomUUID(),leaseId:crypto.randomUUID(),
      accountId:input.accountId,credentialVersion:accounts.find(value=>value.accountId===input.accountId)!.credentialVersion,
      selectionRevision:7,label:accounts.find(value=>value.accountId===input.accountId)!.label,
      credential:{provider:'google-maps' as const,projectId:'runtime-test',apiKey:'runtime-test-key-'+input.accountId},
      expiresAt:new Date(Date.now()+120_000).toISOString()})),
    observe:vi.fn(async()=>undefined),
  };
  const loads={reserve:vi.fn(async():Promise<Google3DLoadAllowance>=>({allowed:true})),
    status:vi.fn(async():Promise<Google3DLoadAllowance>=>({allowed:true}))};
  return {attempts,providers,loads,service:new Google3DRuntimeService(pool as never,providers,loads)};
}

describe('Google 3D runtime account selection',()=>{
  it('offers read-only usage status without changing the legacy strict response or leasing a key',async()=>{
    const f=fixture();
    const allowance={allowed:false as const,period:'DAY' as const,resetsAt:'2030-01-01T00:00:00.000Z'};
    f.loads.status.mockResolvedValue(allowance);
    expect(await f.service.configuration()).toEqual({selectionRevision:7,available:true});
    expect(f.loads.status).not.toHaveBeenCalled();
    expect(await f.service.configuration(true)).toEqual({selectionRevision:7,available:true,allowance});
    expect(f.loads.reserve).not.toHaveBeenCalled();expect(f.providers.lease).not.toHaveBeenCalled();
  });

  it.each(['DAY','MONTH'] as const)('refuses a %s-exhausted start before delivering credentials or creating an attempt',async period=>{
    const f=fixture(),allowance={allowed:false as const,period,resetsAt:'2030-01-01T00:00:00.000Z'};
    f.loads.reserve.mockResolvedValue(allowance);
    for(let i=0;i<3;i++)await expect(f.service.start(actor,request(crypto.randomUUID())))
      .rejects.toMatchObject({code:'limit_reached',allowance});
    expect(f.providers.lease).not.toHaveBeenCalled();expect(f.attempts).toEqual([]);
  });

  it('leases the preferred account and charges one admission for an idempotent start',async()=>{
    const f=fixture(),id='00000000-0000-4000-8000-000000000050';
    await expect(f.service.start(actor,request(id))).resolves.toMatchObject({attemptId:id,accountId:preferred});
    await expect(f.service.start(actor,request(id))).resolves.toMatchObject({attemptId:id,accountId:preferred});
    expect(f.loads.reserve).toHaveBeenCalledTimes(1);
    expect(f.providers.lease).toHaveBeenCalledTimes(2);
  });

  it('falls back once to the next account after quota failure and then stops',async()=>{
    const f=fixture(),first='00000000-0000-4000-8000-000000000051',second='00000000-0000-4000-8000-000000000052';
    await f.service.start(actor,request(first));
    await f.service.observe(actor,{attemptId:first,result:'QUOTA_EXCEEDED'});
    await expect(f.service.start(actor,request(second,first))).resolves.toMatchObject({accountId:fallback});
    await f.service.observe(actor,{attemptId:second,result:'INVALID'});
    await expect(f.service.start(actor,request('00000000-0000-4000-8000-000000000053',second)))
      .rejects.toMatchObject<GoogleRuntimeError>({code:'no_available_account'});
    expect(f.loads.reserve).toHaveBeenCalledTimes(2);
  });

  it('does not permit a late conflicting observation to create fallback authority',async()=>{
    const f=fixture(),id='00000000-0000-4000-8000-000000000054';
    await f.service.start(actor,request(id));
    await f.service.observe(actor,{attemptId:id,result:'VALID'});
    await expect(f.service.observe(actor,{attemptId:id,result:'INVALID'}))
      .rejects.toMatchObject<GoogleRuntimeError>({code:'attempt_conflict'});
    expect(f.providers.observe).toHaveBeenCalledTimes(1);
  });
});
