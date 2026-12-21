import { Alert, Button, LoadingIndicator } from "@topomare/ui";
import {useEffect,useState} from 'react';

import {PlaceChildList} from '@topomare/rockexplorer';
import type {RockdevPlaceV4} from './current-places.js';
import {loadPlaceTreeChildren} from './place-api.js';
import {useLanguage} from './language.js';

/** A place's children remain navigable before they have map coordinates. */
export function PlaceChildren({placeId,online,offlinePlaces,revision,onSelect,onHighlight}:{
 placeId:string;online:boolean;offlinePlaces:readonly RockdevPlaceV4[];revision:number;
 onSelect:(id:string)=>void;onHighlight:(place:RockdevPlaceV4|undefined)=>void;
}){
 const {t}=useLanguage(),[retry,setRetry]=useState(0);
 const [state,setState]=useState<{id:string;places:RockdevPlaceV4[];loading:boolean;error:boolean}>({id:'',places:[],loading:false,error:false});
 useEffect(()=>{
  if(!online){setState({id:placeId,places:offlinePlaces.filter(p=>p.parentPlaceId===placeId&&p.lifecycle!=='ARCHIVED'),loading:false,error:false});return;}
  const controller=new AbortController();setState({id:placeId,places:[],loading:true,error:false});
  void loadPlaceTreeChildren(placeId,false,controller.signal).then(places=>{
   if(!controller.signal.aborted)setState({id:placeId,places,loading:false,error:false});
  }).catch(()=>{if(!controller.signal.aborted)setState({id:placeId,places:[],loading:false,error:true});});
  return()=>controller.abort();
 },[placeId,online,offlinePlaces,revision,retry]);
 if(state.id!==placeId)return null;
 return <>{state.loading?<LoadingIndicator size="small" aria-label={t('Loading')} />:null}
  {state.error?<Alert tone="warning" title={t('Could not load related places')} action={<Button onClick={()=>setRetry(n=>n+1)}>{t('Retry')}</Button>} />:null}
  <PlaceChildList children={state.places} onSelect={onSelect} onHighlight={onHighlight}/>
 </>;
}
