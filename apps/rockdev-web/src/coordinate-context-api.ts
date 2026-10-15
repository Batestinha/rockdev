import {apiRequest} from '@topomare/rockdev-web-ui';
import {IcnfOverlayCatalogSchema,IcnfIdentifyResponseSchema,LandContextResponseSchema,CadastralContextSchema,LandDatasetStatusV2Schema} from '@topomare/rockdev-contracts';
export async function coordinateRequest(path:string,body?:unknown,signal?:AbortSignal,version:1|2=1){
  const response=await apiRequest(`/v${version}/rockdev/`+path,{...(signal?{signal}:{}),...(body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
  if(!response.ok)throw Error('Coordinate details unavailable');return response.json();
}
export const loadIcnfCatalog=async(signal?:AbortSignal)=>IcnfOverlayCatalogSchema.parse(await coordinateRequest('icnf-overlay',undefined,signal));
export const loadIcnfContext=async(body:unknown,signal?:AbortSignal)=>IcnfIdentifyResponseSchema.parse(await coordinateRequest('icnf-overlay/identify',body,signal));
export const loadLandContext=async(body:unknown,signal?:AbortSignal)=>LandContextResponseSchema.parse(await coordinateRequest('land-context',body,signal));
export const loadCadastralContext=async(body:unknown,signal?:AbortSignal)=>CadastralContextSchema.parse(await coordinateRequest('cadastral-context',body,signal));
export const loadLandDatasets=async(signal?:AbortSignal)=>LandDatasetStatusV2Schema.parse(await coordinateRequest('land-datasets',undefined,signal,2));
