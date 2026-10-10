import {useEffect,useMemo,useState} from 'react';
import {DEFAULT_ROCK_TYPE_SELECTION,ROCK_TYPE_TAXONOMY_VERSION,RockTypeSelectionSchema} from '@topomare/rockdev-contracts';
const key='rockdev-rock-type-selection-v1';
export function useRockTypeSelection(){
  const [selection,setSelection]=useState<string[]>(()=>{
    try{const stored=JSON.parse(localStorage.getItem(key)??'null');
      if(stored?.taxonomyVersion===ROCK_TYPE_TAXONOMY_VERSION)return RockTypeSelectionSchema.parse(stored.selection);
    }catch{/* Start from the qualified taxonomy if storage is absent or invalid. */}
    return [...DEFAULT_ROCK_TYPE_SELECTION];
  });
  useEffect(()=>{try{localStorage.setItem(key,JSON.stringify({taxonomyVersion:ROCK_TYPE_TAXONOMY_VERSION,selection}));}catch{/* Storage can be unavailable. */}},[selection]);
  return useMemo(()=>({selection,setSelection}),[selection]);
}
