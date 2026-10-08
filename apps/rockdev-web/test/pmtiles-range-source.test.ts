import {afterEach,describe,expect,it,vi} from 'vitest';
import {EtagMismatch} from 'pmtiles';
import {openPersistentPmtiles} from '../src/offline-pmtiles.js';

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
    const cache=setup();cache.match.mockResolvedValue(response({etag:'"v1"'}));
    await expect(source().getBytes(4,4,undefined,'"v1"')).rejects.toBeInstanceOf(EtagMismatch);
    expect(cache.match).not.toHaveBeenCalled();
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
