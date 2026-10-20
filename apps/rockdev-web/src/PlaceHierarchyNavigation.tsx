import {Button,Tag} from 'antd';
import {ChevronRight} from 'lucide-react';
import {useState} from 'react';
import type {RockdevPlaceKind,RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';

export type PlaceAncestor={placeId:string;name:string;kind:RockdevPlaceKind};

/** The selected place's ancestry from loaded places, so the trail also works offline and before the detail request. */
export function placeAncestry(place:{parentPlaceId?:string|null}|undefined,places:readonly RockdevPlaceV4[]):PlaceAncestor[]{
  const byId=new Map(places.map(item=>[item.placeId,item])),chain:PlaceAncestor[]=[],seen=new Set<string>();
  for(let parentId=place?.parentPlaceId;parentId&&!seen.has(parentId);){
    seen.add(parentId);const parent=byId.get(parentId);if(!parent)break;
    chain.unshift({placeId:parent.placeId,name:parent.name,kind:parent.kind});parentId=parent.parentPlaceId;
  }
  return chain;
}

/** Breadcrumb trail shown at the top of every place inspector; each step selects and frames that container. */
export function PlaceBreadcrumb({ancestors,current,onSelect}:{ancestors:readonly PlaceAncestor[];current:string;onSelect:(placeId:string)=>void}){
  const {t}=useLanguage();
  if(!ancestors.length)return null;
  return <nav className="place-breadcrumb" aria-label={t('Place hierarchy')}><ol>
    {ancestors.map(ancestor=><li key={ancestor.placeId}>
      <Button type="link" size="small" onClick={()=>onSelect(ancestor.placeId)}>{ancestor.name}</Button>
      <ChevronRight size={14} aria-hidden="true"/></li>)}
    <li aria-current="page">{current}</li>
  </ol></nav>;
}

const KIND_ORDER:RockdevPlaceKind[]=['REGION','AREA','SECTOR','SEARCH_AREA','BOULDER'];
const KIND_HEADINGS:Record<RockdevPlaceKind,string>={REGION:'Regions',AREA:'Areas',SECTOR:'Sectors',SEARCH_AREA:'Scouting areas',BOULDER:'Boulders'};
const GROUP_LIMIT=12;
const collator=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});

/** Child places grouped by kind and naturally sorted. Hover or focus highlights the place on the map. */
export function PlaceChildList({children,onSelect,onHighlight}:{children:readonly RockdevPlaceV4[];onSelect:(placeId:string)=>void;onHighlight:(place:RockdevPlaceV4|undefined)=>void}){
  const {t}=useLanguage();
  const [expanded,setExpanded]=useState<ReadonlySet<RockdevPlaceKind>>(new Set());
  if(!children.length)return null;
  const groups=KIND_ORDER.map(kind=>({kind,items:children.filter(child=>child.kind===kind).sort((a,b)=>collator.compare(a.name,b.name))})).filter(group=>group.items.length);
  return <section className="place-child-groups" aria-label={t('Places inside')} onMouseLeave={()=>onHighlight(undefined)}>
    {groups.map(group=>{
      const open=expanded.has(group.kind),shown=open?group.items:group.items.slice(0,GROUP_LIMIT);
      return <div key={group.kind} className="place-child-group">
        <h5>{t(KIND_HEADINGS[group.kind])} <Tag>{group.items.length}</Tag></h5>
        <ul className="place-child-list">{shown.map(child=><li key={child.placeId}>
          <Button type="link" onClick={()=>onSelect(child.placeId)} onMouseEnter={()=>onHighlight(child)} onFocus={()=>onHighlight(child)}
            onBlur={()=>onHighlight(undefined)}>{child.name}</Button></li>)}</ul>
        {group.items.length>GROUP_LIMIT?<Button size="small" type="text" onClick={()=>setExpanded(current=>{const next=new Set(current);
          if(open)next.delete(group.kind);else next.add(group.kind);return next;})}>
          {open?t('Show fewer'):t('Show all {count}',{count:group.items.length})}</Button>:null}
      </div>;})}
  </section>;
}
