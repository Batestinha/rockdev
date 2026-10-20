import {apiRequest} from '@topomare/rockdev-web-ui';
import {ScanningPlanStatusSchema,ScanningPlanSchema,ScanningNotificationsSchema,ScanningCellPreviewSchema} from '@topomare/rockdev-contracts';

export async function scanningRequest(path:string,body?:unknown,signal?:AbortSignal):Promise<unknown>{
  const response=await apiRequest(path,{...(signal?{signal}:{}),...(body===undefined?{}:{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  })});
  const result:unknown=await response.json().catch(()=>{if(response.ok)throw Error('The scanning response could not be read');return null;});
  if(!response.ok){
    const message=typeof result==='object'&&result!==null&&'message' in result?String(result.message):'Scanning request failed; refresh and try again.';
    throw Error(message);
  }
  return result;
}
export const loadScanningPlan=async(revision?:number,signal?:AbortSignal)=>ScanningPlanStatusSchema.parse(
  await scanningRequest('/v1/rockdev/scanning-plan?manualDetails=editable'+(revision?`&previewRevision=${revision}`:''),undefined,signal));
export const loadScanningSeed=async()=>ScanningPlanSchema.parse(await scanningRequest('/v1/rockdev/scanning-plan/seed'));
export const loadScanningNotifications=async(before?:number,signal?:AbortSignal)=>ScanningNotificationsSchema.parse(
  await scanningRequest('/v1/rockdev/notifications'+(before?`?before=${before}`:''),undefined,signal));
export const loadScanningCells=async(revision:number,bounds:{west:number;south:number;east:number;north:number},signal?:AbortSignal)=>
  ScanningCellPreviewSchema.parse(await scanningRequest('/v1/rockdev/scanning-plan/cells?'+new URLSearchParams({
    revision:String(revision),west:String(bounds.west),south:String(bounds.south),east:String(bounds.east),north:String(bounds.north),
  }),undefined,signal));
