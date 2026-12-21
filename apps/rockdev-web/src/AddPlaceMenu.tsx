import { ActionMenu, Button } from "@topomare/ui";
import {useEffect,useRef,useState} from 'react';

import {MapPinPlus,Mountain,ScanSearch} from 'lucide-react';
import {useLanguage} from './language.js';

/** A climbing place is a boulder or a cliff, chosen inside the task (user, 2026-11-12). */
export type AddIntent='CLIMBING_PLACE'|'SEARCH_AREA'|'CLIMBING_FACILITY';
/** Starts from what the user is recording; how the position is supplied is chosen inside the task. */
export function AddPlaceMenu({intents,onChoose}:{intents:readonly AddIntent[];onChoose:(intent:AddIntent)=>void}){
  const {t}=useLanguage(),[open,setOpen]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!open)return;
    const close=(event:KeyboardEvent)=>{if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();setOpen(false);trigger.current?.focus({preventScroll:true});
    }};
    window.addEventListener('keydown',close,true);
    return()=>window.removeEventListener('keydown',close,true);
  },[open]);
  const labels:Record<AddIntent,string>={CLIMBING_PLACE:t('Add climbing place'),SEARCH_AREA:t('Mark scouting area'),CLIMBING_FACILITY:t('Add climbing gym')};
  if(intents.length===1){const intent=intents[0]!;
    return <Button ref={trigger} variant="primary" icon={<MapPinPlus size={17} aria-hidden="true"/>} onClick={()=>onChoose(intent)}>{labels[intent]}</Button>;}
  return <ActionMenu activation="click" placement="bottomLeft" open={open} onOpenChange={setOpen} menuClassName="proposal-method-menu" actions={intents.map(intent=>({key:intent,label:labels[intent],icon:intent==='CLIMBING_FACILITY'?<MapPinPlus size={18} aria-hidden="true"/>:intent==='CLIMBING_PLACE'?<Mountain size={18} aria-hidden="true"/>:<ScanSearch size={18} aria-hidden="true"/>}))} onAction={(key)=>{setOpen(false);onChoose(key as AddIntent);}}>
    <Button ref={trigger} variant="primary" icon={<MapPinPlus size={17} aria-hidden="true"/>} aria-label={t('Add')} aria-haspopup="menu" aria-expanded={open}>
      {t('Add')}<span className="proposal-chevron" aria-hidden="true"/></Button>
  </ActionMenu>;
}
