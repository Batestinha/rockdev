import {DiscoveryNativeRunSchema} from './rockdev-discovery.js';

/** Decode retained evidence only after its original bytes/hash were verified. */
export function currentDiscoveryKind(kind:string){return kind==='LOW_CLIFF'?'BOULDER':kind;}
export function attachedBoulderConfiguration(value:Record<string,unknown>){
  const result:Record<string,unknown>={};
  for(const bound of ['minimum','maximum']){
    const current=bound+'AttachedBoulderHeightMetres',historical=bound+'LowCliffHeightMetres';
    if(value[current]!==undefined&&value[historical]!==undefined&&value[current]!==value[historical])
      throw Error('Conflicting retained boulder height bounds');
    const limit=value[current]??value[historical];
    if(limit!==undefined)result[current]=limit;
  }
  return result;
}
export function readRetainedDiscoveryRun(raw:unknown){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return DiscoveryNativeRunSchema.parse(raw);
  const value=raw as Record<string,unknown>;
  return DiscoveryNativeRunSchema.parse({...value,candidates:Array.isArray(value.candidates)?value.candidates.map(candidate=>
    candidate&&typeof candidate==='object'?{...candidate,kind:currentDiscoveryKind(candidate.kind)}:candidate):value.candidates});
}
