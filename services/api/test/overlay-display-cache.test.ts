import {describe,expect,it,vi} from 'vitest';
import {DISPLAY_TILE_SQL,OverlayDisplayTileCache,overlayDisplayTile} from '../src/rockdev/overlay-display-service.js';
const id='10000000-0000-4000-8000-000000000001',source='20000000-0000-4000-8000-000000000002';
describe('immutable overlay tile cache',()=>{
  it('reuses complete geometry while rechecking live source permission on every hit',async()=>{
    let enabled=true;
    const geometry=vi.fn(async()=>({rows:[{parts:1,vertices:10,tile:Buffer.from('synthetic-vector-tile')}]}));
    const query=vi.fn(async(sql:string)=>{
      if(sql===DISPLAY_TILE_SQL)return geometry();
      if(sql.includes('SELECT source_bindings'))return {rows:[{source_bindings:[{kind:'LAND',key:'cos2025',releaseId:id}]}]};
      if(sql.includes('FROM rockdev.land_data_sources'))return {rows:[{enabled,active_release_id:id,state:'READY'}]};
      return {rows:[]};
    });
    const db={query} as never,cache=new OverlayDisplayTileCache(),params={sourceId:source,releaseId:id,z:9,x:244,y:195};
    const first=await overlayDisplayTile(db,params,{budget:500000},true,cache);
    expect(await overlayDisplayTile(db,params,{budget:500000},true,cache)).toEqual(first);expect(geometry).toHaveBeenCalledOnce();
    enabled=false;await expect(overlayDisplayTile(db,params,{budget:500000},true,cache)).rejects.toThrow('no longer permitted');expect(geometry).toHaveBeenCalledOnce();
    enabled=true;await overlayDisplayTile(db,params,{budget:100000},true,cache);expect(geometry).toHaveBeenCalledOnce();
    await overlayDisplayTile(db,params,{budget:500000},true,new OverlayDisplayTileCache());expect(geometry).toHaveBeenCalledTimes(2);
  });
});
