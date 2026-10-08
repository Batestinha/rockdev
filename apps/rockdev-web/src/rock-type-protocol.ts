import {apiRequest} from '@topomare/rockdev-web-ui';
import {decodeRockTypeSelection,RockTypeTileCoordinateSchema,RockTypeTileV1Schema,MapLayerInspectionSchema,type RockTypeTileV1,type MapLayerInspection} from '@topomare/rockdev-contracts';
import {offlineRockTypeRegion,offlineRockTypeGeneration} from './offline-geology.js';
import type {AddProtocolAction} from 'maplibre-gl';
import RockTypeWorker from './rock-type-worker.ts?worker&inline';
let worker:Worker|undefined,nextId=0,regionGeneration=-1,generation=0;
let rendererUsers=0;
/** Shared by simultaneous 2D/3D adapters. One adapter must not tear down the
 * other's outstanding geology requests. */
export function retainRockTypeRenderer(){
  rendererUsers++;let released=false;
  return ()=>{if(released)return;released=true;if(--rendererUsers===0)disposeRockTypeRenderer();};
}
const jobs=new Map<number,{resolve:(data:ArrayBuffer)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
const packets=new Map<string,{until:number;packet:RockTypeTileV1}>(),pending=new Map<string,Promise<RockTypeTileV1>>();
let activeReads=0;
const waitingReads:Array<()=>void>=[];
async function loadPacket(z:number,x:number,y:number,revision?:string){
  if(revision!==undefined&&!/^[0-9]{1,18}$/u.test(revision))throw Error('Invalid geology release revision');
  const coordinate=`${z}/${x}/${y}`,key=`${revision??'current'}:${coordinate}`,hit=packets.get(key);if(hit&&hit.until>Date.now())return hit.packet;
  const prior=pending.get(key);if(prior)return prior;
  if(pending.size>=64)throw Error('Rock-type request queue is full');
  const started=generation;
  const load=(async()=>{
    if(activeReads>=4)await new Promise<void>(resolve=>waitingReads.push(resolve));else activeReads++;
    try{
    if(started!==generation)throw Error('Rock-type request is no longer current');
    const response=await apiRequest(`/v1/rockdev/geology/rock-types/tiles/${coordinate}${revision?`?revision=${revision}`:''}`,{signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw Error(`Rock types unavailable (${response.status})`);
    if(Number(response.headers.get('content-length')??0)>2*1024**2)throw Error('Rock-type tile exceeds its size bound');
    const reader=response.body?.getReader();if(!reader)throw Error('Rock-type tile has no body');
    const chunks:Uint8Array[]=[];let length=0;
    try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>2*1024**2)throw Error('Rock-type tile exceeds its size bound');chunks.push(value);}}
    finally{await reader.cancel().catch(()=>undefined);}
    const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    const packet=RockTypeTileV1Schema.parse(JSON.parse(new TextDecoder().decode(bytes)));
    if(packet.z!==z||packet.x!==x||packet.y!==y||started!==generation)throw Error('Rock-type request is no longer current');
    packets.set(key,{until:Date.now()+300000,packet});while(packets.size>128)packets.delete(packets.keys().next().value!);
    return packet;
    }finally{const next=waitingReads.shift();if(next)next();else activeReads--;}
  })();pending.set(key,load);try{return await load;}finally{if(pending.get(key)===load)pending.delete(key);}
}
function getWorker(){
  if(worker)return worker;
  worker=new RockTypeWorker();
  worker.onmessage=(event:MessageEvent<{id:number;data?:ArrayBuffer;error?:string}>)=>{
    const job=jobs.get(event.data.id);if(!job)return;jobs.delete(event.data.id);clearTimeout(job.timer);
    if(event.data.error||!event.data.data)job.reject(Error(event.data.error??'Geology renderer returned no pixels'));else job.resolve(event.data.data);
  };
  worker.onerror=()=>disposeRockTypeRenderer();return worker;
}
export function disposeRockTypeRenderer(){
  generation++;worker?.terminate();worker=undefined;regionGeneration=-1;packets.clear();pending.clear();
  for(const job of jobs.values()){clearTimeout(job.timer);job.reject(Error('Geology renderer closed'));}jobs.clear();
}
export const rockTypeProtocol:AddProtocolAction=async(params,abort)=>{
  const url=new URL(params.url),parts=url.pathname.split('/').filter(Boolean),mode=url.hostname;
  if(!['live','offline'].includes(mode)||parts.length!==4)throw Error('Invalid geology tile URL');
  const selection=decodeRockTypeSelection(parts[0]!),{z,x,y}=RockTypeTileCoordinateSchema.parse({z:parts[1],x:parts[2],y:parts[3]});
  const packet=mode==='live'?await loadPacket(z,x,y,url.searchParams.get('revision')??undefined):undefined;
  return {data:await runWorker(mode,'render',z,x,y,selection,abort,packet)};
};
async function runWorker(mode:string,kind:'render'|'inspect',z:number,x:number,y:number,selection:string[],abort:AbortController,packet?:RockTypeTileV1,coordinate?:[number,number]){
  abort.signal.throwIfAborted();const renderer=getWorker();
  if(mode==='offline'&&regionGeneration!==offlineRockTypeGeneration()){
    const region=offlineRockTypeRegion();if(!region)throw Error('Open a v7 saved area to filter rock types');
    renderer.postMessage({kind:'region',region});regionGeneration=offlineRockTypeGeneration();
  }
  if(jobs.size>=64)throw Error('Geology renderer queue is full');
  const id=++nextId;
  const data=await new Promise<ArrayBuffer>((resolve,reject)=>{
    const cleanup=()=>{clearTimeout(timer);abort.signal.removeEventListener('abort',cancel);jobs.delete(id);};
    const cancel=()=>{cleanup();reject(Error('Geology tile cancelled'));};
    const timer=setTimeout(()=>{cleanup();reject(Error('Geology renderer timed out'));},30000);
    jobs.set(id,{timer,resolve:data=>{cleanup();resolve(data);},reject:error=>{cleanup();reject(error);}});
    abort.signal.addEventListener('abort',cancel,{once:true});
    renderer.postMessage({kind,id,z,x,y,selection,...(packet?{packet}:{}),...(coordinate?{coordinate}:{})});
  });return data;
}
export async function inspectSavedRockTypes(coordinate:[number,number]):Promise<MapLayerInspection>{
  const z=15,n=2**z,x=Math.floor((coordinate[0]+180)/360*n),y=Math.floor((1-Math.asinh(Math.tan(coordinate[1]*Math.PI/180))/Math.PI)/2*n);
  RockTypeTileCoordinateSchema.parse({z,x,y});
  const data=await runWorker('offline','inspect',z,x,y,[],new AbortController(),undefined,coordinate);
  return MapLayerInspectionSchema.parse(JSON.parse(new TextDecoder().decode(data)));
}
/** Inspect the same cached unit dictionary used to draw the tile, never a different-scale query. */
export async function inspectRockTypes(coordinate:[number,number],revision?:string):Promise<MapLayerInspection>{
  const z=15,n=2**z,x=Math.floor((coordinate[0]+180)/360*n),y=Math.floor((1-Math.asinh(Math.tan(coordinate[1]*Math.PI/180))/Math.PI)/2*n);
  const packet=await loadPacket(z,x,y,revision),bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(packet.indexPng),c=>c.charCodeAt(0))],{type:'image/png'}),{premultiplyAlpha:'none',colorSpaceConversion:'none'});
  let units:RockTypeTileV1['dictionary'][number]['units']=[],types:string[]=[];
  try{
    const canvas=document.createElement('canvas');canvas.width=256;canvas.height=256;const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)throw Error('Geology inspection canvas unavailable');
    ctx.drawImage(bitmap,0,0);const px=Math.floor(((coordinate[0]+180)/360*n-x)*256),py=Math.floor(((1-Math.asinh(Math.tan(coordinate[1]*Math.PI/180))/Math.PI)/2*n-y)*256);
    const pixel=ctx.getImageData(px,py,1,1).data,entry=packet.dictionary[pixel[0]!+pixel[1]!*256-1];units=entry?.units??[];types=entry?.typeIds??[];
  }finally{bitmap.close();}
  return {layerId:'lneg-rock-types',revision:'1',samples:[{coordinate,status:units.length?'COMPLETE':'UNAVAILABLE',value:null,
    retrievedAt:packet.observedAt,note:units.length?(units.map(unit=>`${unit.name} · 1:${unit.scale.toLocaleString()} · ${unit.lithology??'Unspecified lithology'} (${unit.collectionId}/${unit.featureId})`).join('; ').slice(0,850)+` · ${types.join(', ')} · source ${packet.sourceDigest.slice(0,12)}`).slice(0,1000):'No mapped unit here'}]};
}
