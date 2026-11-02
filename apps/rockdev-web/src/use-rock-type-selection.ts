import {useEffect,useMemo,useState} from 'react';
import {ROCK_TYPE_LEAVES,ROCK_TYPE_TAXONOMY_VERSION,RockTypeSelectionSchema} from '@topomare/rockdev-contracts';
// These toggles now filter the geological map, where everything on is the complete map.
const key='rockdev-rock-type-selection-v2';
export function useRockTypeSelection(){
  const [selection,setSelection]=useState<string[]>(()=>{
    try{const stored=JSON.parse(localStorage.getItem(key)??'null');
      if(stored?.taxonomyVersion===ROCK_TYPE_TAXONOMY_VERSION)return RockTypeSelectionSchema.parse(stored.selection);
    }catch{/* Start from the qualified taxonomy if storage is absent or invalid. */}
    return ROCK_TYPE_LEAVES.map(leaf=>leaf.id);
  });
  useEffect(()=>{try{localStorage.setItem(key,JSON.stringify({taxonomyVersion:ROCK_TYPE_TAXONOMY_VERSION,selection}));}catch{/* Storage can be unavailable. */}},[selection]);
  return useMemo(()=>({selection,setSelection}),[selection]);
}
