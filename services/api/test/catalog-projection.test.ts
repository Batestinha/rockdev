import {describe,expect,it} from 'vitest';
import {eligibleClosures} from '../src/rockdev/catalog-projection.js';
const place=(id:string,parent_id:string|null,lifecycle='DEVELOPMENT_ADVANCED',retired=false)=>({id,parent_id,kind:'BOULDER',name:id,lifecycle,retired,geometry:null,extent:null,aggregate_revision:'1',updated_at:new Date(),source:'DIRECT',scanner_derived:false});
describe('advanced place closures',()=>{
  it('deduplicates parent context and omits unfinished siblings',()=>{const result=eligibleClosures([place('area',null,'DEVELOPMENT_STARTED'),place('a','area'),place('b','area'),place('unfinished','area','DEVELOPMENT_STARTED')]);
    expect([...result.keys()].sort()).toEqual(['a','area','b']);expect([...result.get('area')!].sort()).toEqual(['a','b']);});
  it('withdraws roots beneath busted, archived, deleted or missing ancestors',()=>{
    expect(eligibleClosures([place('area',null,'BUSTED',true),place('child','area')]).size).toBe(0);
    expect(eligibleClosures([place('child','missing')]).size).toBe(0);
  });
  it('rejects cycles and keeps standalone advanced places',()=>{expect(eligibleClosures([place('a','b'),place('b','a')]).size).toBe(0);expect([...eligibleClosures([place('solo',null)]).keys()]).toEqual(['solo']);});
});
