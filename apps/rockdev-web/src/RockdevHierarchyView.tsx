import {AccessibleTag} from './AccessibleTag.js';
import {SourceAssessmentStatus,sourceAssessmentPending,UnverifiedTag,unverifiedAccessibleName} from '@topomare/rockexplorer';
import {placeNameVerification} from './map-hits.js';
import {useLanguage} from './language.js';
import {placeProspect} from './place-artwork.js';
import {PlaceSymbol} from "./PlaceSymbol.js";
import type {RockdevPlaceBrowseEntry,RockdevPlacePageResponse} from './current-places.js';
import type {RockdevPlaceV4} from './current-places.js';
import { Alert, Button, Empty, Space, Spin, Tag, Tree, Typography, type TreeDataNode } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadPlaceChildren } from "./place-api.js";
import { offlinePlacePage } from "./hierarchy-model.js";
import { lifecyclePresentation, placeKindPresentation } from "./presentation-registry.js";

type Branch={places:RockdevPlaceBrowseEntry[];nextCursor:string|null;loading:boolean;error?:string};
const root="ROOT";
export function RockdevHierarchyView({ online,offlinePlaces,includeArchived,refreshVersion,active,selectedPlaceId,onSelectPlace }: {
  online:boolean;offlinePlaces:RockdevPlaceV4[]|undefined;includeArchived:boolean;refreshVersion:number;active:boolean;
  selectedPlaceId?:string;onSelectPlace:(placeId:string)=>void;
}) {
  const {t}=useLanguage();
  const [branches,setBranches]=useState(new Map<string,Branch>()),[expanded,setExpanded]=useState<string[]>([]);
  const generation=useRef(0),requests=useRef(new Map<string,{controller:AbortController;promise:Promise<void>}>());
  const load=useCallback((parentPlaceId?:string,cursor?:string):Promise<void>=>{
    const key=parentPlaceId??root,pending=requests.current.get(key);if(pending)return pending.promise;
    const controller=new AbortController(),current=generation.current;
    const query={includeArchived,...(parentPlaceId?{parentPlaceId}:{}),...(cursor?{cursor}:{})};
    setBranches(previous=>new Map(previous).set(key,{places:previous.get(key)?.places??[],nextCursor:previous.get(key)?.nextCursor??null,loading:true}));
    const action:Promise<RockdevPlacePageResponse>=online?loadPlaceChildren(query,controller.signal):Promise.resolve().then(()=>{
      if(!offlinePlaces)throw new Error("Download a field workspace before browsing offline");return offlinePlacePage(offlinePlaces,"CHILDREN",query);
    });
    const promise=action.then(page=>{if(controller.signal.aborted||current!==generation.current)return;
      setBranches(previous=>{const entries=cursor?[...(previous.get(key)?.places??[]),...page.places]:page.places;
        return new Map(previous).set(key,{places:[...new Map(entries.map(place=>[place.placeId,place])).values()],nextCursor:page.nextCursor,loading:false});});
    }).catch(error=>{if(controller.signal.aborted||current!==generation.current)return;
      setBranches(previous=>new Map(previous).set(key,{places:previous.get(key)?.places??[],nextCursor:cursor??null,loading:false,
        error:error instanceof Error?error.message:"Could not load this hierarchy branch"}));
    }).finally(()=>{if(requests.current.get(key)?.controller===controller)requests.current.delete(key);});
    requests.current.set(key,{controller,promise});return promise;
  },[online,offlinePlaces,includeArchived]);
  useEffect(()=>{generation.current+=1;for(const request of requests.current.values())request.controller.abort();requests.current.clear();setBranches(new Map());
    return()=>{generation.current+=1;for(const request of requests.current.values())request.controller.abort();requests.current.clear();};
  },[online,offlinePlaces,includeArchived,refreshVersion]);
  useEffect(()=>{
    if(!active)return;if(!branches.has(root)){void load();return;}
    const available=new Map([...branches.values()].flatMap(branch=>branch.places).map(place=>[place.placeId,place]));
    for(const id of expanded)if(available.get(id)?.hasChildren&&!branches.has(id))void load(id);
  },[active,branches,expanded,load]);
  const tree=useMemo<TreeDataNode[]>(()=>{
    const seen=new Set<string>();
    const nodes=(parent:string,depth=0):TreeDataNode[]=>{
      if(depth>34)return[];const branch=branches.get(parent);
      const result:TreeDataNode[]=(branch?.places??[]).flatMap(place=>{
        if(seen.has(place.placeId))return[];seen.add(place.placeId);
        return [{key:place.placeId,isLeaf:!place.hasChildren,title:<Space wrap>
          <PlaceSymbol protectionStyle={'protectionStyle' in place?place.protectionStyle:undefined} kind={place.kind} lifecycle={place.lifecycle} prospect={placeProspect(place)} {...(place.featureKind?{featureKind:place.featureKind}:{})}/><Tag>{t(placeKindPresentation[place.kind].label)}</Tag><Typography.Text strong aria-label={unverifiedAccessibleName(place.name,placeNameVerification(place),t)}>{place.name}</Typography.Text><UnverifiedTag entry={placeNameVerification(place)}/><SourceAssessmentStatus items={sourceAssessmentPending(place,place.breadcrumbs)}/>
          <AccessibleTag color={lifecyclePresentation[place.lifecycle].color}>{lifecyclePresentation[place.lifecycle].label}</AccessibleTag>
        </Space>,...(place.hasChildren?{children:nodes(place.placeId,depth+1)}:{})}];
      });
      if(branch?.nextCursor||branch?.error)result.push({key:`page:${parent}`,isLeaf:true,selectable:false,title:<Space direction="vertical">
        {branch.error?<Typography.Text type="danger">{branch.error}</Typography.Text>:null}
        <Button size="small" loading={branch.loading} onClick={event=>{event.stopPropagation();void load(parent===root?undefined:parent,branch.error?undefined:branch.nextCursor??undefined);}}>
          {branch.error ? t("Reload branch") : t("Load more places")}</Button></Space>});
      return result;
    };return nodes(root);
  },[branches,load]);
  const first=branches.get(root);
  return <div hidden={!active}>
    {!online?<Alert type="info" message={t("Showing places included in the downloaded field workspace.")}/>:null}
    {!first||first.loading&&first.places.length===0?<Spin/>:null}
    {first&&!first.loading&&!first.error&&first.places.length===0?<Empty description={t("No places are visible in this hierarchy.")}/>:null}
    <Tree showLine blockNode virtual height={640} treeData={tree} expandedKeys={expanded} onExpand={keys=>setExpanded(keys.map(String))}
      loadedKeys={[...branches].filter(([,branch])=>!branch.loading).map(([key])=>key)}
      loadData={node=>load(String(node.key))} selectedKeys={selectedPlaceId?[selectedPlaceId]:[]}
      onSelect={keys=>{if(keys[0]&&!String(keys[0]).startsWith("page:"))onSelectPlace(String(keys[0]));}}/>
  </div>;
}
