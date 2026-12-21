import "../src/ui.css";
import { AppearanceProvider } from "@topomare/ui";
import {createRoot} from 'react-dom/client';
import {useEffect,useRef,useState} from 'react';

import maplibregl from 'maplibre-gl';
import type {DiscoveryScanCoverage} from '@topomare/rockdev-contracts';
import {discoveryCoverageGeoJson,updateDiscoveryCoverageLayer} from '../src/discovery-coverage-layer.js';
import {scanAreaMessage,scanStages} from '../src/discovery-progress.js';
import {ScanStatusSwatch} from '../src/ScanStatusSwatch.js';
import {LanguageProvider,useLanguage} from '../src/language.js';
import {initializePreferences} from '../src/workspace-preferences.js';
import 'maplibre-gl/dist/maplibre-gl.css';
import '../src/styles.css';
type Result={passed:boolean;checks:{name:string;passed:boolean}[];snapshots:Record<string,{coverage:DiscoveryScanCoverage;targetId:string}>;error?:string};
const exposed=window as unknown as {coverageValidation?:Result;coverageFixture?:unknown};
initializePreferences({language:'en',theme:'light'});
function Fixture(){
 const {setLanguage,t}=useLanguage();const host=useRef<HTMLDivElement>(null),map=useRef<maplibregl.Map|undefined>(undefined);
 const [ready,setReady]=useState(false),[result,setResult]=useState<Result>(),[chosen,setChosen]=useState('historical'),[busy,setBusy]=useState(false),[dark,setDark]=useState(false);
 const snapshot=result?.snapshots?.[chosen],coverage=snapshot?.coverage,area=coverage?.features.find(f=>f.id===snapshot?.targetId)?.properties;
 useEffect(()=>{const current=new maplibregl.Map({container:host.current!,style:{version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':'#f8fafc'}}]},center:[-8.13,39.67],zoom:14,attributionControl:false});map.current=current;current.once('load',()=>setReady(true));return()=>{current.remove();map.current=undefined;};},[]);
 useEffect(()=>{if(!ready||!map.current||!coverage||!area)return;const current=map.current;exposed.coverageFixture=undefined;
  current.jumpTo({center:area.center,zoom:coverage.cellSizeMetres>512?11:14});
  updateDiscoveryCoverageLayer(current,coverage,true,false,[],'LIDAR');
  const inspect=()=>{const raw=discoveryCoverageGeoJson(coverage,true,false,[],'LIDAR');const rendered=current.queryRenderedFeatures(current.project(area.center),{layers:['rockdev-scan-coverage-fill']});
    exposed.coverageFixture={chosen,raw,rendered:rendered.map(f=>({id:f.id,properties:f.properties})),mapLoaded:current.loaded()};};
  current.once('idle',inspect);return()=>{current.off('idle',inspect);};
 },[ready,coverage,area,chosen]);
 return <AppearanceProvider app="fixture" theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}><main style={{maxWidth:800,padding:16,margin:'auto',background:dark?'#141414':'white',color:dark?'white':'#222'}}>
  <h1>Scanner coverage verification</h1><button data-run disabled={busy} onClick={()=>{setBusy(true);void fetch('/__validation/postgis',{method:'POST'}).then(r=>r.json()).then(value=>{exposed.coverageValidation=value;setResult(value);setBusy(false);});}}>Check coverage</button>
  <p role="status">{busy?'Checking…':result?(result.passed?'Checks passed':'Checks failed'):'Ready'}</p>
  <p><button data-language="en" onClick={()=>setLanguage('en')}>English</button> <button data-language="pt" onClick={()=>setLanguage('pt')}>Português</button> <button data-theme onClick={()=>setDark(!dark)}>Change theme</button></p>
  {result?.snapshots?<label>Coverage case <select data-case value={chosen} onChange={e=>setChosen(e.target.value)}>{Object.keys(result.snapshots).map(name=><option key={name} value={name}>{name}</option>)}</select></label>:null}
  <div ref={host} style={{height:320,width:'100%',marginTop:16}}/>
  {area?<section aria-label="Coverage result"><h2 data-stage><ScanStatusSwatch stage={area.stage}/>{t(scanStages[area.stage].label)}</h2><p data-message>{t(scanAreaMessage(area))}</p><p data-counts>{area.scans.completed} completed · {area.scans.running} running · {area.scans.queued} queued</p></section>:null}
  <details><summary>Validation evidence</summary><pre style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(result?.checks??result,null,2)}</pre></details>
 </main></AppearanceProvider>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><Fixture/></LanguageProvider>);
