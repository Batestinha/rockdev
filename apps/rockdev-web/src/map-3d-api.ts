import {useEffect,useState} from 'react';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {Map3DConfigurationSchema,Map3DDevelopmentBindingSchema,Map3DStartResponseSchema,type Map3DConfiguration,type Map3DStartRequest} from '@topomare/rockdev-contracts';
import {PROVIDER_ACCOUNTS_CHANGED} from './provider-accounts-api.js';
export const MAP_3D_BUDGET_CHANGED='rockdev-map-3d-budget-changed';
export class Map3DRequestError extends Error {
  constructor(readonly code:string){super(code==='budget_unverified'?'Verify this provider’s monthly usage in Administration → Accounts before starting 3D.':
    code==='budget_limit'?'This provider’s available 3D budget is exhausted.':
    code==='admission_already_dispatched'?'This start was already spent. A lost response cannot be retried for free.':
    code==='development_session_invalid'?'The explicit development session is invalid or expired.':
    code==='provider_quota_exceeded'?'The 3D tile provider’s daily quota is used up (Cesium’s shared Google tiles reset daily).':
    'The 3D provider could not start this view. Your map position is retained.');}
}
export async function map3DRequest(path:string,body?:unknown,signal?:AbortSignal):Promise<unknown>{
  try{
    const response=await apiRequest('/v2/rockdev/maps/3d/'+path,{method:body===undefined?'GET':'POST',
      cache:'no-store',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000),
      headers:{'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const reader=response.body?.getReader();let length=0;const parts:Uint8Array[]=[];
    if(reader)try{for(;;){const part=await reader.read();if(part.done)break;length+=part.value.length;
      if(length>5*1024*1024)throw new Error('response_limit');parts.push(part.value);}}
    finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
    const bytes=new Uint8Array(length);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}
    const value=length?JSON.parse(new TextDecoder().decode(bytes)):undefined;
    if(!response.ok)throw new Map3DRequestError(typeof value?.error==='string'?value.error:'unavailable');
    return value;
  }catch(error){throw error instanceof Map3DRequestError?error:new Map3DRequestError('unavailable');}
}
export async function startMap3D(input:Map3DStartRequest,signal?:AbortSignal){
  try{return Map3DStartResponseSchema.parse(await map3DRequest('starts',input,signal));}
  catch(error){throw error instanceof Map3DRequestError?error:new Map3DRequestError('unavailable');}
  finally{window.dispatchEvent(new Event(MAP_3D_BUDGET_CHANGED));}
}
export function useMap3DConfiguration(){
  const [value,setValue]=useState<Map3DConfiguration>(),[error,setError]=useState<string>();
  useEffect(()=>{
    let disposed=false,running=false,revision=0,pending=false;
    const controller=new AbortController();
    const refresh=async()=>{
      if(disposed||document.hidden)return;
      const issued=++revision;
      if(running){pending=true;return;}running=true;pending=false;
      const binding=developmentBinding(),query=binding?'?'+new URLSearchParams(binding).toString():'';
      try{const next=Map3DConfigurationSchema.parse(await map3DRequest('configuration'+query,undefined,controller.signal));
        // A start, rotation or grant change arriving during a read invalidates
        // that read. Queue a replacement instead of dropping the event.
        if(!disposed&&issued===revision){setValue(old=>JSON.stringify(old)===JSON.stringify(next)?old:next);setError(undefined);}}
      catch{if(!disposed&&issued===revision)setError('3D configuration is unavailable. Existing maps can remain open.');}
      finally{running=false;if(pending&&!disposed)void refresh();}};
    void refresh();const timer=setInterval(()=>void refresh(),15000);
    const events=['focus',PROVIDER_ACCOUNTS_CHANGED,MAP_3D_BUDGET_CHANGED];
    events.forEach(event=>window.addEventListener(event,refresh));document.addEventListener('visibilitychange',refresh);
    return()=>{disposed=true;controller.abort();clearInterval(timer);events.forEach(event=>window.removeEventListener(event,refresh));document.removeEventListener('visibilitychange',refresh);};
  },[]);
  return {value,error};
}
/** Merely providing these ids never grants a bypass. The API verifies the
 * admin-issued session, current Platform subject, credential kind and cap. */
export function map3DSession():{sessionId:string;developmentSessionId?:string}{
  return developmentBinding()??{sessionId:crypto.randomUUID()};
}
export function developmentBinding(){
  try{const raw=sessionStorage.getItem('rockdev-map-development-session');if(raw){const parsed=JSON.parse(raw);
    return Map3DDevelopmentBindingSchema.parse(parsed);}}
  catch{/* Normal browsing remains daily-budgeted. */}
}
