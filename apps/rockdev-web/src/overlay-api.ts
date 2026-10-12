import {apiRequest} from '@topomare/rockdev-web-ui';
import {OverlayCatalogSchema,OverlayFeatureListSchema,OverlayObjectDetailSchema,OverlayObjectPreviewSchema,
  type OverlayObjectRef} from '@topomare/rockdev-contracts';
export async function overlayRequest(path:string,body?:unknown,signal?:AbortSignal){
  const response=await apiRequest('/v1/rockdev/overlays'+path,{...(signal?{signal}:{}),
    ...(body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
  const value:unknown=await response.json().catch(()=>null);
  if(!response.ok)throw Error(value&&typeof value==='object'&&'message' in value?String(value.message):'Map layer request failed');
  return value;
}
export const loadOverlayCatalog=async(signal?:AbortSignal)=>OverlayCatalogSchema.parse(await overlayRequest('',undefined,signal));
export const searchOverlayObjects=async(query:Record<string,string>,signal?:AbortSignal)=>
  OverlayFeatureListSchema.parse(await overlayRequest('/features?'+new URLSearchParams(query),undefined,signal));
export const identifyOverlayObjects=async(body:unknown,signal?:AbortSignal)=>OverlayFeatureListSchema.parse(await overlayRequest('/identify',body,signal));
export const loadOverlayObject=async(ref:OverlayObjectRef,signal?:AbortSignal)=>OverlayObjectDetailSchema.parse(await overlayRequest('/object',ref,signal));
export const previewOverlayObjects=async(body:unknown,signal?:AbortSignal)=>OverlayObjectPreviewSchema.parse(await overlayRequest('/preview',body,signal));
