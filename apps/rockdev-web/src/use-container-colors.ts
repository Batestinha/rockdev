import {useCallback,useEffect,useRef,useState} from 'react';
import {DEFAULT_CONTAINER_BOUNDARY_COLORS,RockdevMapAppearanceV1Schema,
  type RockdevMapAppearanceV1,type RockdevMapAppearanceUpdateV1} from '@topomare/rockdev-contracts';
import {loadSharedMapAppearance,updateSharedMapAppearance} from './place-api.js';

export const CONTAINER_COLORS_CACHE_KEY='rockdev.shared-map-appearance.v1';
export function readContainerColorsCache(storage:Pick<Storage,'getItem'>|undefined):RockdevMapAppearanceV1|undefined {
  try{return RockdevMapAppearanceV1Schema.parse(JSON.parse(storage?.getItem(CONTAINER_COLORS_CACHE_KEY)??'null'));}catch{return undefined;}
}
function browserStorage(){try{return window.localStorage;}catch{return undefined;}}
export function useContainerColors(online:boolean){
  const [policy,setPolicy]=useState(()=>readContainerColorsCache(browserStorage()));
  const current=useRef(policy),request=useRef<AbortController|undefined>(undefined),saving=useRef(false);
  const [loading,setLoading]=useState(false),[error,setError]=useState<string>();
  const accept=useCallback((result:RockdevMapAppearanceV1)=>{
    // A slow read or retry receipt must never roll back a newer observed setting.
    if(current.current&&result.revision<current.current.revision)return;
    if(current.current?.revision!==result.revision){current.current=result;setPolicy(result);}
    try{browserStorage()?.setItem(CONTAINER_COLORS_CACHE_KEY,JSON.stringify(result));}catch{/* Cache is optional. */}
  },[]);
  const refresh=useCallback(async()=>{
    if(!online||saving.current)return;
    request.current?.abort();const abort=new AbortController();request.current=abort;setLoading(true);
    try{const result=await loadSharedMapAppearance(abort.signal);if(!abort.signal.aborted){accept(result);setError(undefined);}}
    catch(error){if(!abort.signal.aborted)setError(error instanceof Error?error.message:'Container colors could not load');}
    finally{if(!abort.signal.aborted)setLoading(false);}
  },[online,accept]);
  useEffect(()=>{
    void refresh();
    const visible=()=>{if(document.visibilityState==='visible')void refresh();};
    const timer=window.setInterval(visible,60_000);
    window.addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
    return()=>{request.current?.abort();window.clearInterval(timer);window.removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);};
  },[refresh]);
  const save=useCallback(async(input:RockdevMapAppearanceUpdateV1)=>{
    if(!online)throw new Error('Connect to change shared container colors.');
    if(saving.current)throw new Error('A color change is already being saved.');
    request.current?.abort();saving.current=true;setLoading(true);
    try{const result=await updateSharedMapAppearance(input);accept(result);setError(undefined);return result;}
    finally{saving.current=false;setLoading(false);}
  },[online,accept]);
  return {policy,colors:policy?.containerColors??DEFAULT_CONTAINER_BOUNDARY_COLORS,loading,error,refresh,save};
}
