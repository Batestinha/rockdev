import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {RockdevAgentApiClient} from './api-client.js';
import {DgtServiceError,serviceFetch} from './service-error.js';
import type {DgtAgentConfig} from './config.js';

afterEach(()=>vi.unstubAllGlobals());
describe('bounded dependency error classification',()=>{
  it.each([408,425,429,500,502,503,504])('marks HTTP %s as retryable without a response body',status=>{
    expect(new DgtServiceError('platform',status)).toMatchObject({code:`dependency_platform_http_${status}`,retryable:true});
  });
  it.each([400,401,403,404,409,422])('does not retry permanent HTTP %s failures',status=>{
    expect(new DgtServiceError('rockdev',status).retryable).toBe(false);
  });
  it('keeps malformed responses terminal and distinct from unavailable dependencies',()=>{
    expect(new DgtServiceError('rockdev','invalid_response')).toMatchObject({code:'dependency_rockdev_invalid_response',retryable:false});
  });
  it('removes sensitive network exceptions and distinguishes timeouts',async()=>{
    const fetcher=vi.fn().mockRejectedValueOnce(new Error('https://secret@private/?token=secret'))
      .mockRejectedValueOnce(new DOMException('sensitive','TimeoutError'));
    vi.stubGlobal('fetch',fetcher);
    await expect(serviceFetch('identity','https://fixture.invalid',{})).rejects.toMatchObject({
      message:'DGT identity dependency transport',code:'dependency_identity_transport',retryable:true});
    await expect(serviceFetch('rockdev','https://fixture.invalid',{})).rejects.toMatchObject({code:'dependency_rockdev_timeout'});
    expect(fetcher).toHaveBeenCalledTimes(2); // no blind replay of credential or state-changing POSTs
  });
  it('preserves actual Rockdev API status rather than collapsing it into internal_failure',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-dgt-client-'));
    try{
      const file=join(root,'delegation');await writeFile(file,'x'.repeat(43),{mode:0o600});
      const client=new RockdevAgentApiClient({apiOrigin:'http://api',machineDelegationFile:file,
        requestTimeoutMilliseconds:1000,workerInstanceId:'00000000-0000-4000-8000-000000000001'} as DgtAgentConfig);
      const fetcher=vi.fn().mockResolvedValueOnce(new Response('private provider response',{status:503}));
      vi.stubGlobal('fetch',fetcher);
      await expect(client.nextAcquisition()).rejects.toMatchObject({code:'dependency_rockdev_http_503',retryable:true});
      expect(fetcher).toHaveBeenCalledOnce();
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
