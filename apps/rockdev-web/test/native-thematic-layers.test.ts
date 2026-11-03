import {afterEach,describe,expect,it,vi} from 'vitest';
import {LAND_OVERLAYS,ROCK_TYPE_LEAVES} from '@topomare/rockdev-contracts';
import {NativeThematicLayers,nativeThematicMatches,nativeThematicFilter,type NativeThematicLayer} from '../src/native-thematic-layers.js';
const layer=(key='land.classification'):NativeThematicLayer=>({
  layer:{id:LAND_OVERLAYS.classification.id,key,displayReleaseId:'edition',tiles:'/v2/rockdev/overlays/source/edition/tiles/{z}/{x}/{y}.mvt',color:'#123456'} as NativeThematicLayer['layer'],
  state:{id:LAND_OVERLAYS.classification.id,visible:true,opacity:.45},categories:['2'],rockTypes:[ROCK_TYPE_LEAVES[0]!.id],
});
function fixture(){
  const sources=new Map<string,unknown>(),layers=new Map<string,Record<string,unknown>>(),events=new Map<string,Set<Function>>(),images=new Map<string,unknown>();
  const map={on:(name:string,fn:Function)=>{if(!events.has(name))events.set(name,new Set());events.get(name)!.add(fn);},off:(name:string,fn:Function)=>events.get(name)?.delete(fn),
    getStyle:()=>({layers:[...layers.values()]}),addSource:vi.fn((id:string,value:unknown)=>sources.set(id,value)),getSource:(id:string)=>sources.get(id),removeSource:vi.fn((id:string)=>sources.delete(id)),
    addLayer:vi.fn((l:Record<string,unknown>)=>layers.set(l.id as string,l)),getLayer:(id:string)=>layers.get(id),removeLayer:(id:string)=>layers.delete(id),
    setFilter:vi.fn(),setPaintProperty:vi.fn(),moveLayer:vi.fn(),hasImage:(id:string)=>images.has(id),addImage:(id:string,value:unknown)=>images.set(id,value),removeImage:(id:string)=>images.delete(id),
    querySourceFeatures:vi.fn(()=>[{properties:{category:'2'},get geometry(){throw Error('Main-thread geometry decoding is forbidden');}}]),isSourceLoaded:()=>true};
  const emit=(event:string,value:unknown)=>events.get(event)?.forEach(fn=>fn(value));
  return {map,sources,layers,images,events,emit,renderer:new NativeThematicLayers(map as never,'https://fixture.test')};
}
afterEach(()=>vi.useRealTimers());
describe('native thematic tiles',()=>{
  it('retains tile sources through panning, category and opacity changes and retires changed releases',()=>{
    vi.useFakeTimers();const {map,renderer,sources}=fixture(),report=vi.fn(),item=layer();
    renderer.update([item],0,report);vi.runOnlyPendingTimers();
    expect(map.addSource).toHaveBeenCalledOnce();
    expect([...sources.values()][0]).toMatchObject({type:'vector',tiles:['https://fixture.test/api'+item.layer.tiles+'?budget=500000']});
    expect(report).toHaveBeenLastCalledWith({statuses:{[item.layer.id]:'READY'},categories:{[item.layer.id]:['2']},filteredEmpty:{[item.layer.id]:false}});
    renderer.update([{...item,state:{...item.state,opacity:.8},categories:[]}],0,report);vi.runOnlyPendingTimers();
    expect(map.addSource).toHaveBeenCalledOnce();expect(map.setPaintProperty).toHaveBeenCalledWith(expect.stringContaining('-fill'),'fill-opacity',.8,{validate:false});
    expect(report.mock.lastCall![0].filteredEmpty[item.layer.id]).toBe(true);
    renderer.update([{...item,layer:{...item.layer,displayReleaseId:'next'}}],0,report);
    expect(map.removeSource).toHaveBeenCalledOnce();expect(map.addSource).toHaveBeenCalledTimes(2);
    renderer.update([],0,report);expect(sources.size).toBe(0);renderer.dispose();
  });
  it('preserves mixed rock selection and patterns and only draws source boundary lines',()=>{
    vi.useFakeTimers();const {renderer,map,emit,images,layers}=fixture(),item=layer('geology.rock-types');
    const first=item.rockTypes[0]!,second=ROCK_TYPE_LEAVES[1]!.id;
    expect(nativeThematicMatches(item,{rockTypeIds:[second,first].join(',')})).toBe(true);
    expect(nativeThematicMatches(item,{rockTypeIds:first+'-OTHER'})).toBe(false);
    expect(nativeThematicFilter({...item,rockTypes:[]})).toEqual(['literal',false]);
    renderer.update([item],0,()=>{});
    const pattern='rockdev-native-rock-stripes:'+first+','+second;emit('styleimagemissing',{id:pattern});
    expect(images.get(pattern)).toMatchObject({width:32,height:32});
    expect([...layers.values()].filter(l=>l.type==='fill').every(l=>(l.paint as Record<string,unknown>)['fill-antialias']===false)).toBe(true);
    expect([...layers.values()].find(l=>l.type==='line')?.filter).toContainEqual(['==',['geometry-type'],'LineString']);
    expect(map.addSource).toHaveBeenCalledOnce();renderer.dispose();expect(images.size).toBe(0);
  });
  it('reports failed tiles, supports retry, and cleans up native listeners',()=>{
    vi.useFakeTimers();const {renderer,emit,sources,events}=fixture(),report=vi.fn(),item=layer();renderer.update([item],0,report);
    emit('error',{sourceId:[...sources.keys()][0]});vi.runOnlyPendingTimers();expect(report.mock.lastCall![0].statuses[item.layer.id]).toBe('ERROR');
    renderer.update([item],1,report);vi.runOnlyPendingTimers();expect(report.mock.lastCall![0].statuses[item.layer.id]).toBe('READY');
    renderer.dispose();expect([...events.values()].every(set=>set.size===0)).toBe(true);
  });
});
