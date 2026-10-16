import {afterEach,describe,expect,it,vi} from 'vitest';
import Pbf from 'pbf';
import {LAND_OVERLAYS,type OverlayLayer} from '@topomare/rockdev-contracts';
import {initialThematicStatuses,loadThematicFeatures,thematicCoordinateCount,THEMATIC_COORDINATE_LIMIT,THEMATIC_FEATURE_LIMIT} from '../src/thematic-features.js';
const {request}=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:request}));
afterEach(()=>vi.resetAllMocks());
const layers:OverlayLayer[]=Object.values(LAND_OVERLAYS).map(l=>({...l,snapshotId:'edition',tiles:`/${l.id}/{z}/{x}/{y}.mvt`,
  status:'READY',color:'#99b86b',group:'PLANNING',failure:null,selectable:false,featureCount:1,
  license:'Synthetic fixture',attribution:'Test',sourceUrl:null,metadataUrl:null,acquiredAt:null,sourceDate:null}));
const states=layers.map(l=>({id:l.id,visible:true,opacity:.45}));
const view={west:-9.091,east:-9.089,south:38.439,north:38.441,zoom:13};
function tile(category:string,count=1){
  const p=new Pbf();p.writeMessage(3,(_,l)=>{
    l.writeStringField(1,'objects');l.writeVarintField(5,4096);l.writeVarintField(15,2);
    l.writeStringField(3,'category');l.writeStringField(3,'kind');
    for(const value of [category,'fill'])l.writeMessage(4,(_,v)=>v.writeStringField(1,value),null);
    for(let i=0;i<count;i++)l.writeMessage(2,(_,f)=>{f.writeVarintField(1,i+1);f.writePackedVarint(2,[0,0,1,1]);f.writeVarintField(3,3);
      const x=(i%80)*40+10,y=Math.floor(i/80)*40+10;
      f.writePackedVarint(4,[9,x*2,y*2,26,40,0,0,40,39,0,15]);},null);
  },null);return p.finish().buffer as ArrayBuffer;
}
describe('land overlay loading at the viewed scale',()=>{
  it('retains the displayed detail until a zoom replacement is ready',async()=>{
    const vector=[{...layers[0]!,tiles:`/v2/rockdev/overlays/${layers[0]!.id}/{z}/{x}/{y}.mvt`}];
    let release!:()=>void;const delayed=new Promise<void>(resolve=>{release=resolve;});
    request.mockImplementation(async(url:string)=>{
      const detail=Number(new URL(url,'https://fixture.test').searchParams.get('detail'));
      if(detail===11)await delayed;
      return new Response(tile('2'),{headers:{'x-rockdev-map-detail':String(detail)}});
    });
    const progress=vi.fn(),loading=loadThematicFeatures(vector,[states[0]!],view,new AbortController().signal,progress);
    await vi.waitFor(()=>expect(request.mock.calls.some(([url])=>new URL(url,'https://fixture.test').searchParams.get('detail')==='11')).toBe(true));
    expect(progress).not.toHaveBeenCalled();
    expect(request.mock.calls.every(([url])=>new URL(url,'https://fixture.test').searchParams.get('detail')==='11')).toBe(true);
    release();const result=await loading;
    expect(result.features.length).toBeGreaterThan(0);expect(progress).toHaveBeenCalledOnce();
    expect(progress.mock.calls[0]![0].features.every((f:{key:string})=>f.key.includes(':edition:11:'))).toBe(true);
  });
  it('uses spare capacity from empty layers to retain regional land-cover islands',async()=>{
    const vector=layers.map(l=>({...l,tiles:`/v2/rockdev/overlays/${l.id}/{z}/{x}/{y}.mvt`}));
    const dense=tile('2',6000),coarse=tile('2'),regional={west:-8.99,east:-8.98,south:38.74,north:38.75,zoom:9};
    request.mockImplementation(async(url:string)=>{
      const requested=Number(new URL(url,'https://fixture.test').searchParams.get('detail'));
      if(url.includes(LAND_OVERLAYS.ownership.id))return new Response(null,{headers:{'x-rockdev-map-detail':String(requested)}});
      const detail=Math.min(5,requested);
      return new Response(detail===5?dense:coarse,{headers:{'x-rockdev-map-detail':String(detail)}});
    });
    const progress=vi.fn(),result=await loadThematicFeatures(vector,states,regional,new AbortController().signal,progress);
    expect(result.features).toHaveLength(6000);
    expect(result.features.every(f=>f.key.includes(':edition:5:'))).toBe(true);
    expect(result.features.length).toBeLessThanOrEqual(THEMATIC_FEATURE_LIMIT);
    expect(result.features.reduce((n,f)=>n+thematicCoordinateCount(f),0)).toBeLessThanOrEqual(THEMATIC_COORDINATE_LIMIT);
    expect(progress).toHaveBeenCalledOnce();
    expect(progress.mock.calls[0]![0].features).toBe(result.features);
  });
  it('never joins neighboring tiles from different fallback detail levels',async()=>{
    const vector=[{...layers[0]!,tiles:`/v2/rockdev/overlays/${layers[0]!.id}/{z}/{x}/{y}.mvt`}];
    request.mockImplementation(async(url:string)=>{
      const parsed=new URL(url,'https://fixture.test'),requested=Number(parsed.searchParams.get('detail'));
      const x=Number(parsed.pathname.split('/').at(-2));
      return new Response(tile('2'),{headers:{'x-rockdev-map-detail':String(x%2?0:requested)}});
    });
    const result=await loadThematicFeatures(vector,[states[0]!],{west:-1,east:1,south:38.74,north:38.75,zoom:9},new AbortController().signal);
    expect(result.features.length).toBeGreaterThan(1);
    expect(result.features.every(f=>f.key.includes(':edition:0:'))).toBe(true);
  });
  it('lets a dense land tile use capacity left by empty neighboring tiles',async()=>{
    const vector=[{...layers[0]!,tiles:`/v2/rockdev/overlays/${layers[0]!.id}/{z}/{x}/{y}.mvt`}];
    let densePath:string|undefined;const dense=tile('2',6000),needed=30000;
    request.mockImplementation(async(url:string)=>{
      const parsed=new URL(url,'https://fixture.test'),detail=Number(parsed.searchParams.get('detail')),budget=Number(parsed.searchParams.get('budget'));
      densePath??=parsed.pathname;
      if(parsed.pathname!==densePath)return new Response(null,{headers:{'x-rockdev-map-detail':String(detail)}});
      return budget>=needed?new Response(dense,{headers:{'x-rockdev-map-detail':String(detail)}}):
        new Response(tile('2'),{headers:{'x-rockdev-map-detail':'0'}});
    });
    const result=await loadThematicFeatures(vector,[states[0]!],{west:-1,east:1,south:38.74,north:38.75,zoom:9},new AbortController().signal);
    expect(request.mock.calls.length).toBeGreaterThan(3);
    expect(result.features).toHaveLength(6000);expect(result.features.every(f=>f.key.includes(':edition:8:'))).toBe(true);
    expect(result.features.reduce((n,f)=>n+thematicCoordinateCount(f),0)).toBe(needed);
    expect(request.mock.calls.every(([url])=>Number(new URL(url,'https://fixture.test').searchParams.get('budget'))<=THEMATIC_COORDINATE_LIMIT)).toBe(true);
  });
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
