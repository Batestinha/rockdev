import {useEffect,useMemo,useState} from 'react';
import type {RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {authorityRouteSources,loadAuthorityRoutes,mergeRouteProgress,routeTiles} from './authority-routes.js';
import type {OsmViewport} from './osm-overlay-features.js';
import type {ThematicFeature} from './thematic-features.js';
const KEY='rockdev.official-routes.v1';
export function useAuthorityRoutes(catalog:RockdevMapCatalog|undefined,online:boolean,active:boolean,view:OsmViewport|undefined,portableRevision?:string){
  const [enabled,setEnabled]=useState(()=>{try{return localStorage.getItem(KEY)!=='false';}catch{return true;}});
  const [retained,setRetained]=useState<ThematicFeature[]>([]),[error,setError]=useState<string>();
  const sources=useMemo(()=>authorityRouteSources(catalog,online),[catalog,online,portableRevision]);
  const tileKey=view?sources.map(s=>s.sourceVersion+':'+routeTiles(s,view).map(t=>`${t.z}/${t.x}/${t.y}`).join(',')).join('|'):'';
  useEffect(()=>{
    if(!active||!enabled||!view)return;const controller=new AbortController();setError(undefined);
    const timer=setTimeout(()=>void loadAuthorityRoutes(sources,view,controller.signal,ready=>{if(!controller.signal.aborted)setRetained(shown=>mergeRouteProgress(ready,shown));}).then(next=>{if(!controller.signal.aborted)setRetained(next);})
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Official routes unavailable');}),150);
    return()=>{clearTimeout(timer);controller.abort();};
  },[active,enabled,sources,tileKey]);
  const strong=(view?.zoom??0)>=10,labels=(view?.zoom??0)>=12;
  const features=useMemo(()=>active&&enabled?retained.filter(f=>sources.some(s=>s.sourceId===f.authorityRoute?.sourceId&&s.authorityRouteSnapshot.snapshotSha256===f.authorityRoute.snapshotSha256))
    .map(f=>({...f,lineWidth:strong?2.5:1.5,...(labels?{label:f.authorityRoute?.reference||f.name}:{}),opacity:strong?.85:.65})):[],[retained,sources,active,enabled,strong,labels]);
  return {enabled,error,features,sources,toggle:(value:boolean)=>{setEnabled(value);try{localStorage.setItem(KEY,String(value));}catch{}}};
}
