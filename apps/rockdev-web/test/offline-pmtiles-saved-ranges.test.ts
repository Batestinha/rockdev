import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {PersistentRangeSource} from '../src/offline-pmtiles.js';

const URL_='https://rockdev.test/archive.pmtiles';
const bytes=(n:number,fill=7)=>new Uint8Array(n).fill(fill);
function networkRange(offset:number,length:number,etag='"a"',fill=7){
  return new Response(bytes(length,fill),{status:206,headers:{etag,'content-range':`bytes ${offset}-${offset+length-1}/100000`}});
}
function memoryCaches(){
  const saved=new Map<string,Response>();
  const cache={match:vi.fn(async(request:Request)=>saved.get(request.url)?.clone()),put:vi.fn(async(request:Request,response:Response)=>{saved.set(request.url,response);})};
  return {cache,saved,store:{open:vi.fn(async()=>cache)}};
}
const flush=()=>new Promise(resolve=>setTimeout(resolve,0));

describe('PMTiles ranges saved under the reported etag',()=>{
  let fetcher:ReturnType<typeof vi.fn>;
  beforeEach(()=>{fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);vi.stubGlobal('navigator',{onLine:true});});
  afterEach(()=>vi.unstubAllGlobals());

  it('reads a range from the network once, then from what it saved',async()=>{
    const {store}=memoryCaches();vi.stubGlobal('caches',store);
    fetcher.mockImplementation(async()=>networkRange(20000,50));
    const source=new PersistentRangeSource(URL_,'v1');
    const first=await source.getBytes(20000,50,undefined,'"a"');await flush();
    const second=await source.getBytes(20000,50,undefined,'"a"');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(new Uint8Array(second.data)).toEqual(new Uint8Array(first.data));
    expect(second.etag).toBe('"a"');
  });

  it('always rereads the header from the network, so a replaced archive is noticed',async()=>{
    const {store}=memoryCaches();vi.stubGlobal('caches',store);
    fetcher.mockImplementation(async()=>networkRange(0,50));
    const source=new PersistentRangeSource(URL_,'v1');
    await source.getBytes(0,50);await flush();await source.getBytes(0,50);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('ignores a range saved under another etag',async()=>{
    const {store}=memoryCaches();vi.stubGlobal('caches',store);
    fetcher.mockImplementationOnce(async()=>networkRange(20000,50,'"old"',1)).mockImplementationOnce(async()=>networkRange(20000,50,'"new"',2));
    const source=new PersistentRangeSource(URL_,'v1');
    await source.getBytes(20000,50,undefined,'"old"');await flush();
    const fresh=await source.getBytes(20000,50,undefined,'"new"');
    expect(fetcher).toHaveBeenCalledTimes(2);expect(new Uint8Array(fresh.data)[0]).toBe(2);
  });

  it('does not wait for a blocked cache',async()=>{
    vi.stubGlobal('caches',{open:()=>new Promise(()=>undefined)});
    fetcher.mockImplementation(async()=>networkRange(20000,50));
    const started=Date.now();
    await new PersistentRangeSource(URL_,'v1').getBytes(20000,50,undefined,'"a"');
    expect(fetcher).toHaveBeenCalledTimes(1);expect(Date.now()-started).toBeLessThan(2000);
  });

  it('does not wait for a saved body that never finishes',async()=>{
    const {store,cache}=memoryCaches();vi.stubGlobal('caches',store);
    cache.match.mockResolvedValue(new Response(new ReadableStream({pull:()=>new Promise(()=>undefined)}),{headers:{etag:'"a"','content-range':'bytes 20000-20049/100000'}}));
    fetcher.mockImplementation(async()=>networkRange(20000,50));
    await new PersistentRangeSource(URL_,'v1').getBytes(20000,50,undefined,'"a"');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('falls through to the network when the saved copy is unusable',async()=>{
    const {store,cache}=memoryCaches();vi.stubGlobal('caches',store);
    cache.match.mockRejectedValue(new Error('corrupt'));
    fetcher.mockImplementation(async()=>networkRange(20000,50));
    await new PersistentRangeSource(URL_,'v1').getBytes(20000,50,undefined,'"a"');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('still serves saved ranges when the network fails while reported online',async()=>{
    const {store}=memoryCaches();vi.stubGlobal('caches',store);
    fetcher.mockImplementationOnce(async()=>networkRange(0,50)).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const source=new PersistentRangeSource(URL_,'v1');
    await source.getBytes(0,50);await flush();
    expect((await source.getBytes(0,50)).data.byteLength).toBe(50);
  });
});
