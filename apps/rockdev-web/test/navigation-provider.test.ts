import {afterEach,describe,expect,it,vi} from 'vitest';
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:vi.fn()}));
vi.mock('../src/navigation-storage.js',()=>({installedNavigationDatasets:vi.fn(async()=>[]),navigationCovers:vi.fn(),sha256:vi.fn(),readNavigationAsset:vi.fn()}));
import {apiRequest} from '@topomare/rockdev-web-ui';
import {installedNavigationDatasets} from '../src/navigation-storage.js';
import {createNavigationProvider} from '../src/navigation-provider.js';
const request={origin:[-9.1,38.4] as [number,number],destination:[-9.09,38.41] as [number,number],mode:'walking' as const,language:'pt-PT' as const};
afterEach(()=>{vi.clearAllMocks();vi.unstubAllGlobals();});
describe('routing availability',()=>{
  it('uses installed data after connection failures even when the browser reports being online',async()=>{
    for(const failure of [new TypeError('network failed'),...[408,429,502,503,504].map(status=>new Response('{}',{status}))]){
      vi.mocked(apiRequest).mockImplementationOnce(async()=>{if(failure instanceof Error)throw failure;return failure;});
      await expect(createNavigationProvider(()=>true).route(request,new AbortController().signal)).rejects.toThrow(/not downloaded/);
    }
    expect(installedNavigationDatasets).toHaveBeenCalledTimes(6);
  });
  it.each([
    [400,'Route calculation failed. Please try again.'],
    [415,'Route calculation failed. Please try again.'],
    [404,'Route calculation failed. Please try again.'],
    [401,'Sign in again to calculate a route.'],
    [403,'You do not have permission to calculate routes.'],
    [422,'No route is available. Check the selected points and travel mode.'],
  ])('distinguishes HTTP %i from unavailable routes without starting offline work',async(status,message)=>{
    vi.mocked(apiRequest).mockResolvedValueOnce(new Response('{}',{status:Number(status)}));
    await expect(createNavigationProvider(()=>true).route(request,new AbortController().signal)).rejects.toThrow(String(message));
    expect(installedNavigationDatasets).not.toHaveBeenCalled();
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
