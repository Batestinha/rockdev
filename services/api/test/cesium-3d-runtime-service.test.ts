import {describe,expect,it,vi} from 'vitest';
import {Cesium3DRuntimeService,CesiumRuntimeError} from '../src/rockdev/cesium-3d-runtime-service.js';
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
    if(sql.includes('SELECT * FROM rockdev.cesium_3d_attempts WHERE attempt_id'))
      return {rows:attempts.filter(value=>value.attempt_id===parameters[0])};
    if(sql.includes('WHERE actor_id=$1 AND session_id=$2'))
      return {rows:attempts.filter(value=>value.actor_id===parameters[0]&&value.session_id===parameters[1])};
    if(sql.includes('INSERT INTO rockdev.cesium_3d_attempts')){
      const row={attempt_id:parameters[0],actor_id:parameters[1],session_id:parameters[2],request_fingerprint:parameters[3],
        selection_revision:String(parameters[4]),account_id:parameters[5],credential_version:String(parameters[6]),
        validation_only:parameters[7],result:null,expires_at:new Date(Date.now()+300_000)};
      attempts.push(row);return {rows:[row]};
    }
    if(sql.includes('SET result=$2')){const row=attempts.find(value=>value.attempt_id===parameters[0]);row.result=parameters[1];return {rows:[row]};}
    if(sql.includes('UPDATE rockdev.cesium_3d_attempts')){
      const row=attempts.find(value=>value.attempt_id===parameters[0]&&value.actor_id===parameters[1]);
      if(!row||row.result!==null&&row.result!==parameters[2])return {rows:[]};
      row.result=parameters[2];return {rows:[row]};
    }
    return {rows:[]};
  });
  const client={query,release:vi.fn()};
  const pool={connect:vi.fn(async()=>client),query};
  const accounts=[
    {accountId:fallback,provider:'cesium-ion' as const,label:'Fallback',enabled:true,revision:1,credentialVersion:2,
      maskedIdentifier:'fallback · …1234',updatedAt:new Date().toISOString(),lastValidation:null},
    {accountId:preferred,provider:'cesium-ion' as const,label:'Preferred',enabled:true,revision:1,credentialVersion:3,
      maskedIdentifier:'preferred · …5678',updatedAt:new Date().toISOString(),lastValidation:null},
  ];
  const providers={
    list:vi.fn(async()=>({provider:'cesium-ion' as const,revision:9,selectionRevision:7,preferredAccountId:preferred,accounts})),
    lease:vi.fn(async(input:any)=>({schemaVersion:2 as const,requestId:crypto.randomUUID(),leaseId:crypto.randomUUID(),
      accountId:input.accountId,credentialVersion:accounts.find(value=>value.accountId===input.accountId)!.credentialVersion,
      selectionRevision:7,label:accounts.find(value=>value.accountId===input.accountId)!.label,
      credential:{provider:'cesium-ion' as const,accessToken:'runtime-test-key-'+input.accountId},
      expiresAt:new Date(Date.now()+120_000).toISOString()})),
    observe:vi.fn(async()=>undefined),
  };
  const loads={reserve:vi.fn(async():Promise<Google3DLoadAllowance>=>({allowed:true})),
    status:vi.fn(async():Promise<Google3DLoadAllowance>=>({allowed:true}))};
  const fetcher=vi.fn(async()=>Response.json({type:'3DTILES',externalType:'3DTILES',
    options:{url:'https://tile.googleapis.com/v1/3dtiles/root.json?key=synthetic'},attributions:[]}));
  return {attempts,providers,loads,fetcher,service:new Cesium3DRuntimeService(pool as never,providers,loads,fetcher as typeof fetch)};
}

