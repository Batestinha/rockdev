import {afterEach,describe,expect,it,vi} from 'vitest';
import type {MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {CompositeRasterProvider} from '../src/cesium-raster-provider.js';
import {mapRetryAfter} from '../src/map-resource-error.js';

vi.mock('../src/rock-type-protocol.js',()=>({retainRockTypeRenderer:()=>()=>{},rockTypeProtocol:vi.fn()}));
const layer={id:'raster',title:'Test raster',kind:'IMAGERY',revision:'1',availability:'READY',minimumZoom:0,
  maximumZoom:19,tiles:'/test/{z}/{x}/{y}.png',sources:[],footprint:null} as unknown as MapLayerDescriptor;
const providers:CompositeRasterProvider[]=[];
function setup(onRecovered?:()=>void){
  vi.stubGlobal('window',{location:{origin:'https://example.test'}});
  const drawImage=vi.fn(),context={save:vi.fn(),restore:vi.fn(),drawImage};
  vi.stubGlobal('document',{createElement:()=>({width:256,height:256,getContext:()=>context})});
  vi.stubGlobal('createImageBitmap',vi.fn(async()=>({width:256,height:256,close:vi.fn()})));
  const error=vi.fn(),provider=new CompositeRasterProvider([layer],[{id:'raster',visible:true,opacity:1}],error,onRecovered);
  providers.push(provider);return {provider,error,drawImage};
}
afterEach(()=>{providers.splice(0).forEach(p=>p.destroy());vi.unstubAllGlobals();vi.useRealTimers();});
describe('Cesium raster failure/recovery semantics',()=>{
  it('renders partial local pixels, records exact source failure and autonomously replaces that same tile',async()=>{
    vi.useFakeTimers();const recovered=vi.fn(),f=setup(recovered),diagnostic=encodeURIComponent(JSON.stringify({tile:[2,1,1],failures:[
      {sourceId:'dgt-2025',sourceVersion:'2025-rgb',reason:'provider_request_timeout'}]}));
    const fetcher=vi.fn().mockResolvedValueOnce(new Response(new Uint8Array([1]),{headers:{'content-type':'image/png','x-rockdev-imagery':'partial',
      'retry-after':'60','x-rockdev-imagery-diagnostics':diagnostic}})).mockImplementation(async()=>new Response(new Uint8Array([2]),{headers:{'content-type':'image/png'}}));
    vi.stubGlobal('fetch',fetcher);await f.provider.requestImage(1,1,2);
    expect(f.drawImage).toHaveBeenCalledOnce();expect(f.provider.tileDiagnostics().failedTiles[0]).toMatchObject({tile:'2/1/1',reason:'PARTIAL',
      sources:[{sourceId:'dgt-2025',sourceVersion:'2025-rgb',reason:'provider_request_timeout'}]});
    await f.provider.requestImage(2,1,2);expect(f.provider.tileDiagnostics().failedTiles).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60000);expect(recovered).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[2]![0])).toBe('https://example.test/test/2/1/1.png');
    expect(f.provider.tileDiagnostics().failedTiles).toEqual([]);expect(f.error).toHaveBeenLastCalledWith(undefined);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('retains informational no-data without showing an outage or scheduling a paid-map refresh',async()=>{
    vi.useFakeTimers();const recovered=vi.fn(),f=setup(recovered),notices=[{sourceId:'island',sourceVersion:'2023',reason:'subpixel_coverage'}];
    const diagnostic=encodeURIComponent(JSON.stringify({tile:[0,0,0],failures:[],notices}));
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(new Uint8Array([1]),{headers:{'content-type':'image/png','x-rockdev-imagery-diagnostics':diagnostic}})));
    await f.provider.requestImage(0,0,0);
    expect(f.provider.tileDiagnostics()).toMatchObject({failedTiles:[],notices:[{tile:'0/0/0',sources:notices}],recovery:[]});
    expect(f.error).toHaveBeenLastCalledWith(undefined);expect(recovered).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
    await f.provider.requestImage(0,0,0);expect(fetch).toHaveBeenCalledOnce();
  });
  it('does not keep background retries after the tile leaves the viewport',async()=>{
    vi.useFakeTimers();const f=setup(vi.fn());vi.stubGlobal('fetch',vi.fn(async()=>new Response(new Uint8Array([1]),{headers:{'content-type':'image/png','x-rockdev-imagery':'partial'}})));
    await f.provider.requestImage(1,1,2);expect(f.provider.tileDiagnostics().recovery).toHaveLength(1);
    f.provider.updateViewport({west:90,east:100,south:-80,north:-70,zoom:2});
    await vi.advanceTimersByTimeAsync(300000);expect(fetch).toHaveBeenCalledOnce();expect(vi.getTimerCount()).toBe(0);
  });
  it('honors one advertised provider cooldown without caching a transient failure',async()=>{
    vi.useFakeTimers();const f=setup(),fetcher=vi.fn()
      .mockResolvedValueOnce(new Response(null,{status:503,headers:{'retry-after':'60'}}))
      .mockImplementation(async()=>new Response(new Uint8Array([1]),{headers:{'content-type':'image/png'}}));
    vi.stubGlobal('fetch',fetcher);const result=f.provider.requestImage(1,1,2);
    await vi.advanceTimersByTimeAsync(59999);expect(fetcher).toHaveBeenCalledOnce();expect(f.provider.diagnostics.pending).toBe(1);
    await vi.advanceTimersByTimeAsync(1);await expect(result).resolves.toBeDefined();
    expect(fetcher).toHaveBeenCalledTimes(2);expect(f.provider.diagnostics.cooldowns).toBe(1);
    expect(f.provider.diagnostics.failed).toBe(0);expect(f.error).toHaveBeenLastCalledWith(undefined);expect(vi.getTimerCount()).toBe(0);
  });
  it('limits repeated or oversized cooldowns and cancels a waiting generation',async()=>{
    vi.useFakeTimers();const f=setup(),fetcher=vi.fn(async()=>new Response(null,{status:503,headers:{'retry-after':'60'}}));
    vi.stubGlobal('fetch',fetcher);const rejected=expect(f.provider.requestImage(1,1,2)).rejects.toMatchObject({status:503});
    await vi.advanceTimersByTimeAsync(60000);await rejected;expect(fetcher).toHaveBeenCalledTimes(2);expect(vi.getTimerCount()).toBe(0);
    fetcher.mockImplementation(async()=>new Response(null,{status:503,headers:{'retry-after':'120'}}));
    await expect(f.provider.requestImage(1,1,2)).rejects.toMatchObject({status:503});expect(fetcher).toHaveBeenCalledTimes(3);
    fetcher.mockImplementation(async()=>new Response(null,{status:503,headers:{'retry-after':'60'}}));
    const cancelled=expect(f.provider.requestImage(2,1,2)).rejects.toMatchObject({name:'AbortError'});
    await vi.advanceTimersByTimeAsync(1);f.provider.destroy();await cancelled;expect(vi.getTimerCount()).toBe(0);
  });
  it('parses bounded Retry-After seconds and HTTP dates without retaining header text',()=>{
    expect(mapRetryAfter('60')).toBe(60000);expect(mapRetryAfter('Wed, 01 Jan 2025 00:01:00 GMT',Date.parse('2025-01-01T00:00:00Z'))).toBe(60000);
    expect(mapRetryAfter('999999999999')).toBe(86400000);expect(mapRetryAfter('invalid')).toBeUndefined();expect(mapRetryAfter(null)).toBeUndefined();
  });
  it('keeps active decode bounded after a long cooldown and releases every timer',async()=>{
    vi.useFakeTimers();const f=setup();
    vi.stubGlobal('fetch',vi.fn().mockImplementationOnce(()=>new Promise(resolve=>setTimeout(()=>resolve(
      new Response(null,{status:503,headers:{'retry-after':'60'}})),19000)))
      .mockImplementation(async()=>new Response(new Uint8Array([1]),{headers:{'content-type':'image/png'}})));
    vi.stubGlobal('createImageBitmap',vi.fn(()=>new Promise(()=>{})));
    const rejected=expect(f.provider.requestImage(1,1,2)).rejects.toMatchObject({kind:'TIMEOUT'});
    await vi.advanceTimersByTimeAsync(99000);await rejected;
    expect(f.provider.diagnostics.pending).toBe(0);expect(vi.getTimerCount()).toBe(0);expect(f.drawImage).not.toHaveBeenCalled();
  });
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
    await expect(f.provider.requestImage(2,1,2)).rejects.toMatchObject({kind:'DECODE'});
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
