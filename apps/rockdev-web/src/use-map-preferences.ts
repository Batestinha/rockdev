import {useEffect,useMemo,useState,useCallback} from 'react';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {DEFAULT_ROCKDEV_POI_CATEGORIES,type RockdevPoiCategory} from '@topomare/rockdev-contracts';
import {MapPreferenceQueue} from './map-preferences.js';
import {discardResponseBody} from './http-response.js';

export function useMapPreferences(actorId:string|undefined,online:boolean){
  const queue=useMemo(()=>{try{return actorId?new MapPreferenceQueue(actorId,localStorage):undefined;}catch{return undefined;}},[actorId]);
  const [revision,refresh]=useState(0),[error,setError]=useState<string>();
  const [retry,retrySync]=useState(0);
  const categories=useMemo(()=>{try{return queue?.categories()??[...DEFAULT_ROCKDEV_POI_CATEGORIES];}catch{return [...DEFAULT_ROCKDEV_POI_CATEGORIES];}},[queue,revision]);
  useEffect(()=>{setError(undefined);},[queue]);
  useEffect(()=>{
    if(!queue)return;const abort=new AbortController();let running=false;
    const sync=async()=>{
      if(!online||running||abort.signal.aborted)return;running=true;
      try{
        for(const command of queue.pending()){
          const response=await apiRequest('/v4/rockdev/map-preferences',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(command),signal:abort.signal});
          if(!response.ok){await discardResponseBody(response);throw Error(`Map preference synchronization failed (${response.status})`);}
          const value=await response.json();abort.signal.throwIfAborted();queue.accept(value,command.mutationId);
        }
        const response=await apiRequest('/v4/rockdev/map-preferences',{signal:abort.signal});
        if(!response.ok){await discardResponseBody(response);throw Error(`Map preferences unavailable (${response.status})`);}
        const value=await response.json();abort.signal.throwIfAborted();queue.accept(value);setError(undefined);refresh(value=>value+1);
      }catch(error){if(!abort.signal.aborted)setError(error instanceof Error?error.message:'Map preference synchronization failed');}
      finally{running=false;}
    };
    const reload=()=>{refresh(value=>value+1);void sync();};
    void sync();window.addEventListener('focus',reload);window.addEventListener('online',reload);window.addEventListener('storage',reload);
    return()=>{abort.abort();window.removeEventListener('focus',reload);window.removeEventListener('online',reload);window.removeEventListener('storage',reload);};
  },[queue,online,retry]);
  const change=useCallback((category:RockdevPoiCategory,enabled:boolean)=>{
    try{if(!queue)throw Error('Sign in to save map preferences');queue.change(category,enabled);refresh(value=>value+1);retrySync(value=>value+1);setError(undefined);}
    catch(error){setError(error instanceof Error?error.message:'Map preferences could not be saved');}
  },[queue]);
  return {categories,change,error};
}
