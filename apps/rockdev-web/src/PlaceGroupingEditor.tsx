import { Alert, BodyParagraph, BodyText, Button, Checkbox, CheckboxGroup, ComboBox, ConfirmationDialog, Input, Space } from "@topomare/ui";
import {useLanguage} from './language.js';
import {useEffect,useRef,useState} from 'react';

import {RockdevPlaceGroupingResponseSchema} from '@topomare/rockdev-contracts';
import {type RockdevPlaceV4} from './current-places.js';
import {discoveryPost} from './detector-review-api.js';
import {loadGroupingPlaces} from './place-api.js';
import {placeProspect} from './place-artwork.js';
import {PlaceSymbol} from './PlaceSymbol.js';

export function PlaceGroupingEditor({place,online,onChanged}:{place:RockdevPlaceV4;online:boolean;onChanged:()=>void}) {
  const {t,tm}=useLanguage();
  const [open,setOpen]=useState(false),[places,setPlaces]=useState<RockdevPlaceV4[]>([]),[selected,setSelected]=useState<string[]>([]);
  const [mode,setMode]=useState<'MEMBERS'|'PARENT'>('MEMBERS'),[target,setTarget]=useState<string>('STANDALONE'),[name,setName]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>();
  const retry=useRef<{signature:string;request:unknown}|undefined>(undefined);
  useEffect(()=>{if(!open)return;const c=new AbortController();setError(undefined);
    void loadGroupingPlaces(c.signal).then(all=>{setPlaces(all);setSelected(place.kind==='BOULDER'?[place.placeId]:all.filter(p=>p.kind==='BOULDER'&&p.source==='DIRECT'&&p.parentPlaceId===place.placeId).map(p=>p.placeId));})
      .catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();
  },[open,place.placeId]);
  const members=place.kind==='BOULDER'?[place]:places.filter(p=>p.kind==='BOULDER'&&p.parentPlaceId===place.placeId);
  const parentMode=mode==='PARENT'&&place.kind!=='BOULDER';
  const targets=places.filter(p=>p.source==='DIRECT'&&p.placeId!==place.placeId&&p.kind!=='BOULDER'&&p.kind!=='SEARCH_AREA'&&
    (parentMode?(place.kind==='AREA'?['REGION','AREA'].includes(p.kind):['AREA','SECTOR'].includes(p.kind)):p.kind==='SECTOR'));
  const save=async()=>{setBusy(true);setError(undefined);try{
    const chosen=parentMode?[place]:members.filter(p=>p.source==='DIRECT'&&selected.includes(p.placeId));
    const parent=targets.find(p=>p.placeId===target);
    const data={members:chosen.map(p=>({placeId:p.placeId,expectedAggregateRevision:p.aggregateRevision})),
      parentPlaceId:parent?.placeId??null,expectedParentAggregateRevision:parent?.aggregateRevision??null,
      ...(target==='NEW'?{newSectorName:name}:{})};
    const signature=JSON.stringify(data);if(retry.current?.signature!==signature)retry.current={signature,request:{...data,mutationId:crypto.randomUUID()}};
    RockdevPlaceGroupingResponseSchema.parse(await discoveryPost('/v4/rockdev/places/grouping',retry.current.request));
    retry.current=undefined;setOpen(false);onChanged();
  }catch(e){setError(e instanceof Error?e.message:'Could not save grouping');}finally{setBusy(false);}};
  if(place.kind==='SEARCH_AREA')return null;
  return <><Button disabled={!online||place.source!=='DIRECT'} onClick={()=>setOpen(true)}>{t("Configure grouping")}</Button>
    <ConfirmationDialog title={t("Configure grouping · {value1}", {value1: place.name})} open={open} onDismiss={()=>setOpen(false)} confirm={{ onPress: ()=>void save(), busy: busy, label: t("Save grouping"), disabled:!online||busy||(!parentMode&&!selected.length)||(target==='NEW'&&!name.trim()) }}>
      <Space direction="vertical" style={{width:'100%'}}>
        <BodyParagraph>{t("Chosen memberships stay fixed. New qualifying neighbours can still join a sector automatically.")}</BodyParagraph>
        {place.kind!=='BOULDER'&&place.kind!=='REGION'?<ComboBox aria-label={t("Grouping action")} value={mode} onChange={v=>{setMode(v);setTarget('STANDALONE');}} options={[{value:'MEMBERS',label:t("Move, split or merge physical objects")},{value:'PARENT',label:t("Change this group’s parent")}]} />:null}
        {!parentMode?<><BodyText>{t("Select objects to move. Select all to merge into another sector; select some to split into a new sector.")}</BodyText>
          <CheckboxGroup value={selected} onChange={values=>setSelected(values as string[])} style={{display:'flex',flexDirection:'column',gap:8}}>
            {members.map(p=><Checkbox value={p.placeId} key={p.placeId} disabled={p.source!=='DIRECT'}><Space><PlaceSymbol protectionStyle={'protectionStyle' in p?p.protectionStyle:undefined} kind={p.kind} lifecycle={p.lifecycle} prospect={placeProspect(p)} {...(p.kind==='BOULDER'?{featureKind:p.featureKind}:{})}/>{p.name}{p.source!=='DIRECT' ? t(" · Managed in field project") : ''}</Space></Checkbox>)}
          </CheckboxGroup></>:null}
        <ComboBox aria-label={t("Target group")} style={{width:'100%'}} searchable searchField="label" value={target} onChange={setTarget} options={[{value:'STANDALONE',label:t("Standalone")},...(!parentMode?[{value:'NEW',label:t("New sector (split selected objects)")}]:[]),...targets.map(p=>({value:p.placeId,label:`${p.kind.toLowerCase()} · ${p.name}`}))]} />
        {target==='NEW'?<Input aria-label={t("New sector name")} value={name} maxLength={240} placeholder={t("New sector name")} onChange={e=>setName(e.target.value)} />:null}
        {error?<Alert tone="error" title={tm(error)} />:null}
      </Space>
    </ConfirmationDialog></>;
}
