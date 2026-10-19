import {OSM_LABEL_LIMIT_3D} from '@topomare/rockdev-contracts';
import {afterEach,describe,expect,it,vi} from 'vitest';
import Pbf from 'pbf';
import {loadOsmSceneFeatures} from '../src/osm-overlay-features.js';
const {getZxy}=vi.hoisted(()=>({getZxy:vi.fn()}));
vi.mock('../src/offline-pmtiles.js',()=>({openPersistentPmtiles:()=>({getZxy})}));
afterEach(()=>vi.restoreAllMocks());
const catalog={sources:[{kind:'VECTOR_PMTILES',vectorSchema:'PROTOMAPS',maximumZoom:0,sourceId:'test',sourceVersion:'1',archiveUrl:'/test'}]};
const view={west:-.01,east:.01,south:-.01,north:.01,zoom:17};
function tile(){
  const p=new Pbf();p.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,'places');layer.writeStringField(3,'name');layer.writeMessage(4,(_,v)=>v.writeStringField(1,'Label'),null);
    for(let i=0;i<512;i++)layer.writeMessage(2,(_,f)=>{
      f.writeVarintField(1,i);f.writePackedVarint(2,[0,0]);f.writeVarintField(3,1);f.writePackedVarint(4,[9,4096,4096]);
    },null);
    layer.writeVarintField(5,4096);layer.writeVarintField(15,2);
  },null);return p.finish().buffer;
}
describe('cooperative vector decoding',()=>{
  it('yields during a dense cached MVT, not just while waiting for network',async()=>{
    getZxy.mockResolvedValue({data:tile()});let clock=0;vi.spyOn(performance,'now').mockImplementation(()=>clock+=3);
    const yieldForWork=vi.fn(async()=>{});
    const result=await loadOsmSceneFeatures(catalog as never,view,[],{names:true,pois:false,buildings:false},new AbortController().signal,yieldForWork);
    expect(result.features).toHaveLength(OSM_LABEL_LIMIT_3D);expect(result.limited).toBe(true);expect(yieldForWork.mock.calls.length).toBeGreaterThan(20);
  });
  it('honors cancellation between decode batches',async()=>{
    getZxy.mockResolvedValue({data:tile()});let clock=0;vi.spyOn(performance,'now').mockImplementation(()=>clock+=3);
    const abort=new AbortController();let yields=0;
    await expect(loadOsmSceneFeatures(catalog as never,view,[],{names:true,pois:false,buildings:false},abort.signal,
      async()=>{if(++yields===2)abort.abort();})).rejects.toThrow();expect(yields).toBe(2);
  });
});
