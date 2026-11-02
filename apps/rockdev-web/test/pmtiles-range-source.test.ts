import {afterEach,describe,expect,it,vi} from 'vitest';
import {EtagMismatch,TileType,type Header} from 'pmtiles';
import type {AddProtocolAction} from 'maplibre-gl';
import {openPersistentPmtiles,installPersistentPmtilesProtocol} from '../src/offline-pmtiles.js';

let sequence=0;
const source=()=>openPersistentPmtiles(`https://example.test/maps/${++sequence}.pmtiles`,'version-2').source;
const response=(headers:Record<string,string>={})=>new Response(new Uint8Array([1,2,3,4]),{
  status:206,headers:{'content-range':'bytes 4-7/100','content-length':'4',etag:'"v2"',...headers}});
function setup(){
  const cache={put:vi.fn(async()=>{}),match:vi.fn(async():Promise<Response|undefined>=>undefined)};
  vi.stubGlobal('caches',{open:vi.fn(async()=>cache)});
  vi.stubGlobal('navigator',{onLine:true});vi.stubGlobal('fetch',vi.fn(async()=>response()));return cache;
}
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
describe('PMTiles transport and optional persistence',()=>{
  it('settles absent raster tiles as 404 without inventing data or hiding transport failures',async()=>{
    let handler:AddProtocolAction|undefined;
    const archive=installPersistentPmtilesProtocol((_scheme,value)=>{handler=value;},'https://example.test/absent.pmtiles','v1');
    vi.spyOn(archive,'getHeader').mockResolvedValue({tileType:TileType.Png} as Header);
    const tile=vi.spyOn(archive,'getZxy').mockResolvedValue(undefined);
    const request={url:'pmtiles://https://example.test/absent.pmtiles/14/100/100',type:'image' as const};
    expect(handler).toBeDefined();
    await expect(handler!(request,new AbortController())).rejects.toMatchObject({kind:'HTTP',status:404});
    tile.mockRejectedValue(new Error('test upstream failure'));
    await expect(handler!(request,new AbortController())).rejects.toThrow('test upstream failure');
    tile.mockResolvedValue({data:new Uint8Array([1,2,3]).buffer});
    expect((await handler!(request,new AbortController())).data).toEqual(new Uint8Array([1,2,3]));
    vi.restoreAllMocks();
  });
  it('does not discard valid online bytes when cache.put fails',async()=>{
    const cache=setup();cache.put.mockRejectedValue(new DOMException('full','QuotaExceededError'));
    expect(new Uint8Array((await source().getBytes(4,4)).data)).toEqual(new Uint8Array([1,2,3,4]));
    expect(cache.match).not.toHaveBeenCalled();
  });
  it('can render online when CacheStorage itself is unavailable',async()=>{
    setup();vi.stubGlobal('caches',{open:async()=>{throw new DOMException('disabled','SecurityError');}});
    expect((await source().getBytes(4,4)).data.byteLength).toBe(4);
  });
  it('does not block valid network ranges on a stuck persistence operation',async()=>{
    setup();vi.stubGlobal('caches',{open:()=>new Promise(()=>{})});
    expect((await source().getBytes(4,4)).data.byteLength).toBe(4);
  });
  it.each([401,403,429,503])('preserves HTTP %s instead of reporting an offline miss',async status=>{
    setup();vi.stubGlobal('fetch',vi.fn(async()=>new Response(null,{status})));
    await expect(source().getBytes(4,4)).rejects.toMatchObject({status});
  });
  it('rejects incorrect ranges even if the body length matches',async()=>{
    setup();vi.stubGlobal('fetch',vi.fn(async()=>response({'content-range':'bytes 8-11/100'})));
    await expect(source().getBytes(4,4)).rejects.toMatchObject({kind:'INVALID_RANGE'});
  });
  it('signals a changed archive to the PMTiles library, never mixing cached versions',async()=>{
    // Nothing saved for the session's etag: the network reports the new archive.
    setup();
    await expect(source().getBytes(4,4,undefined,'"v1"')).rejects.toBeInstanceOf(EtagMismatch);
    // Saved bytes of the old archive are never served under the new archive's etag.
    const cache=setup();cache.match.mockResolvedValue(response({etag:'"v1"'}));
    expect(new Uint8Array((await source().getBytes(4,4,undefined,'"v2"')).data)).toEqual(new Uint8Array([1,2,3,4]));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('rejects stale cached ETags after a transport failure',async()=>{
    const cache=setup();cache.match.mockResolvedValue(response({etag:'"v1"'}));
    vi.stubGlobal('fetch',vi.fn(async()=>{throw new TypeError('synthetic network failure');}));
    await expect(source().getBytes(4,4,undefined,'"v2"')).rejects.toBeInstanceOf(EtagMismatch);
  });
  it('allows matching cached ranges offline and distinguishes a missing range',async()=>{
    const cache=setup();vi.stubGlobal('navigator',{onLine:false});cache.match.mockResolvedValue(response());
    expect((await source().getBytes(4,4,undefined,'"v2"')).data.byteLength).toBe(4);
    cache.match.mockResolvedValue(undefined);
    await expect(source().getBytes(4,4)).rejects.toMatchObject({kind:'OFFLINE_MISS'});
  });
  it('does not fall back to saved bytes after cancellation',async()=>{
    const cache=setup(),abort=new AbortController();abort.abort();
    vi.stubGlobal('fetch',vi.fn(async()=>{throw new DOMException('aborted','AbortError');}));
    await expect(source().getBytes(4,4,abort.signal)).rejects.toMatchObject({name:'AbortError'});
    expect(cache.match).not.toHaveBeenCalled();
  });
});
