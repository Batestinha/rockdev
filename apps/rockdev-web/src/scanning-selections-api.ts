import {apiRequest} from '@topomare/rockdev-web-ui';
import {ScanningSelectionListSchema,ScanningSelectionMutationResponseSchema,ScanningSourceFeatureListSchema,
  ScanningSourceListSchema,type ScanningSelectionCommand} from '@topomare/rockdev-contracts';

async function request(path:string,body?:unknown,signal?:AbortSignal){
  const response=await apiRequest(path,{...(signal?{signal}:{}),...(body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
  const result:unknown=await response.json().catch(()=>null);
  if(!response.ok){const message=result&&typeof result==='object'&&'message' in result?String(result.message):`Scanning request failed (${response.status})`;throw Error(message);}
  return result;
}
export const loadScanningSelections=async(signal?:AbortSignal)=>ScanningSelectionListSchema.parse(
  await (async()=>{
    const items:ReturnType<typeof ScanningSelectionListSchema.parse>['items']=[];
    let cursor:string|undefined,queueGeneration:number|undefined,queuePaused:boolean|undefined;
    do{
      const page=ScanningSelectionListSchema.parse(await request(`/v2/rockdev/scanning/selections?${new URLSearchParams({
        limit:'200',...(cursor?{cursor}:{})})}`,undefined,signal));
      if(queueGeneration!==undefined&&(queueGeneration!==page.queueGeneration||queuePaused!==page.queuePaused))
        throw Error('The manual selection queue changed while it was loading. Refresh to see the current order.');
      queueGeneration=page.queueGeneration;queuePaused=page.queuePaused;items.push(...page.items);cursor=page.nextCursor??undefined;
    }while(cursor);
    return {schemaVersion:2 as const,queueGeneration:queueGeneration??0,queuePaused:queuePaused??false,items,nextCursor:null};
  })());
export const commandScanningSelection=async(command:ScanningSelectionCommand)=>ScanningSelectionMutationResponseSchema.parse(
  await request('/v2/rockdev/scanning/selections',command));
export const orderScanningSelections=(expectedGeneration:number,selectionIds:string[])=>request('/v2/rockdev/scanning/selections/order',{
  requestId:crypto.randomUUID(),expectedGeneration,selectionIds});
export const controlScanningSelectionQueue=(expectedGeneration:number,paused:boolean)=>request('/v2/rockdev/scanning/selections/control',{
  requestId:crypto.randomUUID(),expectedGeneration,paused});
export const loadScanningSources=async(signal?:AbortSignal)=>ScanningSourceListSchema.parse(
  await request('/v2/rockdev/scanning/sources',undefined,signal));
export const loadScanningSourceFeatures=async(snapshotId:string,signal?:AbortSignal)=>{
  const items:ReturnType<typeof ScanningSourceFeatureListSchema.parse>['items']=[];let cursor:string|undefined,snapshot:ReturnType<typeof ScanningSourceFeatureListSchema.parse>['snapshot']|undefined;
  do{
    const page=ScanningSourceFeatureListSchema.parse(await request(`/v2/rockdev/scanning/source-features?${new URLSearchParams({
      snapshotId,limit:'500',...(cursor?{cursor}:{})})}`,undefined,signal));
    snapshot=page.snapshot;items.push(...page.items);cursor=page.nextCursor??undefined;
  }while(cursor);
  if(!snapshot)throw Error('Source snapshot is unavailable');
  return {schemaVersion:1 as const,snapshot,items,nextCursor:null};
};
export const configureScanningSource=(body:unknown)=>request('/v2/rockdev/scanning/sources',body);
export const requestScanningSourceRefresh=(body:unknown)=>request('/v2/rockdev/scanning/sources/refresh',body);
export const completeScanningSourceRefresh=(body:unknown)=>request('/v2/rockdev/scanning/sources/refresh/complete',body);
export const failScanningSourceRefresh=(body:unknown)=>request('/v2/rockdev/scanning/sources/refresh/fail',body);
