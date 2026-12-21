import { Space, Tag } from "@topomare/ui";
import {useEffect,useState} from 'react';

import {sourceCredits,type SourceCreditItem} from '@topomare/rockexplorer';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {loadClimbingAttribution} from './climbing-record-api.js';
import {useLanguage} from './language.js';

/** Use the same owner attribution as RockDB. Importing into the editor is not
 * a human edit; the record's retained guide sources remain available offline. */
export function RecordSourceCredits({id,record,online}:{id:string;record?:ClimbingRecord|undefined;online:boolean}){
 const {t}=useLanguage(),[loaded,setLoaded]=useState<{id:string;item:SourceCreditItem}>();
 useEffect(()=>{
  if(!online)return;const controller=new AbortController();
  void loadClimbingAttribution(id,controller.signal).then(item=>{
   if(!controller.signal.aborted)setLoaded({id,item});
  }).catch(()=>{ /* Retain known source references when the owner is unavailable. */ });
  return()=>controller.abort();
 },[id,record?.revision,online]);
 const item=loaded?.id===id?loaded.item:{provenance:{sources:record?.sources??[]}};
 const credits=sourceCredits(item,t);
 return credits.length?<Space wrap aria-label={t('Sources')} data-source-credits>
  {credits.map(credit=><Tag key={JSON.stringify([credit.label,credit.url])}>{credit.url?
   <a href={credit.url} target="_blank" rel="noreferrer">{credit.label}</a>:credit.label}</Tag>)}
 </Space>:null;
}
