// Cesium 1.146 exports this adapter at runtime but intentionally omits the
// private engine reader from its declarations. Real-engine tests pin this seam.
// @ts-expect-error Pinned runtime export, not included in Cesium.d.ts.
import {ModelReader} from 'cesium';
import type {Cesium3DTileset,Scene,Cartesian3} from 'cesium';
import {SceneMode,type Ray,type Matrix4} from 'cesium';
import {CesiumCollisionIndex,type CollisionNumbers} from './cesium-collision-index.js';

type Values=ArrayBufferView;
type Descriptor={buffer?:object;typedArray?:Values;count?:number;type?:string;
  componentDatatype?:number;indexDatatype?:number;byteOffset?:number;byteStride?:number;
  normalized?:boolean;quantization?:object};
type Reader={readAttributeAsTypedArray:(value:Descriptor)=>Values;readIndicesAsTypedArray:(value:Descriptor)=>Values;
  forEachPrimitive?:(model:object,options:unknown,callback:(...args:unknown[])=>void)=>void};
type Entry={values:Values;buffer:object|undefined;typedArray:Values|undefined;quantization:object|undefined;shape:string;owner:object|undefined;
  spatial?:{vertices:Values;index:CesiumCollisionIndex;bytes:number}};
type Primitive={indices?:Descriptor;attributes?:Array<Descriptor&{semantic?:string}>};
type Pickable={pick?:(ray:Ray,frame:{mode?:number;verticalExaggeration?:number},...rest:unknown[])=>unknown};

/** Exact decoded CPU buffers for STATIC photogrammetry collision queries only.
 * Cesium otherwise downloads vertex/index buffers from the GPU on every pick,
 * synchronizing the entire render pipeline. No vertices are changed, exported,
 * serialized or used as evidence. This bounded display cache is emptied on tile
 * unload (only that tile's entries) and viewer teardown, and never intercepts
 * other models' rendering. Private ownership seam is pinned by engine tests. */