describe('Cesium 3D admission and account selection',()=>{
  it('checks configuration without consuming a start or leasing any secret',async()=>{
    const f=fixture();expect(await f.service.configuration()).toEqual({selectionRevision:7,available:true,allowance:{allowed:true}});
    expect(f.loads.reserve).not.toHaveBeenCalled();expect(f.providers.lease).not.toHaveBeenCalled();
  });
  it.each(['DAY','MONTH'] as const)('preserves the shared %s limit',async period=>{
    const f=fixture(),allowance={allowed:false as const,period,resetsAt:'2030-01-01T00:00:00.000Z'};
    f.loads.reserve.mockResolvedValue(allowance);
    await expect(f.service.start(actor,request(crypto.randomUUID()))).rejects.toMatchObject({code:'limit_reached',allowance});
    expect(f.providers.lease).not.toHaveBeenCalled();expect(f.fetcher).not.toHaveBeenCalled();
  });
  it('binds replays to the same actor, payload, account, version and admission',async()=>{
    const f=fixture(),input=request(crypto.randomUUID());
    const first=await f.service.start(actor,input),second=await f.service.start(actor,input);
    expect(first).toEqual(second);expect(first.accountId).toBe(preferred);
    expect(JSON.stringify(first)).not.toContain('runtime-test-key');
    expect(f.loads.reserve).toHaveBeenCalledTimes(1);
    await expect(f.service.start(fallback,input)).rejects.toMatchObject({code:'attempt_conflict'});
    await expect(f.service.start(actor,{...input,selectionRevision:8})).rejects.toMatchObject({code:'attempt_conflict'});
    f.attempts[0].expires_at=new Date(0);
    await expect(f.service.start(actor,input)).rejects.toMatchObject({code:'attempt_expired'});
  });
  it('tries the next enabled account only after broker-verified invalid authorization',async()=>{
    const f=fixture(),id=crypto.randomUUID();
    f.fetcher.mockResolvedValueOnce(new Response('',{status:403}));
    expect(await f.service.start(actor,request(id))).toMatchObject({failure:'INVALID',accountId:preferred});
    const next=await f.service.start(actor,request(crypto.randomUUID(),id));
    expect(next).toMatchObject({accountId:fallback,endpoint:{url:expect.any(String)}});
    expect(f.loads.reserve).toHaveBeenCalledTimes(2);
    expect(f.providers.observe).toHaveBeenCalledWith('cesium-ion',preferred,expect.objectContaining({result:'INVALID',source:'WORKER'}));
  });
  it('records a broker failure on an unobserved replay without overwriting a successful observation',async()=>{
    const f=fixture(),input=request(crypto.randomUUID());await f.service.start(actor,input);
    f.fetcher.mockResolvedValueOnce(new Response('',{status:403}));
    expect(await f.service.start(actor,input)).toMatchObject({failure:'INVALID'});
    expect(f.attempts[0].result).toBe('INVALID');expect(f.loads.reserve).toHaveBeenCalledTimes(1);
    const next=request(crypto.randomUUID(),input.requestId);await f.service.start(actor,next);
    await f.service.observe(actor,{attemptId:next.requestId,result:'VALID'});
    f.fetcher.mockResolvedValueOnce(new Response('',{status:403}));await f.service.start(actor,next);
    expect(f.attempts[1].result).toBe('VALID');
    await expect(f.service.start(actor,request(crypto.randomUUID(),next.requestId))).rejects.toMatchObject({code:'fallback_stopped'});
  });
  it.each([429,503])('never rotates an account after upstream status %s',async status=>{
    const f=fixture(),id=crypto.randomUUID();
    f.fetcher.mockResolvedValueOnce(new Response('',{status}));
    const first=await f.service.start(actor,request(id));
    expect(first.failure).toBe(status===429?'QUOTA_EXCEEDED':'NETWORK_ERROR');
    await expect(f.service.start(actor,request(crypto.randomUUID(),id))).rejects.toMatchObject({code:'fallback_stopped'});
    expect(f.loads.reserve).toHaveBeenCalledTimes(1);
  });
  it('accepts one observation, rejects credential assertions and browser-authorized rotation',async()=>{
    const f=fixture(),id=crypto.randomUUID();await f.service.start(actor,request(id));
    await expect(f.service.observe(actor,{attemptId:id,result:'INVALID'})).rejects.toThrow();
    await f.service.observe(actor,{attemptId:id,result:'QUOTA_EXCEEDED'});
    await expect(f.service.start(actor,request(crypto.randomUUID(),id))).rejects.toMatchObject({code:'fallback_stopped'});
    await expect(f.service.observe(actor,{attemptId:id,result:'VALID'})).rejects.toMatchObject({code:'attempt_conflict'});
  });
  it('tests exactly the selected disabled account without enabling it',async()=>{
    const f=fixture();(await f.providers.list()).accounts[0]!.enabled=false;
    const input={...request(crypto.randomUUID()),accountId:fallback,credentialVersion:2};
    expect(await f.service.start(actor,input,true)).toMatchObject({accountId:fallback});
    expect(f.providers.lease).toHaveBeenCalledWith(expect.objectContaining({purpose:'VALIDATE',accountId:fallback}));
    expect((await f.providers.list()).accounts[0]!.enabled).toBe(false);
  });
});
