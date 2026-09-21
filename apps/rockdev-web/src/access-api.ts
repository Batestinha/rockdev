import {
  CharacteristicPatchResponseSchema,
  CharacteristicPatchSchema,
  RockdevAccessMutationResponseSchema,
  RockdevAccessPlaceQuerySchema,
  RockdevAccessPlaceResponseSchema,
  RockdevAccessRetireRequestSchema,
  RockdevApproachRouteCreateRequestSchema,
  RockdevApproachRouteUpdateRequestSchema,
  RockdevParkingCreateRequestSchema,
  RockdevParkingUpdateRequestSchema,
  RockdevSectorAccessPointCreateRequestSchema,
  RockdevSectorAccessPointUpdateRequestSchema,
  UuidSchema,
} from "@topomare/rockdev-contracts";
import {apiRequest} from "@topomare/rockdev-web-ui";
import type {z} from "zod";

async function json(response:Response,maximumBytes=4_194_304):Promise<unknown>{
  const reader=response.body?.getReader();
  if(!reader)throw new Error("The access response is empty");
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let bytes=0,text="";
  try{
    for(;;){
      const part=await reader.read();
      if(part.done)break;
      bytes+=part.value.byteLength;
      if(bytes>maximumBytes)throw new Error("The access response exceeds its size limit");
      text+=decoder.decode(part.value,{stream:true});
    }
    text+=decoder.decode();
  }finally{
    await reader.cancel().catch(()=>undefined);
    reader.releaseLock();
  }
  return JSON.parse(text) as unknown;
}

async function request(path:string,init:RequestInit={}):Promise<Response>{
  const timeout=AbortSignal.timeout(30_000);
  const response=await apiRequest(path,{...init,cache:"no-store",redirect:"error",
    signal:init.signal?AbortSignal.any([init.signal,timeout]):timeout});
  if(response.ok)return response;
  let message=`Access request failed (${response.status})`;
  try{
    const body=await json(response,16_384) as {message?:unknown;error?:unknown};
    if(typeof body.message==="string"&&body.message)message=body.message;
    else if(typeof body.error==="string"&&body.error)message=body.error;
  }catch{/* Preserve the bounded HTTP error. */}
  const error=new Error(message) as Error&{status?:number};
  error.status=response.status;
  throw error;
}

async function mutation(path:string,method:"POST"|"PATCH"|"DELETE",body:unknown){
  return request(path,{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
}

export async function loadPlaceAccess(placeId:string,signal?:AbortSignal,input:unknown={}){
  UuidSchema.parse(placeId);
  const query=RockdevAccessPlaceQuerySchema.parse(input);
  const parameters=new URLSearchParams({characteristicFilters:JSON.stringify(query.characteristicFilters)});
  const response=await request(`/v1/rockdev/places/${encodeURIComponent(placeId)}/access?${parameters}`,signal?{signal}:{});
  const result=RockdevAccessPlaceResponseSchema.parse(await json(response,16*1_048_576));
  if(result.placeId!==placeId)throw new Error("Access response belongs to a different place");
  return result;
}

export async function createParking(input:z.input<typeof RockdevParkingCreateRequestSchema>){
  const body=RockdevParkingCreateRequestSchema.parse(input);
  return RockdevAccessMutationResponseSchema.parse(await json(await mutation("/v1/rockdev/access/parkings","POST",body)));
}

export async function updateParking(parkingId:string,input:z.input<typeof RockdevParkingUpdateRequestSchema>){
  UuidSchema.parse(parkingId);const body=RockdevParkingUpdateRequestSchema.parse(input);
  return RockdevAccessMutationResponseSchema.parse(await json(await mutation(`/v1/rockdev/access/parkings/${encodeURIComponent(parkingId)}`,"PATCH",body)));
}

export async function createSectorAccessPoint(input:z.input<typeof RockdevSectorAccessPointCreateRequestSchema>){
  const body=RockdevSectorAccessPointCreateRequestSchema.parse(input);
  return RockdevAccessMutationResponseSchema.parse(await json(await mutation("/v1/rockdev/access/sector-points","POST",body)));
}

export async function updateSectorAccessPoint(accessPointId:string,input:z.input<typeof RockdevSectorAccessPointUpdateRequestSchema>){
  UuidSchema.parse(accessPointId);const body=RockdevSectorAccessPointUpdateRequestSchema.parse(input);
  return RockdevAccessMutationResponseSchema.parse(await json(await mutation(`/v1/rockdev/access/sector-points/${encodeURIComponent(accessPointId)}`,"PATCH",body)));
}

export async function createApproachRoute(input:z.input<typeof RockdevApproachRouteCreateRequestSchema>){
  const body=RockdevApproachRouteCreateRequestSchema.parse(input);
  return RockdevAccessMutationResponseSchema.parse(await json(await mutation("/v1/rockdev/access/routes","POST",body)));
}

export async function updateApproachRoute(routeId:string,input:z.input<typeof RockdevApproachRouteUpdateRequestSchema>){
  UuidSchema.parse(routeId);const body=RockdevApproachRouteUpdateRequestSchema.parse(input);
  return RockdevAccessMutationResponseSchema.parse(await json(await mutation(`/v1/rockdev/access/routes/${encodeURIComponent(routeId)}`,"PATCH",body)));
}

export async function retireAccessResource(kind:"parkings"|"sector-points"|"routes",resourceId:string,
  input:z.input<typeof RockdevAccessRetireRequestSchema>){
  UuidSchema.parse(resourceId);const body=RockdevAccessRetireRequestSchema.parse(input);
  return RockdevAccessMutationResponseSchema.parse(await json(await mutation(`/v1/rockdev/access/${kind}/${encodeURIComponent(resourceId)}`,"DELETE",body)));
}

export async function patchPlaceCharacteristics(placeId:string,input:z.input<typeof CharacteristicPatchSchema>){
  UuidSchema.parse(placeId);const body=CharacteristicPatchSchema.parse(input);
  return CharacteristicPatchResponseSchema.parse(await json(await mutation(`/v5/rockdev/places/${encodeURIComponent(placeId)}/characteristics`,"PATCH",body)));
}
