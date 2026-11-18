import type {RockdevPhotoRecord} from "@topomare/rockdev-contracts";
import {authorizePhotoRead} from "./media-api.js";

const MAX_PROTECTED_PHOTO_BYTES=128*1024*1024;

export interface SavedAreaBounds {west:number;south:number;east:number;north:number}

export function insideSavedArea(point:readonly [number,number],bounds:SavedAreaBounds):boolean{
  return point[0]>=bounds.west&&point[0]<=bounds.east&&point[1]>=bounds.south&&point[1]<=bounds.north;
}

export async function photoSha256(bytes:Uint8Array):Promise<string>{
  const digest=await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes));
  return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
}

export async function boundedPhotoBytes(response:Response):Promise<Uint8Array>{
  const size=Number(response.headers.get("content-length"));
  if(Number.isFinite(size)&&size>MAX_PROTECTED_PHOTO_BYTES)throw new Error("Protected photo exceeds device download limit");
  if(!response.body)throw new Error("Protected photo response has no body");
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];
  let total=0;
  try{
    for(;;){
      const chunk=await reader.read();
      if(chunk.done)break;
      total+=chunk.value.byteLength;
      if(total>MAX_PROTECTED_PHOTO_BYTES)throw new Error("Protected photo exceeds device download limit");
      chunks.push(chunk.value);
    }
  }catch(error){await reader.cancel().catch(()=>undefined);throw error;}
  finally{reader.releaseLock();}
  if(total===0)throw new Error("Protected photo is empty");
  const bytes=new Uint8Array(total);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return bytes;
}

export async function saveVerifiedProtectedPhoto(photo:RockdevPhotoRecord,
  read:(objectId:string)=>Promise<Uint8Array|undefined>,write:(objectId:string,bytes:Uint8Array)=>Promise<void>):Promise<number>{
  const existing=await read(photo.id);
  if(existing&&await photoSha256(existing)===photo.blobSha256)return 0;
  const authorization=await authorizePhotoRead(photo.id);
  if(authorization.sha256!==photo.blobSha256)throw new Error("Protected photo changed after the saved media list was read");
  const response=await fetch(authorization.url,{credentials:"omit",redirect:"error",cache:"no-store"});
  if(!response.ok)throw new Error(`Protected photo download failed (${response.status})`);
  const bytes=await boundedPhotoBytes(response);
  if(await photoSha256(bytes)!==photo.blobSha256)throw new Error("Protected photo failed its integrity check");
  const estimate=await navigator.storage.estimate();
  if(estimate.quota!==undefined&&estimate.usage!==undefined&&estimate.quota-estimate.usage<bytes.byteLength*2)
    throw new Error("There is not enough browser storage for protected photos");
  await write(photo.id,bytes);
  return bytes.byteLength;
}
