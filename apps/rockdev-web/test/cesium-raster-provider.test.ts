import {afterEach,describe,expect,it,vi} from 'vitest';
import type {MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {CompositeRasterProvider} from '../src/cesium-raster-provider.js';

vi.mock('../src/rock-type-protocol.js',()=>({retainRockTypeRenderer:()=>()=>{},rockTypeProtocol:vi.fn()}));
const layer={id:'raster',title:'Test raster',kind:'IMAGERY',revision:'1',availability:'READY',minimumZoom:0,
  maximumZoom:19,tiles:'/test/{z}/{x}/{y}.png',sources:[],footprint:null} as unknown as MapLayerDescriptor;
const providers:CompositeRasterProvider[]=[];
function setup(){
  vi.stubGlobal('window',{location:{origin:'https://example.test'}});
  const drawImage=vi.fn(),context={save:vi.fn(),restore:vi.fn(),drawImage};
  vi.stubGlobal('document',{createElement:()=>({width:256,height:256,getContext:()=>context})});
  vi.stubGlobal('createImageBitmap',vi.fn(async()=>({width:256,height:256,close:vi.fn()})));
  const error=vi.fn(),provider=new CompositeRasterProvider([layer],[{id:'raster',visible:true,opacity:1}],error);
  providers.push(provider);return {provider,error,drawImage};
}
afterEach(()=>{providers.splice(0).forEach(p=>p.destroy());vi.unstubAllGlobals();vi.useRealTimers();});
describe('Cesium raster failure/recovery semantics',()=>{
  it('rejects an authorization failure instead of caching a transparent successful image',async()=>{
    const f=setup();vi.stubGlobal('fetch',vi.fn(async()=>new Response(null,{status:403})));
    await expect(f.provider.requestImage(1,1,2)).rejects.toMatchObject({status:403});
    expect(f.error).toHaveBeenCalled();expect(f.drawImage).not.toHaveBeenCalled();expect(fetch).toHaveBeenCalledOnce();
  });
  it('retries a transient failure and clears the recovered error',async()=>{
    vi.useFakeTimers();const f=setup(),fetcher=vi.fn().mockResolvedValueOnce(new Response(null,{status:503}))
      .mockImplementation(async()=>new Response(new Uint8Array([1]),{headers:{'content-type':'image/png'}}));
    vi.stubGlobal('fetch',fetcher);const result=f.provider.requestImage(1,1,2);
    await vi.advanceTimersByTimeAsync(2000);await expect(result).resolves.toBeDefined();
    expect(fetcher).toHaveBeenCalledTimes(2);expect(f.drawImage).toHaveBeenCalledOnce();expect(f.error).toHaveBeenLastCalledWith(undefined);
  });
  it('accepts genuine empty tiles but not failed decodes',async()=>{
    const f=setup();vi.stubGlobal('fetch',vi.fn(async()=>new Response(null,{status:204})));
    await expect(f.provider.requestImage(1,1,2)).resolves.toBeDefined();expect(f.drawImage).not.toHaveBeenCalled();
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(new Uint8Array([1]),{headers:{'content-type':'image/png'}})));
    vi.stubGlobal('createImageBitmap',vi.fn(async()=>{throw new DOMException('bad image','InvalidStateError');}));
    await expect(f.provider.requestImage(1,1,2)).rejects.toMatchObject({kind:'DECODE'});
  });
  it('never publishes a disposed generation as a successful empty tile',async()=>{
    const f=setup();vi.stubGlobal('fetch',vi.fn((_url,init)=>new Promise((_resolve,reject)=>{
      init.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});
    })));
    const result=f.provider.requestImage(1,1,2);f.provider.destroy();
    await expect(result).rejects.toMatchObject({name:'AbortError'});expect(f.error).not.toHaveBeenCalled();
  });
  it('caps transient retries at two and keeps the failed tile visible until that tile recovers',async()=>{
    vi.useFakeTimers();const f=setup(),fetcher=vi.fn(async()=>new Response(null,{status:503}));vi.stubGlobal('fetch',fetcher);
    const rejected=expect(f.provider.requestImage(1,1,2)).rejects.toMatchObject({status:503});
    await vi.advanceTimersByTimeAsync(2500);await rejected;expect(fetcher).toHaveBeenCalledTimes(3);
    fetcher.mockImplementation(async()=>new Response(new Uint8Array([1]),{headers:{'content-type':'image/png'}}));
    await f.provider.requestImage(2,1,2);expect(f.error).toHaveBeenLastCalledWith(expect.any(String));
    await f.provider.requestImage(1,1,2);expect(f.error).toHaveBeenLastCalledWith(undefined);
  });
  it('bounds a stalled decode and releases a bitmap that arrives after the timeout',async()=>{
    vi.useFakeTimers();const f=setup();vi.stubGlobal('fetch',vi.fn(async()=>new Response(new Uint8Array([1]),{headers:{'content-type':'image/png'}})));
    let resolve!:(value:unknown)=>void;const close=vi.fn();vi.stubGlobal('createImageBitmap',vi.fn(()=>new Promise(done=>{resolve=done;})));
    const rejected=expect(f.provider.requestImage(1,1,2)).rejects.toMatchObject({kind:'TIMEOUT'});
    await vi.advanceTimersByTimeAsync(20000);await rejected;expect(f.provider.diagnostics.pending).toBe(0);
    resolve({width:256,height:256,close});await vi.advanceTimersByTimeAsync(1);expect(close).toHaveBeenCalledOnce();expect(f.drawImage).not.toHaveBeenCalled();
  });
});
