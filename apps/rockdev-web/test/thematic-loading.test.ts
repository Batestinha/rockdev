import {afterEach,describe,expect,it,vi} from 'vitest';
import Pbf from 'pbf';
import {LAND_OVERLAYS,type OverlayLayer} from '@topomare/rockdev-contracts';
import {initialThematicStatuses,loadThematicFeatures} from '../src/thematic-features.js';
const {request}=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:request}));
afterEach(()=>vi.resetAllMocks());
const layers:OverlayLayer[]=Object.values(LAND_OVERLAYS).map(l=>({...l,snapshotId:'edition',tiles:`/${l.id}/{z}/{x}/{y}.mvt`,
  status:'READY',color:'#99b86b',group:'PLANNING',failure:null,selectable:false,featureCount:1,
  license:'Synthetic fixture',attribution:'Test',sourceUrl:null,metadataUrl:null,acquiredAt:null,sourceDate:null}));
const states=layers.map(l=>({id:l.id,visible:true,opacity:.45}));
const view={west:-9.091,east:-9.089,south:38.439,north:38.441,zoom:13};
function tile(category:string){
  const p=new Pbf();p.writeMessage(3,(_,l)=>{
    l.writeStringField(1,'objects');l.writeVarintField(5,4096);l.writeVarintField(15,2);
    l.writeStringField(3,'category');l.writeStringField(3,'kind');
    for(const value of [category,'fill'])l.writeMessage(4,(_,v)=>v.writeStringField(1,value),null);
    l.writeMessage(2,(_,f)=>{f.writeVarintField(1,1);f.writePackedVarint(2,[0,0,1,1]);f.writeVarintField(3,3);
      f.writePackedVarint(4,[9,1024,1024,26,6144,0,0,6144,6143,0,15]);},null);
  },null);return p.finish().buffer as ArrayBuffer;
}
describe('land overlay loading at the viewed scale',()=>{
  it('loads a complete overview without any zoom drilldown gate',async()=>{
    request.mockImplementation(async()=>new Response(tile('STATE')));
    const overview={west:-10,east:-6,south:37,north:42,zoom:13};
    const result=await loadThematicFeatures(layers,states,overview,new AbortController().signal);
    expect(request).toHaveBeenCalled();expect(Object.values(result.statuses)).toEqual(['READY','READY']);expect(result.features.length).toBeGreaterThan(0);
  });
  it('renders the successful layer while another request fails and exposes that failure',async()=>{
    request.mockImplementation(async(url:string)=>url.includes(LAND_OVERLAYS.classification.id)?new Response('',{status:503}):new Response(tile('STATE')));
    const progress=vi.fn(),result=await loadThematicFeatures(layers,states,view,new AbortController().signal,progress);
    expect(result.features.length).toBeGreaterThan(0);expect(result.features.every(f=>f.color===LAND_OVERLAYS.ownership.colors.STATE)).toBe(true);
    expect(result.statuses).toEqual({[LAND_OVERLAYS.classification.id]:'ERROR',[LAND_OVERLAYS.ownership.id]:'READY'});
    expect(progress).toHaveBeenCalled();
  });
  it('reports complete empty responses without a special zoom-in state',async()=>{
    expect(Object.values(initialThematicStatuses(layers,states,view))).toEqual(['LOADING','LOADING']);
    request.mockImplementation(async(url:string)=>url.includes(LAND_OVERLAYS.classification.id)?
      new Response(null,{headers:{'x-rockdev-map-detail':'zoom-in'}}):new Response(null));
    const result=await loadThematicFeatures(layers,states,view,new AbortController().signal);
    expect(result.statuses).toEqual({[LAND_OVERLAYS.classification.id]:'EMPTY',[LAND_OVERLAYS.ownership.id]:'EMPTY'});
  });
  it('cancels without publishing stale results after a toggle or camera change',async()=>{
    const controller=new AbortController(),progress=vi.fn();
    request.mockImplementation(async()=>{controller.abort();controller.signal.throwIfAborted();});
    await expect(loadThematicFeatures(layers,states,view,controller.signal,progress)).rejects.toThrow();
    expect(progress).not.toHaveBeenCalled();
  });
});
