// Cesium 1.146 exports this adapter at runtime but intentionally omits the
// private engine reader from its declarations. Real-engine tests pin this seam.
// @ts-expect-error Pinned runtime export, not included in Cesium.d.ts.
import {ModelReader} from 'cesium';
import type {Cesium3DTileset} from 'cesium';

type Values=ArrayBufferView;
type Descriptor={buffer?:object;typedArray?:Values;count?:number;type?:string;
  componentDatatype?:number;indexDatatype?:number;byteOffset?:number;byteStride?:number;
  normalized?:boolean;quantization?:object};
type Reader={readAttributeAsTypedArray:(value:Descriptor)=>Values;readIndicesAsTypedArray:(value:Descriptor)=>Values};
type Entry={values:Values;buffer:object|undefined;typedArray:Values|undefined;quantization:object|undefined;shape:string};

/** Exact decoded CPU buffers for STATIC photogrammetry collision queries only.
 * Cesium otherwise downloads vertex/index buffers from the GPU on every pick,
 * synchronizing the entire render pipeline. No vertices are changed, exported,
 * serialized or used as evidence. This bounded display cache is emptied on tile
 * unload and viewer teardown, and never intercepts other models' rendering. */
export function retainCesiumCollisionReads(tileset:Cesium3DTileset,maximumBytes=64*1024**2,reader:Reader=ModelReader){
  const cache=new Map<Descriptor,Entry>();let bytes=0;
  const clear=()=>{cache.clear();bytes=0;};
  const remove=tileset.tileUnload.addEventListener(clear);
  const original=tileset.getHeight;
  const read=(descriptor:Descriptor,load:(value:Descriptor)=>Values)=>{
    const shape=[descriptor.count,descriptor.type,descriptor.componentDatatype,descriptor.indexDatatype,
      descriptor.byteOffset,descriptor.byteStride,descriptor.normalized].join(',');
    const previous=cache.get(descriptor);
    if(previous&&previous.buffer===descriptor.buffer&&previous.typedArray===descriptor.typedArray&&
      previous.quantization===descriptor.quantization&&previous.shape===shape){
      cache.delete(descriptor);cache.set(descriptor,previous);return previous.values;
    }
    if(previous){bytes-=previous.values.byteLength;cache.delete(descriptor);}
    const values=load(descriptor);
    if(values.byteLength<=maximumBytes){
      while(bytes+values.byteLength>maximumBytes){const oldest=cache.keys().next().value!;bytes-=cache.get(oldest)!.values.byteLength;cache.delete(oldest);}
      cache.set(descriptor,{values,buffer:descriptor.buffer,typedArray:descriptor.typedArray,quantization:descriptor.quantization,shape});bytes+=values.byteLength;
    }
    return values;
  };
  const getHeight:Cesium3DTileset['getHeight']=function(this:Cesium3DTileset,...args){
    const attribute=reader.readAttributeAsTypedArray,indices=reader.readIndicesAsTypedArray;
    // getHeight is synchronous. Install only for this static tileset's query,
    // restore even on exceptions; never patch general model loading/rendering.
    reader.readAttributeAsTypedArray=value=>read(value,attribute);
    reader.readIndicesAsTypedArray=value=>read(value,indices);
    try{return original.apply(this,args);}
    finally{reader.readAttributeAsTypedArray=attribute;reader.readIndicesAsTypedArray=indices;}
  };
  tileset.getHeight=getHeight;
  return ()=>{remove();clear();if(!tileset.isDestroyed()&&tileset.getHeight===getHeight)tileset.getHeight=original;};
}
