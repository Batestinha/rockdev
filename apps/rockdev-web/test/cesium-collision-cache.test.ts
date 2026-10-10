import {describe,expect,it,vi} from 'vitest';
import {Cartesian3,Cartographic,Event,Ray,type Cesium3DTileset} from 'cesium';
import {retainCesiumCollisionReads} from '../src/cesium-collision-cache.js';
function setup(maximumBytes=1024){
  const attribute=vi.fn((_value:unknown)=>new Float32Array([1,2,3])),indices=vi.fn((_value:unknown)=>new Uint16Array([0,1,2]));
  const reader={readAttributeAsTypedArray:attribute,readIndicesAsTypedArray:indices};
  const point={buffer:{},count:1,type:'VEC3'},faces={buffer:{},count:3,indexDatatype:5123};
  const original=vi.fn(()=>{reader.readAttributeAsTypedArray(point);reader.readIndicesAsTypedArray(faces);return 123;});
  const tiles:{getHeight:Cesium3DTileset['getHeight'];tileUnload:Event;isDestroyed:()=>boolean}={getHeight:original,tileUnload:new Event(),isDestroyed:()=>false};
  const dispose=retainCesiumCollisionReads(tiles as never,maximumBytes,reader as never);
  return {attribute,indices,reader,point,faces,tiles,original,dispose,query:()=>tiles.getHeight(new Cartographic(),{} as never)};
}
describe('static tile collision buffer reuse',()=>{
  it('shares exact buffers with native camera ray queries without retaining global reader patches',()=>{
    const f=setup(),hit=new Cartesian3(1,2,3),pick=vi.fn(()=>{f.reader.readAttributeAsTypedArray(f.point);f.reader.readIndicesAsTypedArray(f.faces);return hit;});
    Object.assign(f.tiles,{pick});f.query();
    for(let i=0;i<3;i++)expect(f.dispose.pick(new Ray(),{_frameState:{}} as never)).toBe(hit);
    expect(pick).toHaveBeenCalledTimes(3);expect(f.attribute).toHaveBeenCalledOnce();expect(f.indices).toHaveBeenCalledOnce();
    expect((f.tiles as typeof f.tiles&{pick:unknown}).pick).toBe(pick);expect(f.reader.readAttributeAsTypedArray).toBe(f.attribute);f.dispose();
  });
  it('reuses exact buffers across camera positions while retaining every collision query',()=>{
    const f=setup();for(let i=0;i<135;i++)expect(f.query()).toBe(123);
    expect(f.original).toHaveBeenCalledTimes(135);expect(f.attribute).toHaveBeenCalledOnce();expect(f.indices).toHaveBeenCalledOnce();
    expect(f.reader.readAttributeAsTypedArray).toBe(f.attribute);expect(f.reader.readIndicesAsTypedArray).toBe(f.indices);f.dispose();
  });
  it('invalidates changed buffers, shapes and unloaded tiles',()=>{
    const f=setup();f.query();f.point.buffer={};f.query();expect(f.attribute).toHaveBeenCalledTimes(2);
    f.point.count=2;f.query();expect(f.attribute).toHaveBeenCalledTimes(3);
    f.tiles.tileUnload.raiseEvent();f.query();expect(f.attribute).toHaveBeenCalledTimes(4);expect(f.indices).toHaveBeenCalledTimes(2);f.dispose();
  });
  it('enforces a byte budget without replacing results with approximations',()=>{
    const f=setup(8);f.query();f.query();expect(f.attribute).toHaveBeenCalledTimes(2);expect(f.indices).toHaveBeenCalledOnce();f.dispose();
  });
  it('unloading one model leaves unrelated exact collision buffers warm',()=>{
    const f=setup(),modelA={},modelB={};
    const each=(_model:object,_options:unknown,callback:()=>void)=>callback();
    Object.assign(f.reader,{forEachPrimitive:each});
    const reader=f.reader as typeof f.reader&{forEachPrimitive:typeof each};
    f.original.mockImplementation(()=>{reader.forEachPrimitive(modelA,{},()=>reader.readAttributeAsTypedArray(f.point));
      reader.forEachPrimitive(modelB,{},()=>reader.readIndicesAsTypedArray(f.faces));return 123;});
    f.query();f.tiles.tileUnload.raiseEvent({content:{_model:modelA}});f.query();
    expect(f.attribute).toHaveBeenCalledTimes(2);expect(f.indices).toHaveBeenCalledOnce();
    expect(reader.forEachPrimitive).toBe(each);f.dispose();
  });
  it('restores the engine reader on failures and releases all state on teardown',()=>{
    const f=setup();f.original.mockImplementationOnce(()=>{throw Error('Synthetic collision failure');});
    expect(f.query).toThrow('Synthetic collision failure');expect(f.reader.readAttributeAsTypedArray).toBe(f.attribute);
    f.dispose();expect(f.tiles.getHeight).toBe(f.original);expect(f.tiles.tileUnload.numberOfListeners).toBe(0);
  });
});
