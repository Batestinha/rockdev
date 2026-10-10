import {Cesium3DConfigurationSchema,Cesium3DAttemptSchema,Google3DLoadAllowanceSchema,
  type Cesium3DConfiguration,type Google3DLoadAllowance,
  type Cesium3DStartRequest,type Cesium3DTestRequest,type Cesium3DObservation} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {useEffect,useState} from 'react';
import {PROVIDER_ACCOUNTS_CHANGED} from './provider-accounts-api.js';
export const CESIUM_3D_ALLOWANCE_DENIED='rockdev-cesium-3d-allowance-denied';
const unavailable='Cesium 3D configuration is unavailable. Continue in 2D.';
/** Only deliberately authored messages may reach the UI; parser/fetch errors
 * can contain a delegated credential-bearing URL. */
export class Cesium3DRequestError extends Error {}
export function cesium3DLimitMessage(allowance:Google3DLoadAllowance):string|undefined{
  return allowance.allowed?undefined:`RockDev’s ${allowance.period==='DAY'?'daily':'monthly'} 3D usage limit has been reached. New 3D views become available ${new Date(allowance.resetsAt).toLocaleString()}. Continue in 2D.`;
}
export function cesium3DUnavailableReason(configuration:Cesium3DConfiguration|undefined,hasAdmittedMap=false){
  if(!configuration)return 'Checking Cesium 3D configuration.';
  if(!configuration.available)return 'No Cesium ion account is enabled. Configure one in Administration → Provider accounts.';
  return hasAdmittedMap?undefined:cesium3DLimitMessage(configuration.allowance);
}
async function unsafeRequest(path:string,body?:unknown,signal?:AbortSignal){
  const response=await apiRequest('/v1/rockdev/maps/cesium-3d/'+path,{
    method:body===undefined?'GET':'POST',cache:'no-store',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000),
    headers:{'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  const reader=response.body?.getReader();let size=0,text='';const decoder=new TextDecoder();
  if(reader)try{for(;;){const part=await reader.read();if(part.done)break;
    size+=part.value.length;if(size>131072)throw new Error('Invalid Cesium 3D response');text+=decoder.decode(part.value,{stream:true});}
    text+=decoder.decode();
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  if(!response.ok){
    let body:Record<string,unknown>={};try{const parsed=JSON.parse(text);if(parsed&&typeof parsed==='object')body=parsed;}catch{/* Fail closed on an invalid error body. */}
    if(response.status===429&&body.error==='cesium_3d_limit_reached'){
      const allowance=Google3DLoadAllowanceSchema.safeParse(body.allowance);
      if(allowance.success&&!allowance.data.allowed){
        if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(CESIUM_3D_ALLOWANCE_DENIED,{detail:allowance.data}));
        throw new Cesium3DRequestError(cesium3DLimitMessage(allowance.data));
      }
    }
    if(response.status===409&&body.error==='cesium_3d_no_available_account')
      throw new Cesium3DRequestError('No remaining Cesium ion account could start this view. This does not establish that its quota is exhausted. Check Provider accounts. Continue in 2D.');
    if(response.status===409&&body.error==='cesium_3d_configuration_changed')
      throw new Cesium3DRequestError('Cesium ion account configuration changed. Wait for it to refresh, then try 3D again.');
    throw new Cesium3DRequestError(unavailable);
  }
  return text?JSON.parse(text):undefined;
}
async function safe<T>(work:()=>Promise<T>):Promise<T>{
  try{return await work();}catch(error){throw error instanceof Cesium3DRequestError?error:new Cesium3DRequestError(unavailable);}
}
export const loadCesium3DConfiguration=()=>safe(async()=>Cesium3DConfigurationSchema.parse(await unsafeRequest('configuration')));
export const startCesium3D=(input:Cesium3DStartRequest,signal?:AbortSignal)=>safe(async()=>Cesium3DAttemptSchema.parse(await unsafeRequest('starts',input,signal)));
export const testCesium3D=(input:Cesium3DTestRequest)=>safe(async()=>Cesium3DAttemptSchema.parse(await unsafeRequest('tests',input)));
export const observeCesium3D=(input:Cesium3DObservation)=>safe(async()=>{await unsafeRequest('observations',input);});

export function useCesium3DConfiguration(){
  const [value,setValue]=useState<Cesium3DConfiguration>();
  const [error,setError]=useState<string>();
  useEffect(()=>{
    let disposed=false,running=false,generation=0;
    const refresh=async()=>{if(document.hidden||running)return;running=true;
      const issued=generation;
      try{const next=await loadCesium3DConfiguration();if(!disposed&&issued===generation){setValue(current=>
        JSON.stringify(current)===JSON.stringify(next)?current:next);setError(undefined);}}
      catch{if(!disposed&&issued===generation)setError('Cesium 3D configuration is unavailable. Continue in 2D.');}
      finally{running=false;}
    };
    const denied=(event:Event)=>{
      const allowance=Google3DLoadAllowanceSchema.safeParse((event as CustomEvent).detail);
      if(!allowance.success||allowance.data.allowed)return;
      // A configuration GET started before this denial must not re-enable 3D.
      generation++;setValue(current=>current?{...current,allowance:allowance.data}:current);
    };
    void refresh();const interval=setInterval(()=>void refresh(),15000);
    window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);
    window.addEventListener(PROVIDER_ACCOUNTS_CHANGED,refresh);
    window.addEventListener(CESIUM_3D_ALLOWANCE_DENIED,denied);
    return()=>{disposed=true;clearInterval(interval);window.removeEventListener('focus',refresh);
      document.removeEventListener('visibilitychange',refresh);window.removeEventListener(PROVIDER_ACCOUNTS_CHANGED,refresh);
      window.removeEventListener(CESIUM_3D_ALLOWANCE_DENIED,denied);};
  },[]);
  return {...value,unavailableReason:(hasAdmittedMap=false)=>error??cesium3DUnavailableReason(value,hasAdmittedMap)};
}
