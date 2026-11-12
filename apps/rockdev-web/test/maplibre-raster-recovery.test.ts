import {afterEach,describe,it,expect,vi} from 'vitest';
import {attachMapLibreRasterRecovery} from '../src/maplibre-raster-recovery.js';
const cleanup:(()=>void)[]=[];
afterEach(()=>{cleanup.splice(0).forEach(dispose=>dispose());vi.unstubAllGlobals();vi.useRealTimers();});
function setup(){
  vi.useFakeTimers();vi.stubGlobal('window',{location:{origin:'https://example.test'}});
  const events=new Map<string,(event?:unknown)=>void>(),source={tiles:['https://example.test/api/v4/rockdev/map-tiles/ortofotos/one/{z}/{x}/{y}.png'],setTiles:vi.fn()};
  let visible=true;
  // MapLibre 5's tile manager: the failed tile is retried alone, never by reloading the whole source (2026-11-12 flashing).
  const tile={state:'errored',tileID:{canonical:{z:2,x:1,y:1}}},reloadTile=vi.fn((_id:string,_state:string)=>tile.state);
  const map={style:{tileManagers:{'rockdev-raster-ortofotos':{_inViewTiles:{getAllIds:()=>['t'],getTileById:()=>tile},_reloadTile:reloadTile}}},triggerRepaint:vi.fn(),
    getLayer:()=>({}),getSource:()=>source,getLayoutProperty:()=>visible?'visible':'none',
    getBounds:()=>({getWest:()=>-180,getEast:()=>180,getSouth:()=>-85,getNorth:()=>85}),
    on:(name:string,callback:(event?:unknown)=>void)=>events.set(name,callback),off:(name:string)=>events.delete(name)};
  cleanup.push(attachMapLibreRasterRecovery(map as never));
  const error=(failure:unknown={status:503})=>events.get('error')?.({sourceId:'rockdev-raster-ortofotos',tile:{tileID:{canonical:{z:2,x:1,y:1}}},error:failure});
  return {events,source,error,reloadTile,tile,hide:()=>{visible=false;events.get('styledata')?.();}};
}
describe('MapLibre visible raster recovery',()=>{
  it('retries the exact coordinate once after cooldown and reloads only that tile, kept out of the draw list',async()=>{
    const f=setup(),fetcher=vi.fn(async(_url:string)=>new Response(null,{status:204}));vi.stubGlobal('fetch',fetcher);
    f.error();f.error();await vi.advanceTimersByTimeAsync(59999);expect(fetcher).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://example.test/api/v4/rockdev/map-tiles/ortofotos/one/2/1/1.png');
    expect(f.reloadTile).toHaveBeenCalledOnce();expect(f.reloadTile.mock.results[0]?.value).toBe('loading');
    expect(f.source.setTiles).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
  });
  it('cancels hidden generations and does not retry permission, quota or decode errors',async()=>{
    const f=setup(),fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
    f.error({status:403});f.error({status:429});f.error(Error('The source image could not be decoded'));expect(vi.getTimerCount()).toBe(0);
    f.error();f.hide();await vi.advanceTimersByTimeAsync(300000);expect(fetcher).not.toHaveBeenCalled();
  });
  it('never reloads a newer revision after an old probe finishes',async()=>{
    const f=setup();let resolve!:(value:Response)=>void;
    vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(done=>{resolve=done;})));f.error();await vi.advanceTimersByTimeAsync(60000);
    f.source.tiles[0]='https://example.test/api/v4/rockdev/map-tiles/ortofotos/two/{z}/{x}/{y}.png';f.events.get('styledata')?.();
    resolve(new Response(null,{status:204}));await vi.advanceTimersByTimeAsync(1);expect(f.source.setTiles).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
  });
});
