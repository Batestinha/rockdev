import type {Map3DProviderPreference} from './map-renderer-policy.js';
const key=(actorId:string)=>'rockdev-map-provider-session-v1:'+actorId;
export function readMapProviderPreference(storage:Pick<Storage,'getItem'>|undefined,actorId:string|undefined):Map3DProviderPreference {
  try{const value=actorId?storage?.getItem(key(actorId)):undefined;
    if(value==='cesium-ion'||value==='google-maps')return value;
  }catch{/* Optional tab-local preference, never authority to bypass a budget. */}
  return 'automatic';
}
export function writeMapProviderPreference(storage:Pick<Storage,'setItem'>|undefined,actorId:string|undefined,value:Map3DProviderPreference){
  try{if(actorId)storage?.setItem(key(actorId),value);}catch{/* In-memory selection still works. */}
}
