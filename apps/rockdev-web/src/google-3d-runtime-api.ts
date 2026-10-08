import {Google3DAvailabilitySchema,Google3DAttemptSchema,Google3DLoadAllowanceSchema,
  type Google3DAvailability,type Google3DLoadAllowance,
  type Google3DStartRequest,type Google3DTestRequest,type Google3DObservation} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {useEffect,useState} from 'react';
import {PROVIDER_ACCOUNTS_CHANGED} from './provider-accounts-api.js';
export const GOOGLE_3D_ALLOWANCE_DENIED='rockdev-google-3d-allowance-denied';
export function google3DLimitMessage(allowance:Google3DLoadAllowance):string|undefined{
  return allowance.allowed?undefined:`RockDev’s ${allowance.period==='DAY'?'daily':'monthly'} 3D usage limit has been reached. New 3D views become available ${new Date(allowance.resetsAt).toLocaleString()}. Continue in 2D.`;
}
export function google3DUnavailableReason(configuration:Google3DAvailability|undefined,hasAdmittedMap=false){
  if(!configuration)return 'Checking Google 3D configuration.';
  if(!configuration.available)return 'No Google account is enabled. Configure one in Administration → Provider accounts.';
  return hasAdmittedMap?undefined:google3DLimitMessage(configuration.allowance);
}
async function request(path:string,body?:unknown){
  const response=await apiRequest('/v1/rockdev/maps/google-3d/'+path,{
    method:body===undefined?'GET':'POST',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000),
    headers:{'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  const reader=response.body?.getReader();let size=0,text='';const decoder=new TextDecoder();
  if(reader)try{for(;;){const part=await reader.read();if(part.done)break;
    size+=part.value.length;if(size>16384)throw new Error('Invalid Google 3D response');text+=decoder.decode(part.value,{stream:true});}
    text+=decoder.decode();
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  if(!response.ok){
    let body:Record<string,unknown>={};try{const parsed=JSON.parse(text);if(parsed&&typeof parsed==='object')body=parsed;}catch{/* Fail closed on an invalid error body. */}
    if(response.status===429&&body.error==='google_3d_limit_reached'){
      const allowance=Google3DLoadAllowanceSchema.safeParse(body.allowance);
      if(allowance.success&&!allowance.data.allowed){
        if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(GOOGLE_3D_ALLOWANCE_DENIED,{detail:allowance.data}));
        throw new Error(google3DLimitMessage(allowance.data));
      }
    }
    if(response.status===409&&body.error==='google_3d_no_available_account')
      throw new Error('No remaining Google account could start this view. This does not establish that its quota is exhausted. Check Provider accounts. Continue in 2D.');
    if(response.status===409&&body.error==='google_3d_configuration_changed')
      throw new Error('Google account configuration changed. Wait for it to refresh, then try 3D again.');
    throw new Error('Google 3D configuration is unavailable. Continue in 2D.');
  }
  return text?JSON.parse(text):undefined;
}
export const loadGoogle3DConfiguration=async()=>Google3DAvailabilitySchema.parse(await request('configuration?version=2'));
export const startGoogle3D=async(input:Google3DStartRequest)=>Google3DAttemptSchema.parse(await request('starts',input));
export const testGoogle3D=async(input:Google3DTestRequest)=>Google3DAttemptSchema.parse(await request('tests',input));
export const observeGoogle3D=async(input:Google3DObservation)=>{await request('observations',input);};

export function useGoogle3DConfiguration(){
  const [value,setValue]=useState<Google3DAvailability>();
  const [error,setError]=useState<string>();
  useEffect(()=>{
    let disposed=false,running=false,generation=0;
    const refresh=async()=>{if(document.hidden||running)return;running=true;
      const issued=generation;
      try{const next=await loadGoogle3DConfiguration();if(!disposed&&issued===generation){setValue(current=>
        JSON.stringify(current)===JSON.stringify(next)?current:next);setError(undefined);}}
      catch{if(!disposed&&issued===generation)setError('Google 3D configuration is unavailable. Continue in 2D.');}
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
    window.addEventListener(GOOGLE_3D_ALLOWANCE_DENIED,denied);
    return()=>{disposed=true;clearInterval(interval);window.removeEventListener('focus',refresh);
      document.removeEventListener('visibilitychange',refresh);window.removeEventListener(PROVIDER_ACCOUNTS_CHANGED,refresh);
      window.removeEventListener(GOOGLE_3D_ALLOWANCE_DENIED,denied);};
  },[]);
  return {...value,unavailableReason:(hasAdmittedMap=false)=>error??google3DUnavailableReason(value,hasAdmittedMap)};
}
