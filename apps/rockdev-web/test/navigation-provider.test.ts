import {afterEach,describe,expect,it,vi} from 'vitest';
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:vi.fn()}));
vi.mock('../src/navigation-storage.js',()=>({installedNavigationDatasets:vi.fn(async()=>[]),navigationCovers:vi.fn(),sha256:vi.fn(),readNavigationAsset:vi.fn()}));
import {apiRequest} from '@topomare/rockdev-web-ui';
import {installedNavigationDatasets} from '../src/navigation-storage.js';
import {createNavigationProvider} from '../src/navigation-provider.js';
const request={origin:[-9.1,38.4] as [number,number],destination:[-9.09,38.41] as [number,number],mode:'walking' as const,language:'pt-PT' as const};
afterEach(()=>vi.clearAllMocks());
describe('routing availability',()=>{
  it('uses installed data after connection failures even when the browser reports being online',async()=>{
    for(const failure of [new TypeError('network failed'),new Response('{}',{status:503}),new Response('{}',{status:429})]){
      vi.mocked(apiRequest).mockImplementationOnce(async()=>{if(failure instanceof Error)throw failure;return failure;});
      await expect(createNavigationProvider(()=>true).route(request,new AbortController().signal)).rejects.toThrow(/not downloaded/);
    }
    expect(installedNavigationDatasets).toHaveBeenCalledTimes(3);
  });
  it('does not mask rejected route requests or start offline work after cancellation',async()=>{
    vi.mocked(apiRequest).mockResolvedValueOnce(new Response('{}',{status:422}));
    await expect(createNavigationProvider(()=>true).route(request,new AbortController().signal)).rejects.toThrow(/Check/);
    const controller=new AbortController();
    vi.mocked(apiRequest).mockImplementationOnce(async()=>{controller.abort();throw new TypeError('network aborted');});
    await expect(createNavigationProvider(()=>true).route(request,controller.signal)).rejects.toMatchObject({name:'AbortError'});
    expect(installedNavigationDatasets).not.toHaveBeenCalled();
  });
});
