import {afterEach,describe,expect,it,vi} from 'vitest';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {google3DUnavailableReason,loadGoogle3DConfiguration,startGoogle3D} from '../src/google-3d-runtime-api.js';
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:vi.fn()}));
const request=vi.mocked(apiRequest);
const start={requestId:crypto.randomUUID(),sessionId:crypto.randomUUID(),selectionRevision:1};
afterEach(()=>vi.resetAllMocks());
describe('Google admission before SDK loading',()=>{
  it('requests the versioned read-only availability endpoint',async()=>{
    const result={selectionRevision:1,available:true,allowance:{allowed:true}};
    request.mockResolvedValue(new Response(JSON.stringify(result)));
    expect(await loadGoogle3DConfiguration()).toEqual(result);
    expect(request).toHaveBeenCalledWith('/v1/rockdev/maps/google-3d/configuration?version=2',expect.objectContaining({method:'GET',cache:'no-store'}));
  });
  it.each(['DAY','MONTH'] as const)('disables exhausted %s starts but preserves an admitted map',period=>{
    const result={selectionRevision:1,available:true,allowance:{allowed:false as const,period,resetsAt:'2030-01-01T00:00:00.000Z'}};
    expect(google3DUnavailableReason(result)).toContain(period==='DAY'?'daily':'monthly');
    expect(google3DUnavailableReason(result,true)).toBeUndefined();
    expect(google3DUnavailableReason({...result,available:false},true)).toContain('No Google account');
  });
  it('does not enable an unchecked or malformed configuration',async()=>{
    expect(google3DUnavailableReason(undefined)).toContain('Checking');
    request.mockResolvedValue(new Response(JSON.stringify({selectionRevision:1,available:true})));
    await expect(loadGoogle3DConfiguration()).rejects.toThrow();
  });
  it.each(['DAY','MONTH'] as const)('retains the actual %s usage limit and reset explanation',async period=>{
    request.mockResolvedValue(new Response(JSON.stringify({error:'google_3d_limit_reached',allowance:{allowed:false,period,resetsAt:'2030-01-01T00:00:00.000Z'}}),{status:429}));
    await expect(startGoogle3D(start)).rejects.toThrow(period==='DAY'?/daily 3D usage limit/:/monthly 3D usage limit/);
  });
  it('does not mislabel an exhausted account fallback chain as a quota failure',async()=>{
    request.mockResolvedValue(new Response('{"error":"google_3d_no_available_account"}',{status:409}));
    await expect(startGoogle3D(start)).rejects.toThrow(/does not establish that its quota is exhausted/);
  });
  it('distinguishes configuration changes from account or quota exhaustion',async()=>{
    request.mockResolvedValue(new Response('{"error":"google_3d_configuration_changed"}',{status:409}));
    await expect(startGoogle3D(start)).rejects.toThrow(/configuration changed/);
  });
  it.each([[429,'{}'],[503,'{}'],[429,'{"error":"google_3d_limit_reached","allowance":{"allowed":true}}']])('fails closed on an inconsistent status %s',async(status,body)=>{
    request.mockResolvedValue(new Response(body,{status}));
    await expect(startGoogle3D(start)).rejects.toThrow(/configuration is unavailable/);
  });
});
