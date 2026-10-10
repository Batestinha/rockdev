import {afterEach,describe,expect,it,vi} from 'vitest';
import {Map3DRuntimeService,fetchAdmittedRoot} from '../src/rockdev/map-3d-runtime-service.js';
import {Map3DBudgetError} from '../src/rockdev/map-3d-budget-service.js';
import type {Map3DProvider,ProviderAccountList,ProviderCredentialLease} from '@topomare/rockdev-contracts';

const actor={topomareUserId:crypto.randomUUID(),credentialKind:'BROWSER_SESSION' as const};
const preferred=crypto.randomUUID(),other=crypto.randomUUID();
const request=(provider:Map3DProvider='cesium-ion')=>({provider,requestId:crypto.randomUUID(),sessionId:crypto.randomUUID(),selectionRevision:7});
function fixture(){
  const trace:string[]=[],dispatched=new Set<string>();
  const accounts=(provider:Map3DProvider):ProviderAccountList=>({provider,revision:7,selectionRevision:7,preferredAccountId:preferred,
    accounts:[other,preferred].map(accountId=>({accountId,provider,label:accountId===preferred?'Preferred':'Other',enabled:true,
      credentialVersion:2,revision:1,maskedIdentifier:'synthetic',updatedAt:new Date().toISOString(),lastValidation:null}))});
  const providers={list:vi.fn(async(provider:Map3DProvider)=>accounts(provider)),
    lease:vi.fn(async(input:{provider:Map3DProvider;accountId:string}):Promise<ProviderCredentialLease>=>{
      trace.push('lease');return {schemaVersion:2,requestId:crypto.randomUUID(),leaseId:crypto.randomUUID(),
        accountId:input.accountId,credentialVersion:2,selectionRevision:7,label:'Synthetic fixture',expiresAt:new Date(Date.now()+60000).toISOString(),
        credential:input.provider==='cesium-ion'?{provider:input.provider,accessToken:'private-ion-synthetic-fixture'}:
          {provider:input.provider,projectId:'fixture-only',apiKey:'private-google-synthetic-fixture'}};
    }),observe:vi.fn()};
  const root={asset:{version:'1.1'},geometricError:100,root:{boundingVolume:{sphere:[0,0,0,1]},geometricError:0}};
  const fetcher=vi.fn(async(input:Parameters<typeof fetch>[0])=>{
    const url=new URL(String(input));trace.push(url.hostname==='api.cesium.com'?'ion':'root');
    return Response.json(url.hostname==='api.cesium.com'?{type:'3DTILES',externalType:'3DTILES',attributions:[],
      options:{url:'https://tile.googleapis.com/v1/3dtiles/root.json?key=private-streaming-fixture'}}:root);
  });
  const query=vi.fn(async()=>({rows:[],rowCount:1}));
  const service=new Map3DRuntimeService({query} as never,providers as never,true,fetcher);
  const reserve=vi.spyOn(service.budgets,'reserve').mockImplementation(async(_actor,input:any)=>{trace.push('reserve');return {requestId:input.requestId,replayed:false};});
  const dispatch=vi.spyOn(service.budgets,'dispatchOnce').mockImplementation(async(_actor,id)=>{
    trace.push('dispatch');if(dispatched.has(id))throw new Map3DBudgetError('admission_already_dispatched');dispatched.add(id);
  });
  vi.spyOn(service.budgets,'status').mockImplementation(async provider=>({provider,verified:false,allowed:false,reason:'UNVERIFIED',
    monthlyLimit:1000,monthlyUsed:0,monthlyRemaining:0,todayRelease:0,carriedBalance:0,availableToday:0,developmentUsed:0}));
  return {service,providers,query,fetcher,reserve,dispatch,trace,root};
}
afterEach(()=>vi.restoreAllMocks());
describe('one dispatched provider construction/root per v2 admission',()=>{
  it('configuration exposes revocation versions and no secret or paid operation',async()=>{
    const f=fixture(),configuration=await f.service.configuration(actor as never,{});
    expect(configuration.providers).toHaveLength(2);
    expect(configuration.providers[0]?.accounts).toContainEqual({accountId:preferred,credentialVersion:2,enabled:true});
    expect(JSON.stringify(configuration)).not.toContain('private-');
    expect(f.reserve).not.toHaveBeenCalled();expect(f.providers.lease).not.toHaveBeenCalled();expect(f.fetcher).not.toHaveBeenCalled();
  });
  it('commits admission and claims dispatch before the ion broker and exactly one Google root',async()=>{
    const f=fixture(),input=request(),result=await f.service.start(actor as never,input);
    expect(f.trace).toEqual(['reserve','dispatch','lease','ion','root']);
    expect(result).toMatchObject({schemaVersion:2,provider:'cesium-ion',accountId:preferred,root:f.root});
    expect(JSON.stringify(result)).not.toContain('private-ion');
    expect(f.providers.lease).toHaveBeenCalledWith(expect.objectContaining({accountId:preferred,excludedAccountIds:[]}));
    expect(JSON.stringify(f.query.mock.calls)).not.toContain('private-');
    await expect(f.service.start(actor as never,input)).rejects.toMatchObject({code:'admission_already_dispatched'});
    expect(f.fetcher).toHaveBeenCalledTimes(2);expect(f.providers.lease).toHaveBeenCalledOnce();
  });
  it('returns the Google construction permission without a root or automatic account rotation',async()=>{
    const f=fixture(),input=request('google-maps');
    expect(await f.service.start(actor as never,input)).toMatchObject({provider:'google-maps',accountId:preferred});
    expect(f.fetcher).not.toHaveBeenCalled();
    await expect(f.service.start(actor as never,input)).rejects.toMatchObject({code:'admission_already_dispatched'});
    expect(f.providers.lease).toHaveBeenCalledOnce();
  });
  it('tests the exact requested account and version, even disabled, without selecting the preferred account',async()=>{
    const f=fixture(),accounts=await f.providers.list('google-maps');
    f.providers.list.mockResolvedValue({...accounts,accounts:accounts.accounts.map(account=>({...account,enabled:account.accountId!==other}))});
    const input={...request('google-maps'),accountId:other,credentialVersion:2};
    await expect(f.service.start(actor as never,input,true)).resolves.toMatchObject({accountId:other});
    expect(f.providers.lease).toHaveBeenCalledWith(expect.objectContaining({accountId:other,expectedCredentialVersion:2,purpose:'VALIDATE'}));
    f.reserve.mockClear();f.providers.lease.mockClear();
    await expect(f.service.start(actor as never,{...input,credentialVersion:3},true)).rejects.toMatchObject({code:'no_available_account'});
    expect(f.reserve).not.toHaveBeenCalled();expect(f.providers.lease).not.toHaveBeenCalled();
  });
  it.each(['budget_unverified','budget_limit','development_session_invalid'])('does not lease/fetch when %s',async code=>{
    const f=fixture();f.reserve.mockRejectedValueOnce(new Map3DBudgetError(code));
    await expect(f.service.start(actor as never,request())).rejects.toMatchObject({code});
    expect(f.dispatch).not.toHaveBeenCalled();expect(f.providers.lease).not.toHaveBeenCalled();expect(f.fetcher).not.toHaveBeenCalled();
  });
  it.each([403,429,500])('keeps a failed root (%s) spent; neither retries nor rotates',async status=>{
    const f=fixture(),input=request();
    f.fetcher.mockResolvedValueOnce(Response.json({type:'3DTILES',externalType:'3DTILES',attributions:[],
      options:{url:'https://tile.googleapis.com/v1/3dtiles/root.json?key=private-streaming-fixture'}}));
    f.fetcher.mockResolvedValueOnce(new Response('private upstream body',{status}));
    await expect(f.service.start(actor as never,input)).rejects.toBeInstanceOf(Map3DBudgetError);
    await expect(f.service.start(actor as never,input)).rejects.toMatchObject({code:'admission_already_dispatched'});
    expect(f.fetcher).toHaveBeenCalledTimes(2);expect(f.providers.lease).toHaveBeenCalledOnce();
    expect(JSON.stringify(f.query.mock.calls)).not.toContain('private');
  });
  it('bounds response bytes, prohibits redirects and never reflects root contents in errors',async()=>{
    const fetcher=vi.fn(async(..._args:Parameters<typeof fetch>)=>new Response('x'.repeat(4*1024*1024+1)));
    await expect(fetchAdmittedRoot('https://tile.googleapis.com/v1/3dtiles/root.json?key=synthetic',fetcher)).rejects.toMatchObject({result:'PROVIDER_DRIFT'});
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({redirect:'error',signal:expect.any(AbortSignal)});
  });
  it('does not trust a development flag or a partial binding',async()=>{
    const f=fixture();
    await expect(f.service.configuration(actor as never,{development:true})).rejects.toThrow();
    await expect(f.service.configuration(actor as never,{developmentSessionId:crypto.randomUUID()})).rejects.toThrow();
    expect(f.providers.list).not.toHaveBeenCalled();
  });
});
