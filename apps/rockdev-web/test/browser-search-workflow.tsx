import "../src/ui.css";
import { Input } from "@topomare/ui";
import {initializePreferences} from '../src/workspace-preferences.js';
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ExplorerProvider} from '@topomare/rockexplorer';

import maplibregl from 'maplibre-gl';
import {PlaceMap} from '../src/PlaceMap.js';
import {PlaceSearchResults} from '../src/PlaceSearchResults.js';
import {storeGeographicSearchRegion} from '../src/geographic-search-offline.js';
import {LanguageProvider, useLanguage} from '../src/language.js';
import type {GeographicSearchEntry,RockdevPlaceV5} from '@topomare/rockdev-contracts';
import '../src/styles.css';

const place={placeId:'11111111-1111-4111-8111-111111111111',name:'Test rock',kind:'BOULDER',featureKind:'BOULDER',
  parentPlaceId:null,depth:0,source:'DIRECT',lifecycle:'DEVELOPMENT_STARTED',location:{type:'Point',coordinates:[-9.091,38.441]},
  positionSource:'MANUAL',originatingCandidateId:null,aggregateRevision:1,geometryRevision:1,characteristics:[],
  createdAt:'2026-09-20T00:00:00.000Z',updatedAt:'2026-09-20T00:00:00.000Z',
  management:{renameMode:'DIRECT',deletion:{status:'ALLOWED',blockers:[]}}} as RockdevPlaceV5;
const offlinePlaces=[place];
const fixture:Record<string,unknown>={place};
(window as unknown as {searchFixture:typeof fixture}).searchFixture=fixture;
const addControl=maplibregl.Map.prototype.addControl;
maplibregl.Map.prototype.addControl=function(...args){fixture.map=this;this.on('error',event=>{
  const errors=fixture.mapErrors as string[];errors.push(String(event.error));});return addControl.apply(this,args);};
fixture.mapErrors=[];
fixture.seedOfflineGeography=async(entries:GeographicSearchEntry[])=>storeGeographicSearchRegion({schemaVersion:5,
  contract:'topomare.rockdev.geographic-search-pack.v5',snapshot:{snapshotId:entries[0]!.sourceSnapshotId,
    sourceUrl:'https://example.test/osm',sourceSha256:'a'.repeat(64),snapshotAt:'2026-09-20T00:00:00.000Z',
    license:'ODbL 1.0',attribution:'OpenStreetMap contributors',territories:['MAINLAND']},
  bounds:{west:-9.15,south:38.42,east:-9.08,north:38.48},entries});

function Harness(){
  const {t,setLanguage,dateLocale}=useLanguage();
  const [q,setQ]=useState(''),[online,setOnline]=useState(true),[selectedPlace,setSelectedPlace]=useState<string>();
  const [selectedGeo,setSelectedGeo]=useState<GeographicSearchEntry>();
  const [locate,setLocate]=useState<{coordinate:[number,number];revision:number}>();
  fixture.setOnline=setOnline;fixture.setQuery=setQ;fixture.setLanguage=setLanguage;fixture.selectedPlace=selectedPlace;fixture.selectedGeo=selectedGeo;
  // The workspace provides Rockexplorer's language (search result groups come from it); mirror that here.
  return <ExplorerProvider t={t} locale={dateLocale}><main style={{display:'grid',gridTemplateColumns:'minmax(600px,1fr) 380px',gap:12}}>
    <div style={{height:680}}><PlaceMap hierarchyPlaces={[place]} selectedPlaceId={selectedPlace}
      {...(selectedGeo?{geographicSelection:selectedGeo}:{})}
      geographicLocateRevision={selectedGeo?1:0}
      {...(locate?{discoveryLocate:locate}:{})}
      overlaySourceIds={[]} terrainEnabled={false} terrainTool="NONE" coordinatePicking={false}
      online={online} onSelect={setSelectedPlace} onCoordinatePick={()=>undefined}/></div>
    <aside><Input aria-label={t("Search Rockdev places, towns, beaches and points of interest")} value={q} onChange={event=>setQ(event.target.value)} />
      {q?<PlaceSearchResults q={q} kind={undefined} lifecycle={undefined} includeArchived={false}
        online={online} offlinePlaces={offlinePlaces} refreshVersion={0} initialScope="ALL"
        onSelectPlace={(id,entry)=>{setSelectedGeo(undefined);setSelectedPlace(id);if(entry.location)
          setLocate(current=>({coordinate:entry.location!.coordinates as [number,number],revision:(current?.revision??0)+1}));}}
        onSelectGeographic={entry=>{setSelectedPlace(undefined);setSelectedGeo(entry);}}/>:null}
      <output aria-label="Selected result">{selectedPlace??selectedGeo?.name??''}</output>
    </aside>
  </main></ExplorerProvider>;
}
initializePreferences({language:'en',theme:'light'});
createRoot(document.getElementById('root')!).render(<LanguageProvider><Harness/></LanguageProvider>);