export function retainCesiumCollisionReads(tileset:Cesium3DTileset,maximumBytes=64*1024**2,reader:Reader=ModelReader){
  const cache=new Map<Descriptor,Entry>();let bytes=0,owner:object|undefined;
  const stats={queries:0,queryMs:0,hits:0,misses:0,evictions:0,unloadedEntries:0,indexBuilds:0,triangles:0,candidates:0,get bytes(){return bytes;}};
  const size=(entry:Entry)=>entry.values.byteLength+(entry.spatial?.bytes??0);
  const evict=(descriptor:Descriptor)=>{const entry=cache.get(descriptor);if(entry){bytes-=size(entry);cache.delete(descriptor);}};
  const clear=()=>{cache.clear();bytes=0;};
  const remove=tileset.tileUnload.addEventListener((tile?:{content?:unknown})=>{
    // A composite/multiple-content tile may own several models. Walk only that
    // unloaded tile's content, never the whole tileset or all resident models.
    if(!tile){clear();return;}
    const owners=new Set<object>();
    const visit=(content:unknown)=>{
      if(!content||typeof content!=='object')return;
      const value=content as {_model?:object;innerContents?:unknown[]};
      if(value._model)owners.add(value._model);value.innerContents?.forEach(visit);
    };visit(tile.content);
    for(const [descriptor,entry] of cache)if(!entry.owner||owners.has(entry.owner)){
      evict(descriptor);stats.unloadedEntries++;
    }
  });
  const original=tileset.getHeight;
  const read=(descriptor:Descriptor,load:(value:Descriptor)=>Values)=>{
    const shape=[descriptor.count,descriptor.type,descriptor.componentDatatype,descriptor.indexDatatype,
      descriptor.byteOffset,descriptor.byteStride,descriptor.normalized].join(',');
    const previous=cache.get(descriptor);
    if(previous&&previous.buffer===descriptor.buffer&&previous.typedArray===descriptor.typedArray&&
      previous.quantization===descriptor.quantization&&previous.shape===shape){
      stats.hits++;cache.delete(descriptor);cache.set(descriptor,previous);return previous.values;
    }
    if(previous)evict(descriptor);
    stats.misses++;const values=load(descriptor);
    if(values.byteLength<=maximumBytes){
      while(bytes+values.byteLength>maximumBytes){evict(cache.keys().next().value!);stats.evictions++;}
      cache.set(descriptor,{values,buffer:descriptor.buffer,typedArray:descriptor.typedArray,quantization:descriptor.quantization,shape,owner});bytes+=values.byteLength;
    }
    return values;
  };
  const withReads=<T,>(invoke:()=>T):T=>{
    const attribute=reader.readAttributeAsTypedArray,indices=reader.readIndicesAsTypedArray,each=reader.forEachPrimitive,start=performance.now();
    const target=tileset as unknown as Pickable,pick=target.pick;
    let ray:Ray|undefined,frame:{mode?:number;verticalExaggeration?:number}|undefined,primitive:Primitive|undefined,transform:Matrix4|undefined;
    stats.queries++;
    // getHeight is synchronous. Install only for this static tileset's query,
    // restore even on exceptions; never patch general model loading/rendering.
    reader.readAttributeAsTypedArray=value=>read(value,attribute);
    reader.readIndicesAsTypedArray=value=>{
      const values=read(value,indices) as CollisionNumbers;
      if(!ray||frame?.mode!==SceneMode.SCENE3D||frame.verticalExaggeration!==1||!transform||primitive?.indices!==value||values.length<96)return values;
      const position=primitive.attributes?.find(a=>a.semantic==='POSITION'&&a.type==='VEC3');
      if(!position)return values;
      const vertices=read(position,attribute) as CollisionNumbers,entry=cache.get(value);
      if(!entry)return values;
      if(entry.spatial?.vertices!==vertices){
        if(entry.spatial){bytes-=entry.spatial.bytes;delete entry.spatial;}
        // Conservatively count referenced vertices again, so evicting their
        // descriptor cannot leave unaccounted memory retained by this index.
        const extra=CesiumCollisionIndex.requiredBytes(values)+vertices.byteLength;
        if(bytes+extra>maximumBytes)return values;
        entry.spatial={vertices,index:new CesiumCollisionIndex(vertices,values),bytes:extra};bytes+=extra;stats.indexBuilds++;
      }
      const selected=entry.spatial.index.select(ray,transform);stats.triangles+=values.length/3;stats.candidates+=selected.length/3;return selected;
    };
    if(each)reader.forEachPrimitive=(model,options,callback)=>{
      const previous=owner;owner=model;try{return each(model,options,(...parameters)=>{
        const oldPrimitive=primitive,oldTransform=transform;primitive=parameters[1] as Primitive|undefined;
        const instances=parameters[2] as {transform:Matrix4}[]|undefined;transform=instances?.length===1?instances[0]?.transform:undefined;
        try{return callback(...parameters);}finally{primitive=oldPrimitive;transform=oldTransform;}
      });}finally{owner=previous;}
    };
    if(pick)target.pick=function(actualRay,actualFrame,...rest){ray=actualRay;frame=actualFrame;return pick.call(this,actualRay,actualFrame,...rest);};
    try{return invoke();}
    finally{reader.readAttributeAsTypedArray=attribute;reader.readIndicesAsTypedArray=indices;
      if(each)reader.forEachPrimitive=each;if(pick)target.pick=pick;owner=undefined;stats.queryMs+=performance.now()-start;}
  };
  const getHeight:Cesium3DTileset['getHeight']=function(this:Cesium3DTileset,...args){return withReads(()=>original.apply(this,args));};
  tileset.getHeight=getHeight;
  const pick=(ray:Ray,scene:Scene,result?:Cartesian3)=>{
    const target=tileset as unknown as Pickable,frame=(scene as unknown as {_frameState:{mode?:number;verticalExaggeration?:number}})._frameState;
    if(typeof target.pick!=='function'||!frame)return undefined;
    return withReads(()=>target.pick!(ray,frame,result)) as Cartesian3|undefined;
  };
  return Object.assign(()=>{remove();clear();if(!tileset.isDestroyed()&&tileset.getHeight===getHeight)tileset.getHeight=original;},{stats,pick});
}
