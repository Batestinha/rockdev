import {useEffect,useRef,type RefObject} from 'react';
import type {MapPickInput} from './workspace-map-types.js';

/** Native SDK click events omit keyboard/touch information. Capture it on their own host. */
export function useMapPickInput(host:RefObject<HTMLElement|null>){
  const input=useRef<MapPickInput>({});
  useEffect(()=>{
    const element=host.current;if(!element)return;
    const record=(event:PointerEvent)=>{input.current={ctrlKey:event.ctrlKey,metaKey:event.metaKey,pointerType:event.pointerType};};
    element.addEventListener('pointerdown',record,true);element.addEventListener('pointerup',record,true);
    return()=>{element.removeEventListener('pointerdown',record,true);element.removeEventListener('pointerup',record,true);};
  },[host]);
  return input;
}
