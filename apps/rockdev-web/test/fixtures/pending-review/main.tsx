import "../../../src/ui.css";
import { Alert, Button, Heading, Input, Space } from "@topomare/ui";
import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';

import {ExplorerProvider,ListView} from '@topomare/rockexplorer';
import type {RockdevPlaceV5} from '../../../src/current-places.js';
import {explorerInventoryNode,offlineBrowseNodes} from '../../../src/PlaceInventory.js';
import {PublicationPanel} from '../../../src/PublicationPanel.js';
import {ResultsFilters,type ResultsFilterState} from '../../../src/ResultsFilters.js';
import {LanguageProvider} from '../../../src/language.js';
import {defaultMapVectorStages,mapVectorKinds} from '../../../src/map-vector-filter.js';
import {publishPreferences} from '../../../src/workspace-preferences.js';
publishPreferences({language:'en'});

type Snapshot={subjectId:string;sectorId:string;siblingId:string;name:string;siblingName:string;sectorName:string;
  revision:number;review:'PENDING'|null;stage:string;audiences:string[];publicNames:string[]};
const place=(id:string,name:string,kind:string,parentPlaceId:string|null,pending:boolean):RockdevPlaceV5=>({
  placeId:id,parentPlaceId,kind,featureKind:kind,name,lifecycle:'DEVELOPMENT_STARTED',updatedAt:'2026-11-25T00:00:00.000Z',characteristics:[],
  ...(pending?{record:{review:'PENDING' as const}}:{}),
} as RockdevPlaceV5);

function Fixture(){
  const [snap,setSnap]=useState<Snapshot>();
  const [draft,setDraft]=useState('');
  const [pendingOnly,setPendingOnly]=useState(false);
  const [error,setError]=useState<string>();
  const [busy,setBusy]=useState(false);
  const load=async()=>{
    const response=await fetch('/api/pending-review');
    const body=await response.json() as Snapshot&{error?:string};
    if(!response.ok)throw new Error(body.error??'The review state is unavailable');
    setSnap(body);setDraft(body.name);
    document.body.dataset.review=body.review??'';
    document.body.dataset.name=body.name;
    document.body.dataset.public=String(body.publicNames.includes(body.name));
  };
  useEffect(()=>{void load().catch(caught=>setError(caught instanceof Error?caught.message:'The review state is unavailable'));},[]);
  const send=async(path:string,payload:unknown)=>{
    setBusy(true);setError(undefined);
    try{
      const response=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
      const body=await response.json() as Snapshot&{error?:string};
      if(!response.ok)throw new Error(body.error??'The review request failed');
      setSnap(body);setDraft(body.name);
      document.body.dataset.review=body.review??'';
      document.body.dataset.name=body.name;
      document.body.dataset.public=String(body.publicNames.includes(body.name));
    }catch(caught){setError(caught instanceof Error?caught.message:'The review request failed');}
    finally{setBusy(false);}
  };
  const filters:ResultsFilterState={kind:undefined,stage:undefined,characteristics:[],archive:'ACTIVE',mapKinds:[...mapVectorKinds],
    mapStages:[...defaultMapVectorStages],showBustedSearchAreas:false,pendingOnly};
  const nodes=snap?offlineBrowseNodes({offlinePlaces:[
    place(snap.sectorId,snap.sectorName,'SECTOR',null,false),
    place(snap.subjectId,snap.name,'BOULDER',snap.sectorId,snap.review==='PENDING'),
    place(snap.siblingId,snap.siblingName,'BOULDER',snap.sectorId,false),
  ],query:'',archive:'ACTIVE',sort:'path',characteristicFilters:[],pendingReview:pendingOnly}).map(node=>explorerInventoryNode(node)):undefined;
  return <LanguageProvider><ExplorerProvider t={key=>key}><Space direction="vertical" size="large" style={{width:'100%',padding:24}}>
    {error?<Alert tone="error" title={error} />:null}
    <ResultsFilters value={filters} actions={{onKind:()=>undefined,onStage:()=>undefined,onCharacteristics:()=>undefined,onArchive:()=>undefined,
      onMapKinds:()=>undefined,onMapStages:()=>undefined,onShowBustedSearchAreas:()=>undefined,onPendingOnly:setPendingOnly}}/>
    <ListView nodes={nodes} mode="flat" sort="path" onMode={()=>undefined} onSort={()=>undefined} onOpen={()=>undefined}/>
    {snap?<PublicationPanel placeId={snap.subjectId} online revision={snap.revision} {...(snap.review==='PENDING'?{review:'PENDING' as const}:{})}/>:null}
    <label>Name<Input aria-label="Name" value={draft} onChange={event=>setDraft(event.target.value)} /></label>
    <Button variant="default" disabled={!snap||busy} onClick={()=>void send('/api/pending-review/edit',{name:draft,expectedRevision:snap?.revision})}>Save edit</Button>
    {snap?.review==='PENDING'?<Button variant="primary" disabled={busy} onClick={()=>void send('/api/pending-review/submit',{expectedRevision:snap.revision})}>Submit review</Button>:null}
    <section aria-label="RockDB">
      <Heading level={4}>RockDB</Heading>
      <ul aria-label="RockDB places">{snap?.publicNames.map(name=><li key={name}>{name}</li>)}</ul>
    </section>
  </Space></ExplorerProvider></LanguageProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
