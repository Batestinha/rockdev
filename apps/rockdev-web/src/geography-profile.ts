import {useEffect,useState} from 'react';
import {PublicGeographySchema,type PublicGeography} from '@topomare/rockdev-contracts';
const storageKey='rockdev-geography-profile-v1';
export function savedGeographyProfile():PublicGeography|undefined{
  try{const parsed=PublicGeographySchema.safeParse(JSON.parse(localStorage.getItem(storageKey)??'null'));return parsed.success?parsed.data:undefined;}catch{return undefined;}
}
let pending:Promise<PublicGeography>|undefined;
async function load(){
  const response=await fetch('/api/v1/rockdev/geography',{credentials:'same-origin',signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('Map coverage is unavailable');
  const profile=PublicGeographySchema.parse(await response.json());
  try{localStorage.setItem(storageKey,JSON.stringify(profile));}catch{/* Offline persistence is optional. */}
  return profile;
}
export function useGeographyProfile(){
  const [profile,setProfile]=useState<PublicGeography|undefined>(()=>navigator.onLine?undefined:savedGeographyProfile()),[error,setError]=useState<string>();
  useEffect(()=>{let active=true;
    if(!navigator.onLine){if(!profile)setError('Connect once to load map coverage');return;}
    pending??=load().finally(()=>{pending=undefined;});
    void pending.then(p=>{if(active)setProfile(p);}).catch(()=>{if(active){const saved=savedGeographyProfile();if(saved)setProfile(saved);else setError('Map coverage is unavailable');}});
    return()=>{active=false;};
  },[]);return {profile,error};
}
